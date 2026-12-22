import { Router } from "express";
import { z } from "zod";
import { apiEnv, BILLING, HEARD_ABOUT_IDS, PLANS } from "@chairback/config";
import { prisma } from "@chairback/db";
import { requireUser } from "../middleware/auth.js";
import { requireAdmin } from "../middleware/admin.js";
import { adminStepUpRouter, adminTwoStepRouter, requireAdminStepUp } from "./adminPortal.stepUp.js";
import { awardsAdminRouter } from "./awardsAdmin.js";
import { readBookingRefusals } from "../services/bookingRefusal.js";
import { readEmailDeliverySummary } from "../services/emailDelivery.js";
import { readPlatformSwitch, setPlatformSwitch } from "../services/platformSwitches.js";
import {
  readLatestRotationRun,
  rotateAllEnabled,
  startOrGetRotationRun,
} from "../services/rewardsRotation.js";
import {
  ACTIVE_STATUSES,
  billingEnabled,
  connectEnabled,
  hasActiveAccess,
} from "../billing/stripe.js";
import { emailEnabled } from "../messaging/email.js";
import { pushEnabled } from "../messaging/push.js";
import { squareEnabled } from "../square/client.js";
import { walletEnabled } from "../wallet/pass.js";
import { receptionistConfigured } from "../receptionist/config.js";
import { buildPreflight } from "../ops/preflight.js";
import { fetchWebConfig } from "../ops/webConfig.js";
import { affiliateAdminRouter } from "./adminPortal.affiliate.js";
import { partnerAdminRouter } from "./adminPortal.partners.js";
import { noticeAdminRouter } from "./adminPortal.notices.js";
import { logger } from "../logger.js";
import { notifyCompEnded, type CompEndedOutcome } from "../engines/trialReminder.js";

/**
 * Operator portal API (the founder's own admin surface). Session-gated to
 * isAdmin users only - distinct from the ADMIN_TOKEN cron endpoints in
 * admin.ts. Read-only metrics + the one write the operator needs day to day:
 * comping a shop to free full access.
 */
export const adminPortalRouter: Router = Router();
adminPortalRouter.use(requireUser, requireAdmin);

// 🔴 ADMIN TWO-STEP (adminPortal.stepUp.ts). The ways in come first; then the
// gate, in front of EVERY route and sub-router below it - so it must stay
// right here, above them all.
adminPortalRouter.use("/step-up", adminStepUpRouter);
adminPortalRouter.use(requireAdminStepUp);
adminPortalRouter.use("/two-step", adminTwoStepRouter);

// Affiliate program review (its own file; inherits the gates above, and adds
// the AFFILIATE_PROGRAM_ENABLED dark-launch check - while the program is off,
// even an admin sees 404 here).
adminPortalRouter.use("/affiliate", affiliateAdminRouter);

// Partner program (cash for people with a code; its own file, same gates).
adminPortalRouter.use("/partners", partnerAdminRouter);

// Provider of the Month: applications, and choosing who wins (same gates).
adminPortalRouter.use("/awards", awardsAdminRouter);

// Platform notices: the status banner on every barber's dashboard (same gates).
adminPortalRouter.use("/notices", noticeAdminRouter);

const MS_PER_DAY = 86_400_000;

