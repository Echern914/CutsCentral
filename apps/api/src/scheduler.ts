import cron from "node-cron";
import { apiEnv } from "@chairback/config";
import { prisma } from "@chairback/db";
import { logger } from "./logger.js";
import { captureError } from "./sentry.js";
import { withLease } from "./scheduler/lease.js";
import { promoteCompletedVisits } from "./engines/statusPromotion.js";
import { NUDGE_SEND_LOCAL_HOUR, runNudgeSweep } from "./engines/nudge.js";
import { WINBACK_SEND_LOCAL_HOUR, runWinbackSweep } from "./engines/winback.js";
import { auditReferralGrants } from "./services/referral.js";
import { syncShopSubdomains } from "./services/shopSubdomains.js";
import { linkBookingsToNudges } from "./engines/attribution.js";
import { promoteFulfilledAppointments } from "./engines/appointmentPromotion.js";
import { runAppointmentReminders } from "./engines/appointmentReminders.js";
import { runSyncedVisitReminders } from "./engines/syncedVisitReminders.js";
import { runPushReminders } from "./engines/pushReminders.js";
import { runRebookNudges } from "./engines/rebookNudges.js";
import { repairUnannouncedTips, runTipRequestSweep } from "./engines/tipRequests.js";
import { runBarberReminders } from "./engines/barberReminders.js";
import { refreshExpiringSquareTokens } from "./engines/squareTokenRefresh.js";
import { runSquareResync } from "./engines/squareResync.js";
import { rollForwardTargetedRules } from "./engines/targetedSlotRules.js";
import { runAcuityResync } from "./engines/acuityResync.js";
import { runAcuityOutboundReconcile } from "./engines/acuityMirror.js";
import { runGroupMirrorSettle } from "./engines/appointmentGroupSettle.js";
import { runTrialReminders } from "./engines/trialReminder.js";
import { runAiTrialReminders } from "./engines/aiTrialReminder.js";
import { runTrialCheckIns } from "./engines/trialCheckIn.js";
import { autoCloseIdleConversations } from "./receptionist/conversation.js";
import { expireStaleWalkIns } from "./engines/walkInExpiry.js";
import { releaseAffiliateRewardHolds } from "./services/affiliateQualification.js";
import { releaseAffiliateCommissionHolds } from "./services/affiliateCommission.js";
import { sweepExpiredHolds } from "./engines/holdSweep.js";
import { sweepExpiredPaymentHolds } from "./services/appointmentPaymentHold.js";
import { sweepAbandonedTipIntents } from "./billing/tips.js";
import { sweepLapsedCardFees } from "./services/cardFeeApproval.js";
import { expireDueOffers } from "./engines/waitlistOffer.js";
import { resendUnnotifiedOpenings } from "./engines/tierOpenings.js";
import { advanceAutoFill } from "./engines/autoFill.js";
import { expireDeadWaitlistEntries } from "./engines/waitlistExpiry.js";
import { sweepExpiredRateCounters } from "./middleware/pgRateStore.js";
import { runDemoReset } from "./engines/demoReset.js";
import { runEmailOutbox } from "./engines/emailOutbox.js";
import { runReviewNotifyOutbox } from "./engines/reviewNotifyOutbox.js";
import { runBroadcastWorker } from "./engines/broadcastWorker.js";
import { runCustomerSignInOutbox } from "./engines/customerSignInOutbox.js";
import { runTierRecompute } from "./engines/tierRecomputeJob.js";
import { runAffiliateCreditExecution } from "./engines/affiliateCredit.js";
import { reconcilePayments } from "./billing/reconcile.js";
import { processRotationRun } from "./services/rewardsRotation.js";

const env = apiEnv();

const MINUTE = 60_000;