// Topline metrics for the dashboard cards.
adminPortalRouter.get("/metrics", async (_req, res) => {
  const now = new Date();
  const weekAgo = new Date(now.getTime() - 7 * MS_PER_DAY);

  const [totalShops, newThisWeek, statusGroups, compCount, totalClients, totalVisits] =
    await Promise.all([
      prisma.shop.count(),
      prisma.shop.count({ where: { createdAt: { gte: weekAgo } } }),
      prisma.shop.groupBy({ by: ["subscriptionStatus", "plan"], _count: { _all: true } }),
      prisma.shop.count({ where: { compAccess: true } }),
      prisma.client.count(),
      prisma.visit.count(),
    ]);

  const PAYING = new Set(["active", "past_due"]);
  let paying = 0;
  let trialing = 0;
  let mrrEstimate = 0;
  // How the paying shops split across the plans they chose - the same
  // "paying" as the Paying card, so the numbers add up to it.
  const payingByPlan: Record<string, number> = {};
  for (const g of statusGroups) {
    if (g.subscriptionStatus === "trialing") trialing += g._count._all;
    if (!PAYING.has(g.subscriptionStatus)) continue;
    paying += g._count._all;
    payingByPlan[g.plan] = (payingByPlan[g.plan] ?? 0) + g._count._all;
    // Only true paying subscriptions count toward MRR - comps are
    // revenue-neutral - and each at ITS plan's price: a Starter shop is not a
    // Premium shop's worth of revenue.
    const price =
      (PLANS as Record<string, { priceMonthlyUsd: number } | undefined>)[g.plan]
        ?.priceMonthlyUsd ?? BILLING.priceMonthlyUsd;
    mrrEstimate += g._count._all * price;
  }
  mrrEstimate = Math.round(mrrEstimate * 100) / 100;

  res.json({
    billingEnabled: billingEnabled(),
    priceMonthlyUsd: BILLING.priceMonthlyUsd,
    totalShops,
    newThisWeek,
    paying,
    payingByPlan,
    trialing,
    comped: compCount,
    mrrEstimate,
    totalClients,
    totalVisits,
  });
});

// Every shop, newest first, with the operator-relevant fields. Optional ?q=
// filters by shop name or owner email.
adminPortalRouter.get("/shops", async (req, res) => {
  const q = String(req.query.q ?? "").trim();
  const where = q
    ? {
        OR: [
          { name: { contains: q, mode: "insensitive" as const } },
          { owner: { email: { contains: q, mode: "insensitive" as const } } },
        ],
      }
    : {};
  const shops = await prisma.shop.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: 200,
    include: {
      owner: { select: { email: true, name: true } },
      _count: { select: { clients: true, visits: true } },
    },
  });

  res.json({
    shops: shops.map((s) => ({
      id: s.id,
      name: s.name,
      slug: s.slug,
      industry: s.industry,
      ownerEmail: s.owner.email,
      ownerName: s.owner.name,
      plan: s.plan,
      subscriptionStatus: s.subscriptionStatus,
      compAccess: s.compAccess,
      schoolPartner: s.schoolPartner,
      studentStatus: s.studentStatus,
      subscribed:
        Boolean(s.stripeSubscriptionId) && ACTIVE_STATUSES.has(s.subscriptionStatus),
      hasAccess: hasActiveAccess(s),
      trialEndsAt: s.trialEndsAt?.toISOString() ?? null,
      clientCount: s._count.clients,
      visitCount: s._count.visits,
      createdAt: s.createdAt.toISOString(),
    })),
  });
});

/** The recent column on the "How did you hear about us?" chart. */
const SIGNUP_SOURCE_DAYS = 30;

// "How did you hear about us?" counted across every business, all time and
// recently. Every answer is always listed, so a zero reads as nobody picking it.
// No answer is its own number: it is every business from before the question.
adminPortalRouter.get("/signup-sources", async (_req, res) => {
  const since = new Date(Date.now() - SIGNUP_SOURCE_DAYS * MS_PER_DAY);
  const [allTime, recent] = await Promise.all([
    prisma.shop.groupBy({ by: ["heardAbout"], _count: { _all: true } }),
    prisma.shop.groupBy({
      by: ["heardAbout"],
      where: { createdAt: { gte: since } },
      _count: { _all: true },
    }),
  ]);
  const count = (rows: typeof allTime, id: string | null): number =>
    rows.find((r) => r.heardAbout === id)?._count._all ?? 0;
  res.json({
    days: SIGNUP_SOURCE_DAYS,
    answers: HEARD_ABOUT_IDS.map((id) => ({
      id,
      total: count(allTime, id),
      recent: count(recent, id),
    })),
    noAnswer: { total: count(allTime, null), recent: count(recent, null) },
  });
});

// Platform-wide usage analytics (the founder's "what's actually happening"
// tracker). Cross-shop aggregates - runs as the raw `prisma` owner role, so it
// sees every tenant's rows (the admin gate above is the only access control).
// ?days= sets the window for the time-series + engagement counts (7..365,
// default 30); the top lists count over that same window.
adminPortalRouter.get("/analytics", async (req, res) => {
  const days = Math.min(365, Math.max(7, Number(req.query.days) || 30));
  const now = new Date();
  const since = new Date(now.getTime() - days * MS_PER_DAY);

  const [
    completedVisits,
    serviceGroups,
    redemptionRows,
    promoUses,
    nudgeGroups,
    nudgeBookings,
  ] = await Promise.all([
    // Time series + total: completed visits keyed by completedAt within window.
    prisma.visit.findMany({
      where: { status: "COMPLETED", completedAt: { gte: since } },
      select: { completedAt: true },
    }),
    // Top services across all completed visits in window. serviceName is free
    // text from Acuity (or null for manual visits), grouped as-is.
    prisma.visit.groupBy({
      by: ["serviceName"],
      where: { status: "COMPLETED", completedAt: { gte: since } },
      _count: { _all: true },
    }),
    // Reward redemptions: real redemptions still standing. note carries the
    // reward name even after the Reward row is deleted (rewardId -> null).
    //  - reversalOfId: null  excludes CORRECTION rows (undoing an earn/bonus
    //    writes an offsetting punchesRedeemed > 0 row with an "undo:"/"edit:"
    //    note that would otherwise inflate the total).
    //  - reversedAt: null    excludes redemptions the barber later undid (the
    //    redemption didn't ultimately happen).
    prisma.punchLedger.findMany({
      where: {
        punchesRedeemed: { gt: 0 },
        createdAt: { gte: since },
        reversalOfId: null,
        reversedAt: null,
      },
      select: { note: true },
    }),
    // Promo redemptions recorded at the chair.
    prisma.promotionRedemption.count({ where: { redeemedAt: { gte: since } } }),
    // SMS outcomes by status (SENT/FAILED/SKIPPED/PENDING) in window.
    prisma.nudge.groupBy({
      by: ["status"],
      where: { createdAt: { gte: since } },
      _count: { _all: true },
    }),
    // Texts that led to a rebooking (attribution) in window.
    prisma.nudge.count({
      where: { createdAt: { gte: since }, resultedInBookingAt: { not: null } },
    }),
  ]);

  // Bucket completed visits into local-ish daily counts (UTC day key). The web
  // layer renders the labels; here we just emit a dense YYYY-MM-DD -> count map.
  const byDay = new Map<string, number>();
  for (let i = 0; i < days; i++) {
    const d = new Date(since.getTime() + i * MS_PER_DAY);
    byDay.set(d.toISOString().slice(0, 10), 0);
  }
  for (const v of completedVisits) {
    if (!v.completedAt) continue;
    const key = v.completedAt.toISOString().slice(0, 10);
    if (byDay.has(key)) byDay.set(key, (byDay.get(key) ?? 0) + 1);
  }
  const visitsByDay = Array.from(byDay, ([date, count]) => ({ date, count }));

  const topServices = serviceGroups
    .map((g) => ({ name: g.serviceName?.trim() || "Unspecified", count: g._count._all }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);

  // Collapse redemptions by reward name (note). The query already excludes earn
  // rows (punchesRedeemed = 0) and correction rows (reversalOfId not null), so
  // only real redemptions reach here.
  const rewardCounts = new Map<string, number>();
  for (const r of redemptionRows) {
    const name = r.note?.trim() || "Reward";
    rewardCounts.set(name, (rewardCounts.get(name) ?? 0) + 1);
  }
  const topRewards = Array.from(rewardCounts, ([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);

  const nudgeByStatus = new Map(nudgeGroups.map((g) => [g.status, g._count._all]));

  res.json({
    days,
    since: since.toISOString(),
    completedVisits: completedVisits.length,
    visitsByDay,
    topServices,
    topRewards,
    rewardRedemptions: redemptionRows.length,
    promoRedemptions: promoUses,
    sms: {
      sent: nudgeByStatus.get("SENT") ?? 0,
      failed: nudgeByStatus.get("FAILED") ?? 0,
      skipped: nudgeByStatus.get("SKIPPED") ?? 0,
      pending: nudgeByStatus.get("PENDING") ?? 0,
      ledToBooking: nudgeBookings,
    },
  });
});

/**
 * Launch preflight - which integrations are actually live on THIS deployment.
 *
 * Every capability boolean comes from the subsystem's own `*Enabled()` helper
 * rather than being re-derived here, so the report can never disagree with the
 * gate that actually runs. Returns booleans, counts and non-secret scalars
 * only - never a key or secret value.
 */
adminPortalRouter.get("/preflight", async (_req, res) => {
  // The web half is fetched, not read: it lives in another deployment's
  // environment. Null when unreachable, which the report states plainly rather
  // than quietly omitting.
  const web = await fetchWebConfig();
  res.json(
    buildPreflight(
      apiEnv(),
      {
        billing: billingEnabled(),
        connect: connectEnabled(),
        email: emailEnabled(),
        push: pushEnabled(),
        wallet: walletEnabled(),
        square: squareEnabled(),
        receptionist: receptionistConfigured(),
      },
      Boolean(process.env.WEB_PROXY_SECRET),
      web,
    ),
  );
});

/**
 * THE TEXTING SWITCH. Every text costs money; email and app notifications do
 * not. Off stops every SMS on the platform (reminders, alerts, the AI
 * receptionist) except the one-time codes a customer asks for - sign-in and a
 * saved card's code, which follow SMS_SIGNIN_ENABLED (see signInTextsEnabled
 * in messaging/twilio.ts) - and moves what has an email or push version there. It
 * takes effect in this process at once and in every other within
 * services/platformSwitches.ts REFRESH_MS - no deploy, no restart.
 *
 * GET answers from the DATABASE, not this process's copy, so the page shows
 * what every replica is converging to. `source` says whether an admin has set
 * it yet or the SMS_ENABLED environment default still applies.
 */
adminPortalRouter.get("/switches/sms", async (_req, res) => {
  const stored = await readPlatformSwitch("sms");
  res.json({
    enabled: stored ? stored.enabled : apiEnv().SMS_ENABLED,
    source: stored ? "admin" : "default",
    updatedAt: stored ? stored.updatedAt.toISOString() : null,
    updatedByEmail: stored?.updatedByEmail ?? null,
  });
});

const smsSwitchSchema = z.object({ enabled: z.boolean() }).strict();

adminPortalRouter.post("/switches/sms", async (req, res) => {
  const parsed = smsSwitchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid_input" });
    return;
  }
  const saved = await setPlatformSwitch("sms", parsed.data.enabled, req.userId!);
  res.json({ ok: true, enabled: saved.enabled, updatedAt: saved.updatedAt.toISOString() });
});

// Comp a shop to free full access (or revoke it). The one operator write that
// isn't better done in the Stripe dashboard - it's independent of Stripe.
const compSchema = z.object({ compAccess: z.boolean() }).strict();

adminPortalRouter.post("/shops/:shopId/comp", async (req, res) => {
  const parsed = compSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid_input" });
    return;
  }
  const before = await prisma.shop.findUnique({
    where: { id: req.params.shopId },
    select: { compAccess: true, studentStatus: true },
  });
  if (!before) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  // An enrolled student business is free BECAUSE of its enrollment, and its
  // school ends that (services/studentBusiness.ts). A comp switched here
  // would be stripped the day the school licenses them - or, switched off,
  // lock a student out mid-course. The school changes it, not this switch.
  if (before.studentStatus === "enrolled") {
    res.status(409).json({ error: "student_business" });
    return;
  }
  let shop: { id: string; compAccess: boolean };
  try {
    shop = await prisma.shop.update({
      where: { id: req.params.shopId },
      // compEndedAt records the comp ENDING (and is cleared by a new comp), so
      // a shop left without a plan is told its complimentary access ended -
      // not that a trial it may never have had is over (lapseReasonFor).
      data: {
        compAccess: parsed.data.compAccess,
        ...(before.compAccess && !parsed.data.compAccess ? { compEndedAt: new Date() } : {}),
        ...(parsed.data.compAccess ? { compEndedAt: null } : {}),
      },
      select: { id: true, compAccess: true },
    });
  } catch {
    res.status(404).json({ error: "not_found" });
    return;
  }
  // Comp switched OFF: if that left the shop with no plan, the owner hears it
  // now ("your free access has ended - choose a plan") rather than finding a
  // locked dashboard. A failed send never undoes the switch.
  let ownerEmail: CompEndedOutcome | "failed" | undefined;
  if (before.compAccess && !shop.compAccess) {
    ownerEmail = await notifyCompEnded(shop.id).catch((err: unknown) => {
      logger.error({ err, shopId: shop.id }, "comp-ended email failed");
      return "failed" as const;
    });
  }
  res.json({ ok: true, ...shop, ...(ownerEmail ? { ownerEmail } : {}) });
});

/**
 * Start a fresh free trial for a shop that has none running: BILLING.trialDays
 * from NOW, the same length every new shop gets (Eric, 2026-12-22 - a barber
 * coming back to an old account needed one, and the only tool was a comp that
 * somebody had to remember to switch off).
 *
 *  - A trial that is still running is refused, so a double click, or a second
 *    admin, can never stack two.
 *  - A shop with a live subscription is refused: Stripe already decides its
 *    access, and trial days on top would change nothing it can see.
 *  - The reminder mark goes back to 0. It is a high-water mark, so without
 *    this a shop already told "your trial has ended" would be unlocked and
 *    then locked again two weeks later in silence.
 *  - compEndedAt is cleared: when this ends, what ended is a trial.
 *
 * A comped shop may be given one: its comp can then be switched off and it
 * simply carries on under the trial.
 */
adminPortalRouter.post("/shops/:shopId/trial", async (req, res) => {
  const shop = await prisma.shop.findUnique({
    where: { id: req.params.shopId },
    select: { id: true, trialEndsAt: true, subscriptionStatus: true, studentStatus: true },
  });
  if (!shop) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  // Free because its school enrolled it, and only the school ends that.
  if (shop.studentStatus === "enrolled") {
    res.status(409).json({ error: "student_business" });
    return;
  }
  if (ACTIVE_STATUSES.has(shop.subscriptionStatus) || shop.subscriptionStatus === "unpaid") {
    res.status(409).json({ error: "has_subscription" });
    return;
  }
  const now = new Date();
  if (shop.trialEndsAt !== null && shop.trialEndsAt.getTime() > now.getTime()) {
    res.status(409).json({ error: "trial_running", trialEndsAt: shop.trialEndsAt.toISOString() });
    return;
  }
  const trialEndsAt = new Date(now.getTime() + BILLING.trialDays * MS_PER_DAY);
  // Compare-and-set on what was just read: of two presses at once, one wins.
  const { count } = await prisma.shop.updateMany({
    where: { id: shop.id, trialEndsAt: shop.trialEndsAt, subscriptionStatus: shop.subscriptionStatus },
    data: { trialEndsAt, trialReminderStage: 0, compEndedAt: null },
  });
  if (count === 0) {
    res.status(409).json({ error: "changed_meanwhile" });
    return;
  }
  logger.info({ shopId: shop.id, adminUserId: req.userId, trialEndsAt }, "admin gave a free trial");
  res.json({ ok: true, id: shop.id, trialEndsAt: trialEndsAt.toISOString() });
});

// Mark a shop as a SCHOOL PARTNER (or take it back). A school's owner can
// make businesses on its team free student businesses, so this is an operator
// decision, never the shop's own. Switching it off stops NEW enrollments; the
// students it already has stay as they are until the school licenses them.
const schoolSchema = z.object({ schoolPartner: z.boolean() }).strict();

adminPortalRouter.post("/shops/:shopId/school", async (req, res) => {
  const parsed = schoolSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid_input" });
    return;
  }
  const { count } = await prisma.shop.updateMany({
    where: { id: req.params.shopId },
    data: { schoolPartner: parsed.data.schoolPartner },
  });
  if (count === 0) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  logger.info({ shopId: req.params.shopId, schoolPartner: parsed.data.schoolPartner }, "school partner switched");
  res.json({ ok: true, id: req.params.shopId, schoolPartner: parsed.data.schoolPartner });
});