/**
 * node-cron jobs in the API process.
 *
 * MULTI-REPLICA SAFE via the DB lease mutex. Every job callback runs inside
 * withLease(name, ttl, fn): on each tick all replicas race to acquire the job's
 * `job_lease` row, exactly ONE wins (atomic conditional UPDATE), the rest no-op.
 * So running the API on >1 replica no longer re-fires the same cron tick / texts
 * customers N times. The lease is pooler-safe (a single UPDATE, not a session
 * advisory lock — which can't be held across queries through PgBouncer) and
 * self-healing (a crashed holder's lease expires and the next tick re-acquires).
 * See ./scheduler/lease.ts and the job_lease migration.
 *
 * TTLs below are sized to comfortably exceed each job's worst-case runtime; if a
 * lease ever expires mid-run a second replica could double-execute, so keep them
 * generous. Row-level idempotency (reminderSentAt, the booking:{id} visit key)
 * remains as a second line of defense, but correctness no longer depends on it.
 *
 * EVERY name here MUST have a `job_lease` row seeded by a migration (the
 * *_lease_seed pattern): withLease acquires by UPDATE-only, so an unseeded name
 * matches 0 rows and the job silently never runs in ANY real environment —
 * exactly how acuity-resync shipped dead for a week (its own test inserted the
 * row manually, so the suite stayed green). Two guards now enforce it:
 * verifyLeaseRows() logs an ERROR at startup for missing rows, and
 * scheduler.leaseSeed.test.ts fails when a name below has no seed migration.
 */
interface ScheduledJob {
  cronExpr: string;
  name: string;
  ttlMs: number;
  run: () => Promise<unknown>;
  failMsg: string;
}