/**
 * THE CORPUS RETIREMENT: rotate every client's magicToken, platform-wide.
 *
 * Run ONCE, deliberately, after the phone-recovery doors are live (#340,
 * #342): it kills every /r/ link ever texted, stored, forwarded or
 * screenshotted - the entire historical Nudge-body corpus in one move,
 * including copies no cleanup script can reach. Wallet passes are poked so
 * their QRs re-bake; every dead link lands on the recovery door.
 *
 * 🔴 THIS ENDPOINT DOES NOT DO THE WORK. It creates (or resumes) ONE durable
 * PlatformOperation run and answers 202 with its id; the lease-guarded
 * `rewards-rotation` scheduler job traverses the customer table in bounded,
 * atomic, resumable batches. An HTTP request must never hold open across an
 * unbounded table - a timeout or deploy mid-loop would strand a half-rotated
 * corpus with no resume point.
 *
 * A START-TIME PREFLIGHT sits in front of a brand-new run: if any Wallet
 * pass registration exists while wallet delivery is unavailable (certs
 * unconfigured, or DRY_RUN suppressing dispatch), this answers 409
 * `wallet_refresh_unavailable` and creates nothing - rotation would
 * otherwise invalidate the rewards URL inside every pass QR with no way to
 * push the refresh. With zero registrations there is nothing to refresh, so
 * rotation proceeds regardless of configuration. Resuming an already-durable
 * run is never refused: its pass tasks are waiting to be retried.
 *
 * THREE independent gates, all required:
 *   1. isAdmin (the router's own middleware),
 *   2. REWARDS_ROTATE_ALL_ENABLED=true - default FALSE, fail-closed;
 *      enabling it starts NOTHING on its own,
 *   3. the exact confirm phrase, because there is no undo.
 *
 * Concurrency-safe by construction: exclusivity is a partial unique INDEX on
 * the run table, so two simultaneous valid confirmations produce exactly one
 * run - the loser reads the winner's and never starts a second traversal.
 */