export const SCHEDULED_JOBS: readonly ScheduledJob[] = [
  // Promote past-end visits to COMPLETED every 15 minutes.
  {
    cronExpr: "*/15 * * * *",
    name: "promote-visits",
    ttlMs: 5 * MINUTE,
    run: () => promoteCompletedVisits(),
    failMsg: "promotion job failed",
  },
  // Daily nudge sweep at 10:00 SHOP-LOCAL time. 🔴 The cron itself has no
  // timezone (UTC on Railway), and "0 10 * * *" landed at 3-7 AM for every US
  // shop - inside quiet hours, so no nudge ever texted and every one that went
  // out was a pre-dawn push. So it ticks HOURLY and each tick sweeps only the
  // shops whose own clock reads NUDGE_SEND_LOCAL_HOUR: once a day per shop, at
  // 10 AM where the shop is. Respects per-shop caps, sending hours + DRY_RUN.
  // Highest-stakes job (mass SMS) — the lease is what makes it safe on N
  // replicas. TTL is generous (30min): the sweep sends SMS sequentially across
  // its shops, so a large multi-shop account's worst-case runtime stays
  // comfortably under TTL, keeping the at-most-one-winner invariant.
  {
    cronExpr: "0 * * * *",
    name: "nudge-sweep",
    ttlMs: 30 * MINUTE,
    run: () => runNudgeSweep({ localHour: NUDGE_SEND_LOCAL_HOUR }),
    failMsg: "nudge sweep failed",
  },
  // Daily win-back ("Growth Agent") sweep at 11:00 shop-local — one hour AFTER
  // that shop's nudge sweep so the two blasts don't overlap (they share the
  // per-shop daily cap; running nudge first lets win-back see the remaining
  // budget). Hourly tick, same per-shop local-hour selection as the nudge.
  // Opt-in per shop (winbackTextsEnabled), respects DRY_RUN + caps + sending
  // hours. Same generous TTL as the nudge sweep — it's the other mass-SMS job.
  {
    cronExpr: "0 * * * *",
    name: "winback-sweep",
    ttlMs: 30 * MINUTE,
    run: () => runWinbackSweep({ localHour: WINBACK_SEND_LOCAL_HOUR }),
    failMsg: "winback sweep failed",
  },
  // Referral grants that committed but never paid. Hourly, off the top of the
  // hour so it does not pile onto the :00 rush. Read-only: it counts and
  // alerts, and a human decides what to credit.
  //
  // The catch inside grantReferralReward already reports a FAILED grant to
  // Sentry. This exists for the ones it structurally cannot see: the CAS flips
  // the row to REWARDED before granting, so a deploy or a crash in between
  // strands it with no exception raised anywhere.
  {
    cronExpr: "37 * * * *",
    name: "referral-grant-audit",
    ttlMs: 5 * MINUTE,
    run: () => auditReferralGrants(),
    failMsg: "referral grant audit failed",
  },
  // Attribution hourly.
  {
    cronExpr: "0 * * * *",
    name: "attribution",
    ttlMs: 5 * MINUTE,
    run: () => linkBookingsToNudges(),
    failMsg: "attribution job failed",
  },
  // Native booking: promote past-end appointments to COMPLETED Visits + punches
  // every 15 minutes (same idempotent pattern as the visit promotion job).
  {
    cronExpr: "*/15 * * * *",
    name: "promote-appointments",
    ttlMs: 5 * MINUTE,
    run: () => promoteFulfilledAppointments(),
    failMsg: "appointment promotion job failed",
  },
  // Native booking: send ~24h reminders every 20 minutes. Idempotent
  // (reminderSentAt) and quiet-hours-deferring; respects DRY_RUN.
  {
    cronExpr: "*/20 * * * *",
    name: "appointment-reminders",
    ttlMs: 5 * MINUTE,
    run: () => runAppointmentReminders(),
    failMsg: "appointment reminder job failed",
  },
  // The SYNCED twin: same 24h reminder for shops that kept Acuity/Square, whose
  // bookings are Visit rows the native job above cannot see. Separate lease so
  // one job failing never suppresses the other, and offset off the :00/:20/:40
  // tick so the two sweeps don't contend for the same connections.
  // 🔴 A LIST, not "10-59/20": node-cron counts a step from ZERO, not from the
  // start of the range, so that read as :20/:40 - two runs an hour, both ON
  // the native job's ticks (scheduler.cron.test.ts).
  {
    cronExpr: "10,30,50 * * * *",
    name: "synced-visit-reminders",
    ttlMs: 5 * MINUTE,
    run: () => runSyncedVisitReminders(),
    failMsg: "synced visit reminder job failed",
  },
  // Native booking: PUSH reminders (24h + 2h tiers, per-shop toggles) every 10
  // minutes - the 2h tier needs a tighter cadence than the SMS/email job.
  // Idempotent via the per-tier stamps; push-only, respects DRY_RUN.
  {
    cronExpr: "*/10 * * * *",
    name: "push-reminders",
    ttlMs: 5 * MINUTE,
    run: () => runPushReminders(),
    failMsg: "push reminder job failed",
  },
  // "Book your next one?" ~30 min after the chair empties, while the client is
  // still holding the phone. Sweeps BOTH native Appointments and synced Visits
  // (an Acuity shop has no Appointment rows at all). Every 10 minutes, so the
  // worst case lands 40 min out; idempotent via rebookPromptSentAt.
  //
  // Riding the same lease (a new job needs a job_lease seed row or it never
  // runs in production): the "Leave a tip" email about an hour after a visit
  // the shop finished, and the self-heal for a paid tip whose receipt and push
  // never went (engines/tipRequests.ts). Three steps, one after another, each
  // reported on its own - one failing never skips the others.
  {
    cronExpr: "*/10 * * * *",
    name: "rebook-nudges",
    ttlMs: 5 * MINUTE,
    run: () => runAfterVisitSteps(),
    failMsg: "rebook nudge job failed",
  },
  // The BARBER's own reminders: "next up: Sam - Fade at 2:30" before each
  // appointment, and the evening "here's tomorrow" digest. Every 5 minutes
  // because the per-barber lead time can be as short as 5; idempotent via the
  // appointment's barberNextUpSentAt stamp and a per-(shop,user,day) claim.
  {
    cronExpr: "*/5 * * * *",
    name: "barber-reminders",
    ttlMs: 4 * MINUTE,
    run: () => runBarberReminders(),
    failMsg: "barber reminder job failed",
  },
  // Targeted slots: roll every ACTIVE indefinite series ("repeat until I turn
  // it off") forward to the horizon, daily at 04:10. Idempotent via the rule's
  // weeksMaterialized cursor; no-op when no indefinite rules exist.
  {
    cronExpr: "10 4 * * *",
    name: "targeted-slot-roll-forward",
    ttlMs: 10 * MINUTE,
    run: () => rollForwardTargetedRules(),
    failMsg: "targeted slot roll-forward job failed",
  },
  // Square: proactively refresh OAuth access tokens nearing their ~30-day
  // expiry (daily at 03:00). No-op when no Square shops are connected.
  {
    cronExpr: "0 3 * * *",
    name: "square-token-refresh",
    ttlMs: 10 * MINUTE,
    run: () => refreshExpiringSquareTokens(),
    failMsg: "square token refresh sweep failed",
  },
  // Square: the same self-healing sweep Acuity gets below, for the same
  // reasons - webhooks are a single point of failure, and a synced Visit both
  // blocks native slots (#147) and drives the ~24h reminder (#212), so a
  // booking we never heard about is a double-booking and a missed reminder.
  // Offset to :15/:45 so the two integration sweeps don't run head-to-head on
  // a multi-source account (same trick as synced-visit-reminders vs
  // appointment-reminders). No-op when no Square shops are connected.
  // 🔴 A LIST, not "15-59/30": node-cron counts a step from ZERO, so that ran
  // once an hour at :30 - head-to-head with acuity-resync, the one thing the
  // offset existed to avoid (scheduler.cron.test.ts).
  // TTL just under the interval: a sweep may now run a shop's whole-book
  // import (years of history, see engines/squareResync.ts), and a lease that
  // lapsed mid-import would let the next tick start a second one.
  {
    cronExpr: "15,45 * * * *",
    name: "square-resync",
    ttlMs: 29 * MINUTE,
    run: async () => {
      const { ingested } = await runSquareResync();
      if (ingested > 0) logger.info({ ingested }, "square resync ingested bookings");
    },
    failMsg: "square resync sweep failed",
  },
  // Acuity: re-sync a recent window of appointments for every connected shop
  // every 30 minutes, so client names/numbers added or edited directly in
  // Acuity (or missed by a dropped webhook) self-heal into the searchable
  // client book without a manual Repair. Since #147, synced Visits also BLOCK
  // native slots — this resync is what keeps that mirror honest. Idempotent
  // (Visit unique key), bounded recent window, no-op when no Acuity shops are
  // connected. Generous TTL - a multi-shop account ingests sequentially.
  // Outbound mirror reconciler: drains bookings whose Acuity block never
  // finished (process died after commit), ambiguous creates that need
  // recovering by reference, and deletes that did not confirm. Every 5
  // minutes rather than 30 - an unmirrored booking is a chair Acuity will
  // happily sell twice, so the window matters. Hard no-op with no Acuity
  // shops connected; its job_lease row is seeded by the migration.
  {
    cronExpr: "*/5 * * * *",
    name: "acuity-outbound-reconcile",
    ttlMs: 4 * MINUTE,
    run: async () => {
      const r = await runAcuityOutboundReconcile();
      if (r.adopted > 0 || r.retried > 0 || r.released > 0) {
        logger.info(r, "acuity outbound reconcile");
      }
      // 🔴 AFTER the reconcile, never before: settling a party means reading
      // whether every member's block is ACTIVE, and it is the reconcile pass
      // above that turns an UNKNOWN row into ACTIVE or proves it absent. Run
      // first and every ambiguous group would simply read as "still pending".
      //
      // Deliberately folded into THIS job rather than given its own cron: a new
      // scheduled job needs a job_lease row seeded by a migration or it never
      // runs in production at all, silently.
      const g = await runGroupMirrorSettle();
      if (g.confirmed > 0 || g.compensated > 0) {
        logger.info(g, "group mirror settle");
      }
    },
    failMsg: "acuity outbound reconcile failed",
  },
  {
    cronExpr: "*/30 * * * *",
    name: "acuity-resync",
    ttlMs: 15 * MINUTE,
    run: async () => {
      const ingested = await runAcuityResync();
      if (ingested > 0) logger.info({ ingested }, "acuity resync ingested appointments");
    },
    failMsg: "acuity resync sweep failed",
  },
  // Trial-expiry reminder EMAILS to shop owners, daily at 14:00 (mid-morning
  // across US timezones - a business email, not a customer text, so quiet
  // hours don't apply). Hard no-op until BOTH billing (STRIPE_*) and email
  // (RESEND_API_KEY/EMAIL_FROM) are configured; idempotent per stage via the
  // monotonic Shop.trialReminderStage compare-and-set.
  {
    cronExpr: "0 14 * * *",
    name: "trial-reminders",
    ttlMs: 10 * MINUTE,
    run: () => runTrialReminders(),
    failMsg: "trial reminder sweep failed",
  },
  // The 14-day Premium AI trial's own ladder, 20 minutes after the signup-trial
  // sweep so the two never contend for the same mailbox in one minute. Shares
  // trialStageAt() and the same compare-and-set, and is likewise a hard no-op
  // until billing and email are both configured.
  {
    cronExpr: "20 14 * * *",
    name: "ai-trial-reminders",
    ttlMs: 10 * MINUTE,
    run: () => runAiTrialReminders(),
    failMsg: "ai trial reminder sweep failed",
  },
  // The founder's personal check-in, from his own Gmail, a day after a trial
  // ends without a plan. 15:00 UTC = 10-11 AM US Eastern, a sensible hour for
  // a note from a person. Once per shop (trialCheckInSentAt compare-and-set);
  // a no-op until billing is on, the Gmail mailbox is set and DRY_RUN is off.
  {
    cronExpr: "0 15 * * *",
    name: "trial-check-in",
    ttlMs: 10 * MINUTE,
    run: () => runTrialCheckIns(),
    failMsg: "trial check-in sweep failed",
  },
  // AI receptionist: close conversation threads idle >24h (hourly) so a
  // months-later text starts fresh instead of resuming a stale thread.
  {
    cronExpr: "30 * * * *",
    name: "receptionist-conversation-close",
    ttlMs: 5 * MINUTE,
    run: async () => {
      const closed = await autoCloseIdleConversations();
      if (closed > 0) logger.info({ closed }, "receptionist conversations auto-closed");
    },
    failMsg: "receptionist conversation close failed",
  },
  // Waitlist: expire lapsed 30-minute offer holds and advance the freed slot
  // to the NEXT eligible entry, every 2 minutes. Expiry is ENFORCED at claim
  // time (a lapsed token is refused no matter when this last ran) and the
  // grid/guards already exclude expired holds - the cadence only decides how
  // fast the next person hears about the slot. Advancement respects DRY_RUN,
  // billing gates and the per-shop toggle inside the engine.
  //
  // The same lease moves Auto-fill through its stages (advanceAutoFill) and
  // tells tier-opening members a restart left untold (resendUnnotifiedOpenings)
  // - same cadence, and a new cron with no job_lease seed row would never run
  // in production. Each part runs even if another throws, and each failure is
  // REPORTED, not only logged: settling them all means nothing reaches the
  // job-level catch below, which is a cron job's only route to Sentry.
  {
    cronExpr: "*/2 * * * *",
    name: "waitlist-offer-expiry",
    ttlMs: 4 * MINUTE,
    run: async () => {
      const halves = ["expire-due-offers", "advance-auto-fill", "resend-unnotified-openings"] as const;
      const results = await Promise.allSettled([expireDueOffers(), advanceAutoFill(), resendUnnotifiedOpenings()]);
      results.forEach((r, i) => {
        if (r.status !== "rejected") return;
        logger.error({ err: r.reason, step: halves[i] }, "waitlist sweep half failed");
        captureError(r.reason, { job: "waitlist-offer-expiry", step: halves[i] });
      });
    },
    failMsg: "waitlist offer expiry sweep failed",
  },
  // Waitlist: retire entries whose every preference window has passed, hourly
  // at :17 (off the top-of-hour rush). Expiry is a day-boundary event - an
  // entry lingering under an hour past its deadline already matches nothing,
  // it only DISPLAYS late - so a tighter cadence would buy nothing and cost a
  // scan. Writes nothing unless WAITLIST_ENTRY_EXPIRY_ENABLED is on; sends
  // nothing ever. See engines/waitlistExpiry.ts.
  {
    cronExpr: "17 * * * *",
    name: "waitlist-entry-expiry",
    ttlMs: 2 * 60 * MINUTE,
    run: () => expireDeadWaitlistEntries(),
    failMsg: "waitlist entry expiry sweep failed",
  },
  // Sweep expired slot holds every 5 minutes - BOTH kinds.
  //
  // The receptionist half is hygiene only: the slot engine + overlap guards
  // already ignore expired holds, so the chair is free the moment one lapses
  // regardless of this job's cadence. The PAYMENT half does real work - it
  // hands the chair back in Acuity and voids the customer's uncollected
  // PaymentIntent - but the chair itself is likewise already free.
  //
  // Deliberately riding the EXISTING lease rather than registering a second
  // job: a new cron with no job_lease seed row never runs in production at
  // all, and these two want the same cadence for the same reason. Both run
  // even if the first throws.
  {
    cronExpr: "*/5 * * * *",
    name: "receptionist-hold-sweep",
    ttlMs: 2 * MINUTE,
    run: async () => {
      const results = await Promise.allSettled([
        sweepExpiredHolds(),
        sweepExpiredPaymentHolds(),
        // Tip attempts nobody finished (billing/tips.ts) - same cadence, same lease.
        sweepAbandonedTipIntents(),
        // Late-cancel fees the barber never charged or waived in time
        // (services/cardFeeApproval.ts) - their cards are let go.
        sweepLapsedCardFees(),
      ]);
      for (const r of results) {
        if (r.status === "rejected") logger.error({ err: r.reason }, "hold sweep half failed");
      }
    },
    failMsg: "hold sweep failed",
  },
  // Walk-in end-of-day expiry. Hourly at :23 (off the top-of-hour rush; the
  // boundary is a day-level event, tighter cadence buys nothing). DARK by
  // default: WALK_IN_EXPIRY_ENABLED=false makes every run a dry-run that
  // reports what it WOULD retire. Sends nothing ever - see the engine header.
  {
    cronExpr: "23 * * * *",
    name: "walk-in-expiry",
    ttlMs: 2 * MINUTE,
    run: () => expireStaleWalkIns().then(() => undefined),
    failMsg: "walk-in expiry sweep failed",
  },
  // Affiliate reward holds. Hourly at :41. A qualified reward waits out the
  // policy hold (a refund window) before it becomes available, and this is
  // what ends that wait. DARK by default: with the affiliate flags off every
  // run is a dry-run that reports what it WOULD release and writes nothing.
  // Sends nothing ever - this program has no SMS and no email.
  {
    cronExpr: "41 * * * *",
    name: "affiliate-reward-hold",
    ttlMs: 5 * MINUTE,
    run: async () => {
      const result = await releaseAffiliateRewardHolds();
      if (result.due > 0) {
        logger.info(result, "affiliate reward holds swept");
      }
    },
    failMsg: "affiliate reward hold sweep failed",
  },
  // Affiliate COMMISSION holds (v2 ledger). Hourly at :43, beside the reward
  // sweep. A HELD line becomes AVAILABLE once its 30-day hold has passed AND
  // the referred business has paid its second base-plan invoice. DRY RUN while
  // AFFILIATE_COMMISSIONS_ENABLED is off - it reports what it WOULD release
  // and writes nothing. Moves no money and sends nothing, ever.
  {
    cronExpr: "43 * * * *",
    name: "affiliate-commission-hold",
    ttlMs: 5 * MINUTE,
    run: async () => {
      const result = await releaseAffiliateCommissionHolds();
      if (result.due > 0) {
        logger.info(result, "affiliate commission holds swept");
      }
    },
    failMsg: "affiliate commission hold sweep failed",
  },
  // Credit execution: reserve AVAILABLE rewards, apply them to the affiliate's
  // Stripe balance exactly once, expire the stale ones. DRY RUN while
  // AFFILIATE_CREDIT_EXECUTION_ENABLED is off - it reports what it would do.
  {
    cronExpr: "53 * * * *",
    name: "affiliate-credit-execution",
    ttlMs: 5 * MINUTE,
    run: async () => {
      const r = await runAffiliateCreditExecution();
      if (
        r.reserve.due > 0 ||
        r.expire.due > 0 ||
        (r.execute && (r.execute.applied > 0 || r.execute.failed > 0 || r.execute.abandoned > 0))
      ) {
        logger.info(r, "affiliate credit execution pass");
      }
    },
    failMsg: "affiliate credit execution failed",
  },
  // Payments reconciler: reads Stripe's own state for every Payment row whose
  // outcome is unknown (a lost reply) or stale, and repairs LOCAL rows only -
  // it never creates a charge, refund or credit. DRY RUN while
  // PAYMENTS_RECONCILE_ENABLED is off: it reports what it would repair.
  {
    cronExpr: "7,22,37,52 * * * *",
    name: "payments-reconcile",
    ttlMs: 5 * MINUTE,
    run: async () => {
      const r = await reconcilePayments();
      if (r.scanned > 0) logger.info(r, "payments reconcile pass");
    },
    failMsg: "payments reconcile failed",
  },
  // Rate-limit store hygiene: delete counter rows whose window expired >1h ago
  // every 30 min. The store is correct without this (an expired row resets on
  // the next hit), but a public launch churns many one-off IP keys that would
  // otherwise accumulate. Lease-guarded so only one replica sweeps.
  {
    cronExpr: "*/30 * * * *",
    name: "rate-limit-sweep",
    ttlMs: 5 * MINUTE,
    run: async () => {
      const deleted = await sweepExpiredRateCounters();
      if (deleted > 0) logger.debug({ deleted }, "rate-limit counters swept");
    },
    failMsg: "rate-limit sweep failed",
  },
  // The rewards-link corpus retirement worker. Every 2 minutes it looks for an
  // active PlatformOperation run and moves it forward by bounded, atomic,
  // resumable batches; with no active run (the permanent steady state) it is
  // a single indexed read and returns. An admin POST is what creates a run -
  // this job never starts one, so the cadence costs nothing until the day
  // someone deliberately pulls the trigger. TTL comfortably exceeds the
  // worker's own 60s budget so the lease cannot expire mid-batch.
  {
    cronExpr: "*/2 * * * *",
    name: "rewards-rotation",
    ttlMs: 5 * MINUTE,
    run: async () => {
      const r = await processRotationRun();
      if (r && (r.rotated > 0 || r.passHandled > 0)) {
        logger.info(
          { runId: r.runId, rotated: r.rotated, passHandled: r.passHandled, done: r.done },
          "rewards rotation progressed",
        );
      }
    },
    failMsg: "rewards rotation worker failed",
  },
  // Email outbox: send the cancellation notices whose intents were committed
  // with the cancellation itself. Every minute, because a customer learning
  // their haircut is gone is time-sensitive; bounded batches, and a claim that
  // ages out so a worker dying mid-send cannot strand a row. No active intents
  // means one indexed read.
  {
    cronExpr: "* * * * *",
    name: "email-outbox",
    ttlMs: 3 * MINUTE,
    run: async () => {
      const r = await runEmailOutbox();
      if (r.sent > 0 || r.abandoned > 0) {
        logger.info(r, "email outbox progressed");
      }
    },
    failMsg: "email outbox worker failed",
  },
  // Review notifications: tell the shop a customer reviewed it.
  //
  // 🔴 THE FAST PATH IS THE REVIEW ROUTE'S OWN KICK, NOT THIS. The submit
  // drains that review's rows immediately after its transaction commits, so a
  // barber normally hears within seconds. This pass exists for the window in
  // which that process dies mid-send, and for the retry schedule of anything
  // the provider refused. With no pending rows - the steady state - it is one
  // indexed read and returns.
  //
  // TTL comfortably exceeds the per-row lease so the job's lease cannot expire
  // while a row it claimed is still being worked.
  {
    cronExpr: "* * * * *",
    name: "review-notify-outbox",
    ttlMs: 5 * MINUTE,
    run: async () => {
      const r = await runReviewNotifyOutbox();
      if (r.sent > 0 || r.failed > 0 || r.abandoned > 0) {
        logger.info(r, "review notify outbox progressed");
      }
    },
    failMsg: "review notify outbox worker failed",
  },
  // Client broadcasts: drain the frozen recipient rows of any blast a shop has
  // queued. Every minute, because a barber who has just pressed send is
  // watching the progress line move.
  //
  // 🔴 THIS IS THE ONLY THING THAT DELIVERS A BROADCAST. The send request
  // freezes the audience, reserves the allowance and answers 202 - it does not
  // send, deliberately, so that a deploy in the following seconds costs a
  // minute rather than stranding the blast in SENDING with nothing to resume
  // it. Bounded batches, a claim that ages out, and a per-recipient unique
  // index underneath: two replicas here cannot mail anybody twice.
  //
  // TTL is generous (10min) because a large blast's pass is a few hundred
  // provider round-trips; if the lease expired mid-pass a second replica could
  // start claiming rows this one still holds.
  {
    cronExpr: "* * * * *",
    name: "broadcast-worker",
    ttlMs: 10 * MINUTE,
    run: async () => {
      const r = await runBroadcastWorker();
      if (r.sent > 0 || r.failed > 0 || r.abandoned > 0 || r.finalized > 0) {
        logger.info(r, "broadcast worker progressed");
      }
    },
    failMsg: "broadcast worker failed",
  },
  // My ChairBack sign-in codes: deliver the challenges whose rows were
  // committed with the code itself.
  //
  // 🔴 THE FAST PATH IS THE REQUEST'S OWN KICK, NOT THIS. A customer is
  // staring at a code field, so the sign-in route claims and delivers its own
  // row immediately. This pass exists for the seconds in which that process
  // dies, freezes or is redeployed: it is what turns "the code never came and
  // the cooldown says wait" into a delay of under a minute. Claims age out in
  // 90s, so a crashed attempt is retried, and email retries carry the
  // provider's idempotency key.
  {
    cronExpr: "* * * * *",
    name: "customer-signin-outbox",
    ttlMs: 3 * MINUTE,
    run: async () => {
      const r = await runCustomerSignInOutbox();
      if (r.sent > 0 || r.failed > 0 || r.abandoned > 0 || r.expired > 0) {
        logger.info(r, "customer sign-in outbox progressed");
      }
    },
    failMsg: "customer sign-in outbox worker failed",
  },
  // Live-demo shop: nightly restore to canonical state at 04:00 (quietest
  // hour). Clears viewer-submitted junk and re-rolls the seeded dates so the
  // demo never goes stale. No-op on envs without a seeded demo tenant.
  {
    cronExpr: "0 4 * * *",
    name: "demo-reset",
    ttlMs: 10 * MINUTE,
    run: () => runDemoReset(),
    failMsg: "demo reset failed",
  },
  // Loyalty tiers whose rules move with time: "2 visits in the last 30 days"
  // stops being true with nobody touching anything, and money moves on refunds
  // and checkouts. Daily at 03:30 re-stamps only the shops with such rules; a
  // shop on plain visit counts is kept exact by its visit writes.
  {
    cronExpr: "30 3 * * *",
    name: "tier-recompute",
    ttlMs: 30 * MINUTE,
    run: async () => {
      const r = await runTierRecompute();
      if (r.changed > 0 || r.failed > 0) logger.info(r, "tier recompute moved clients");
    },
    failMsg: "tier recompute failed",
  },
  // Each live shop's `handle.getchairback.com` attached to the web project
  // (and released when its page goes off or its handle changes). Does nothing
  // until SHOP_SUBDOMAINS_ENABLED; a small batch every 10 minutes.
  {
    cronExpr: "4,14,24,34,44,54 * * * *",
    name: "shop-subdomains",
    ttlMs: 9 * MINUTE,
    run: async () => {
      await syncShopSubdomains();
    },
    failMsg: "shop subdomain sync failed",
  },
];