const rotateAllSchema = z
  .object({ confirm: z.literal("ROTATE ALL REWARDS LINKS") })
  .strict();

adminPortalRouter.post("/rotate-all-rewards-links", async (req, res) => {
  if (!rotateAllEnabled()) {
    res.status(403).json({ error: "rotation_disabled" });
    return;
  }
  const parsed = rotateAllSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "confirm_phrase_required" });
    return;
  }
  const run = await startOrGetRotationRun({ adminUserId: req.userId! });
  if (!run.ok) {
    // Wallet passes exist but their QRs cannot be refreshed. Rotating now
    // would strand real customers holding a silently dead QR, and the run
    // would report itself complete. Fixed classification, nothing created.
    res.status(409).json({ error: run.reason });
    return;
  }
  // 202 either way: the caller's intent ("retire the corpus") is now durable,
  // whether this request created the run or joined the one already going.
  res.status(202).json({ ok: true, runId: run.runId, status: run.status, created: run.created });
});

/** Run state for the admin: counts and status ONLY - the record holds no
 * token, URL, phone, name or body to leak. */
adminPortalRouter.get("/rotate-all-rewards-links", async (_req, res) => {
  const run = await readLatestRotationRun();
  if (!run) {
    res.json({ run: null, enabled: rotateAllEnabled() });
    return;
  }
  res.json({ run, enabled: rotateAllEnabled() });
});

/**
 * Booking refusals - the canary board.
 *
 * A refused booking leaves no row anywhere, which is why a read/write parity
 * bug (#344) turned customers away for two months in silence. This is the
 * place to look when a barber says "people can't book": counts by error code
 * and shop, nothing customer-shaped.
 */
adminPortalRouter.get("/booking-refusals", async (req, res) => {
  const days = Math.min(Math.max(Number.parseInt(String(req.query.days ?? "7"), 10) || 7, 1), 31);
  res.json(await readBookingRefusals(new Date(), days));
});

/**
 * Email delivery board. Answers "are our emails arriving?" with evidence -
 * counts by status and by kind over the last N days. Counts only; the ledger
 * stores no address, subject or body.
 */
adminPortalRouter.get("/email-delivery", async (req, res) => {
  const days = Math.min(Math.max(Number.parseInt(String(req.query.days ?? "7"), 10) || 7, 1), 31);
  res.json(await readEmailDeliverySummary(new Date(), days));
});