/**
 * Startup guard for the UPDATE-only lease acquire: any scheduled name with no
 * seeded job_lease row can never win a lease, so its job never runs — and the
 * per-tick miss logs at debug, below prod LOG_LEVEL. Surface that loudly, once,
 * at boot. Best-effort: a transient DB error here must not crash startup.
 */
async function verifyLeaseRows(): Promise<void> {
  try {
    const rows = await prisma.$queryRaw<{ name: string }[]>`SELECT "name" FROM "job_lease"`;
    const seeded = new Set(rows.map((r) => r.name));
    const missing = SCHEDULED_JOBS.map((j) => j.name).filter((n) => !seeded.has(n));
    if (missing.length > 0) {
      logger.error(
        { missing },
        "job_lease rows MISSING - these cron jobs will NEVER run; add a *_lease_seed migration",
      );
    }
  } catch (err) {
    logger.error({ err }, "job_lease startup verification failed");
  }
}

/**
 * The rebook-nudges job's three steps. Production calls each with NO
 * arguments: the sweeps' scope options exist for tests only.
 */
export async function runAfterVisitSteps(): Promise<void> {
  const steps: [string, () => Promise<unknown>][] = [
    ["rebook-nudges", () => runRebookNudges()],
    ["tip-requests", () => runTipRequestSweep()],
    ["tip-announce-repair", () => repairUnannouncedTips()],
  ];
  for (const [step, run] of steps) {
    try {
      await run();
    } catch (err) {
      logger.error({ step, errName: err instanceof Error ? err.name : "unknown" }, "after-visit step failed");
      captureError(err, { job: "rebook-nudges", step });
    }
  }
}

export function startScheduler(): void {
  if (!env.ENABLE_SCHEDULER) {
    logger.info("scheduler disabled (ENABLE_SCHEDULER=false)");
    return;
  }
  logger.info("scheduler running IN-PROCESS — multi-replica safe via job_lease");

  for (const job of SCHEDULED_JOBS) {
    cron.schedule(job.cronExpr, () => {
      void withLease(job.name, job.ttlMs, job.run).catch((err) => {
        // A failed cron job has no request, no 500 and no user to complain -
        // this catch is its entire visibility, so it reports as well as logs.
        logger.error({ err }, job.failMsg);
        captureError(err, { job: job.name });
      });
    });
  }

  void verifyLeaseRows();
  logger.info("scheduler started");
}
