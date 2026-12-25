import { apiEnv } from "@chairback/config";
import { forShop, prisma, runWithShop } from "@chairback/db";
import { logger } from "../logger.js";
import { appointmentWalletEnabled } from "../wallet/appointmentPass.js";
import { redactForAudit } from "../messaging/auditBody.js";
import {
  buildAppointmentConfirmationBody,
  buildAppointmentConfirmationEmail,
  buildAppointmentReminderBody,
  buildAppointmentReminderEmail,
  buildSyncedVisitReminderBody,
  buildSyncedVisitReminderEmail,
  formatApptDayAt,
  formatApptTime,
  type EmailPrice,
} from "../messaging/templates.js";
import { appointmentPaymentSnapshot, SERVICE_PAYMENT_PURPOSES } from "../engines/appointmentPayment.js";
import { snapshotOf } from "../engines/addOns.js";
import { clientFacingPrice } from "../engines/bookedPrice.js";
import { getMessageProvider, smsEnabled } from "../messaging/twilio.js";
import { emailDispatchMode, emailEnabled, sendEmail } from "../messaging/email.js";
import { appointmentDeepLink } from "./barberNotify.js";
import { sendToChair } from "./chairAlerts.js";
import { sendPushToClient, sendPushToUser } from "../messaging/push.js";
import { inQuietHours } from "../engines/quietHours.js";
import { hasActiveAccess } from "../billing/stripe.js";
import { trackBackgroundWork } from "../backgroundWork.js";
import { specialKindOf, specialKinds, specialNameSuffix } from "../engines/specialBooking.js";
import { hasPremiumAccess } from "../billing/entitlements.js";

/**
 * Transactional appointment notifications for the NATIVE booking engine: a
 * confirmation the instant a customer self-books, and a reminder ~24h before.
 * Two independent channels fire from each helper:
 *
 *  - SMS: reuses the loyalty-text infrastructure (Twilio provider honoring
 *    DRY_RUN + the write-ahead Nudge ledger) and the SAME consent/quiet-hours/
 *    billing gates. Stamped on confirmationSentAt / reminderSentAt.
 *  - EMAIL: the Resend seam (messaging/email.ts, honoring DRY_RUN). Looser gate -
 *    email is transactional and unregulated the way SMS is, so it needs ONLY a
 *    valid address + active access + a non-archived client. NO sms consent, NO
 *    quiet hours. This is why email delivers even while SMS is dark (no 10DLC).
 *    Stamped on confirmationEmailSentAt / reminderEmailSentAt (separate from the
 *    SMS stamp) so a customer can get BOTH, like Acuity.
 *
 * Differences from loyaltyNotify:
 *  - NOT gated by shop.loyaltyTextsEnabled. The customer explicitly asked to be
 *    booked; the confirmation is the receipt for that action, independent of
 *    whether the shop runs loyalty confirmations.
 *  - kind "appointment" on the Nudge row, so (like loyalty) it is NOT counted
 *    against the marketing dailySendCap.
 *  - quiet hours (SMS only): the CONFIRMATION skips when quiet (the on-screen +
 *    manage page already confirm); the REMINDER job DEFERS instead (see
 *    appointmentReminders). Email ignores quiet hours entirely.
 *
 * Both helpers run AFTER the booking is durably saved and never throw - a send
 * issue is logged + recorded (on the Nudge row for SMS), never rolled back onto
 * the booking flow.
 */

const SHOP_SELECT = {
  id: true,
  name: true,
  timezone: true,
  subscriptionStatus: true,
  pastDueSince: true,
  trialEndsAt: true,
  compAccess: true,
  plan: true,
  twilioNumber: true,
  // "Where is it?" is the most-asked question about an appointment, and the
  // confirmation was the one message that never answered it.
  addressStreet: true,
  addressCity: true,
  addressRegion: true,
  addressPostal: true,
  // The owner's note for clients ("Please arrive 10 minutes early"): on the
  // confirmation and reminder EMAILS, never the texts (config/clientNote.ts).
  clientNote: true,
  // The owner's own subject and message on those two emails, and whether they
  // show the price (config/clientEmails.ts).
  confirmEmailSubject: true,
  confirmEmailMessage: true,
  reminderEmailSubject: true,
  reminderEmailMessage: true,
  emailShowPrice: true,
} as const;

type ApptShop = {
  id: string;
  name: string;
  timezone: string;
  subscriptionStatus: string;
  pastDueSince: Date | null;
  trialEndsAt: Date | null;
  compAccess: boolean;
  plan: string;
  twilioNumber: string | null;
  addressStreet: string | null;
  addressCity: string | null;
  addressRegion: string | null;
  addressPostal: string | null;
  clientNote: string | null;
  confirmEmailSubject: string | null;
  confirmEmailMessage: string | null;
  reminderEmailSubject: string | null;
  reminderEmailMessage: string | null;
  emailShowPrice: boolean;
};

type ApptClient = {
  optedOut: boolean;
  smsConsentAt: Date | null;
  phone: string | null;
  email: string | null;
  archivedAt: Date | null;
};

/** SMS gate. Returns the skip reason, or null to proceed. */
function skipReason(
  shop: ApptShop,
  client: ApptClient,
  now: Date,
): string | null {
  // Texting switched off platform-wide: every client gets the EMAIL twin.
  if (!smsEnabled()) return "sms_disabled";
  if (!hasActiveAccess(shop, { now })) return "no_active_access";
  // Texts are a Premium feature; a Starter shop's clients get the EMAIL twin
  // (emailSkipReason below deliberately does not check this).
  if (!hasPremiumAccess(shop, { now })) return "texts_not_in_plan";
  if (client.archivedAt !== null) return "client_archived";
  if (client.optedOut) return "client_opted_out";
  if (client.smsConsentAt === null) return "no_sms_consent";
  if (!client.phone) return "no_phone";
  if (inQuietHours(shop.timezone, now)) return "quiet_hours";
  return null;
}

/**
 * EMAIL gate - deliberately looser than SMS. Email is transactional and not
 * subject to the SMS consent/quiet-hours regime, so it only needs the email
 * seam configured, a valid address, active access, and a non-archived client.
 * `emailTo` prefers the appointment's typed email, falling back to the client's.
 * Returns the skip reason, or null to proceed.
 */
function emailSkipReason(
  shop: ApptShop,
  client: ApptClient,
  emailTo: string | null,
  now: Date,
): string | null {
  if (!emailEnabled()) return "email_disabled";
  if (!hasActiveAccess(shop, { now })) return "no_active_access";
  if (client.archivedAt !== null) return "client_archived";
  if (!emailTo || !isValidEmail(emailTo)) return "no_email";
  return null;
}

/** A pragmatic address check - one @, non-empty local + domain, a dot in domain. */
export function isValidEmail(email: string): boolean {
  const e = email.trim();
  const at = e.indexOf("@");
  if (at <= 0 || at !== e.lastIndexOf("@")) return false;
  const domain = e.slice(at + 1);
  return domain.length >= 3 && domain.includes(".") && !e.includes(" ");
}

/**
 * Persist a PENDING appointment Nudge, dispatch, then settle SENT/FAILED - the
 * same write-ahead pattern as loyalty. kind "appointment" keeps it out of the
 * marketing daily-cap count. Never throws.
 */
async function sendAppointmentSms(
  shopId: string,
  clientId: string,
  to: string,
  body: string,
  from: string | null,
): Promise<boolean> {
  const db = forShop(shopId);
  let nudgeId: string | undefined;
  try {
    const nudge = await db.nudge.create({
      data: {
        clientId,
        channel: "SMS",
        status: "PENDING",
        kind: "appointment",
        body: redactForAudit(body),
      },
    });
    nudgeId = nudge.id;
    const result = await getMessageProvider().send({
      to,
      body,
      from: from ?? undefined, // shop's own line when it has one
    });
    await db.nudge.update({
      where: { id: nudge.id },
      data: { status: "SENT", sentAt: new Date(), messageSid: result.sid },
    });
    return true;
  } catch (err) {
    logger.error({ err, shopId, clientId }, "appointment SMS send failed");
    if (nudgeId) {
      await db.nudge
        .update({
          where: { id: nudgeId },
          data: { status: "FAILED", failedReason: (err as Error).message },
        })
        .catch(() => {});
    }
    return false;
  }
}

/**
 * Send one transactional appointment email via the Resend seam. No Nudge ledger
 * row (that's an SMS/marketing-compliance construct); a failure is logged and
 * swallowed. Returns whether an email actually went out (sent OR dry-run count
 * as "attempted+ok" for the stamp; a disabled/skipped send returns false so the
 * stamp stays null and a later run can retry once email is configured).
 */
async function sendAppointmentEmail(params: {
  shopId: string;
  shopName: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  kind: string;
  appointmentId?: string;
  idempotencyKey?: string;
}): Promise<boolean> {
  try {
    const result = await sendEmail({
      ...(params.idempotencyKey ? { idempotencyKey: params.idempotencyKey } : {}),
      to: params.to,
      subject: params.subject,
      text: params.text,
      html: params.html,
      // The customer booked at a SHOP, not at a platform. Leading with the
      // shop name is the difference between a sender they recognise and one
      // they report.
      fromName: params.shopName,
      stream: "transactional",
      meta: {
        shopId: params.shopId,
        kind: params.kind,
        ...(params.appointmentId ? { appointmentId: params.appointmentId } : {}),
      },
    });
    return result.status === "sent" || result.status === "dry_run";
  } catch (err) {
    // 🔴 Fixed classification, and NO recipient address: a provider error can
    // echo the payload back, and this log line is the one place an address
    // would otherwise be duplicated outside the Client table.
    logger.error(
      { shopId: params.shopId, kind: params.kind, reason: "email_send_failed" },
      "appointment email send failed",
    );
    return false;
  }
}

/** Load the shop + appointment (with client/staff/service). null if missing. */
async function loadAppointment(shopId: string, appointmentId: string) {
  const shop = await prisma.shop.findUnique({
    where: { id: shopId },
    select: SHOP_SELECT,
  });
  if (!shop) return null;
  // Direct runWithShop (not the forShop accessor) so the nested relation select
  // keeps its narrowed type; the RLS shop context is still set for the read.
  const appt = await runWithShop(shopId, (tx) =>
    tx.appointment.findFirst({
      where: { id: appointmentId, shopId },
      select: {
        id: true,
        status: true,
        startsAt: true,
        manageToken: true,
        confirmationSentAt: true,
        reminderSentAt: true,
        confirmationEmailSentAt: true,
        reminderEmailSentAt: true,
        // A standing appointment this booking belongs to, so the confirmation
        // can say how many of the requested visits actually landed.
        seriesId: true,
        // A back-to-back party this booking belongs to, so ONE email can carry
        // the whole visit instead of three near-identical ones arriving together.
        groupId: true,
        firstName: true,
        email: true, // what the booker typed (preferred email target)
        // The price on the email: what this booking was made at, with its
        // extras, and what has been paid toward it (emailPriceFor).
        priceAtBooking: true,
        addOns: true,
        paidAmount: true,
        paidMethod: true,
        paidAt: true,
        payments: {
          where: { purpose: { in: [...SERVICE_PAYMENT_PURPOSES] } },
          select: { status: true, amount: true, capturedAmount: true, refundedAmount: true },
        },
        offerRedemption: { select: { listPriceCents: true, discountCents: true } },
        service: { select: { name: true, price: true } },
        staff: { select: { name: true } },
        client: {
          select: {
            id: true,
            optedOut: true,
            smsConsentAt: true,
            phone: true,
            email: true,
            archivedAt: true,
          },
        },
      },
    }),
  );
  if (!appt || !appt.client) return null;
  return { shop, appt };
}

/**
 * What one booking costs, for its email. A barber: "I need that email to have
 * the price of their service, since not everyone has the app".
 *
 * 🔴 THE BOOKING'S OWN PRICE, never the menu's: a special, a holiday price, a
 * discount code and the extras are all in priceAtBooking already. What is paid
 * comes from the one payment reader (engines/appointmentPayment.ts), so a
 * client who paid at booking is never told the full price as if it were owed.
 *
 * Null = say nothing: the shop turned it off, or the visit has no price of its
 * own (engines/bookedPrice.ts - extras alone are not the price).
 */
function emailPriceFor(shop: ApptShop, appt: LoadedAppt, label?: string): EmailPrice | null {
  if (!shop.emailShowPrice) return null;
  const price = clientFacingPrice(appt);
  if (price === null) return null;
  const money = appointmentPaymentSnapshot({
    price,
    payments: appt.payments,
    chairPaid: appt.paidAmount === null ? null : Number(appt.paidAmount),
    chairMethod: appt.paidMethod,
    chairCheckedOut: appt.paidAt !== null,
    external: false,
  });
  if (money.totalCents === null) return null;
  return {
    totalCents: money.totalCents,
    label: label ?? null,
    addOns: snapshotOf(appt.addOns).map((a) => a.name),
    paidOnlineCents: money.onlineCents,
    paidInPersonCents: money.inPersonCents,
    remainingCents: money.remainingCents,
  };
}

/**
 * Text a customer that their booking is confirmed. Stamps confirmationSentAt on
 * success (idempotency). Skips silently (logged) if the gate fails. Never throws.
 */
/**
 * NOTE (2026-08-10, Eric): confirmation SMS is OFF for cost - "Booked email
 * Confirmation should be only necessary not also text. Will cost to much."
 * Every native booking was burning a text on a message the on-screen success
 * state and the email already deliver; the ~24h REMINDER text (the one that
 * actually prevents no-shows) is deliberately untouched, as are slot-opened
 * waitlist texts and the barber's own alerts. Halves per-booking SMS spend.
 * Flip this constant to bring the channel back (or promote it to a per-shop
 * setting if shops ever want to pay for it); the send path below is kept
 * intact and tested against the flag rather than deleted.
 */
const CONFIRMATION_SMS_ENABLED = false;

/**
 * Must a PUBLIC booking carry an email address?
 *
 * Yes, while confirmation SMS is off — because then email is the ONLY way a
 * customer is told their booking exists. The web form used to say "Email
 * (optional)", which was true when a text was the fallback and became a lie the
 * moment the text was switched off: a booking with no email sent NOTHING, the
 * server logged `no_email`, and neither the customer nor the barber was told
 * the customer would never hear anything. A real tester hit exactly that.
 *
 * Derived from the flag rather than hard-coded, so bringing the text back
 * relaxes the form in the same edit — the two can never drift.
 *
 * Scope is the PUBLIC booking page only. A barber adding an appointment (or a
 * walk-in) at the chair still needs no email: they are standing in front of the
 * person, and a walk-in has no name, let alone an inbox.
 */
export function publicBookingEmailRequired(): boolean {
  return !CONFIRMATION_SMS_ENABLED;
}

/**
 * Every caller dispatches this with `void` - the customer must not wait on an
 * SMS to get their booking confirmed. That makes it invisible to a test, which
 * can assert on the response while the notification is still running and then
 * leave it to land in the next test. `trackBackgroundWork` is how a test can
 * wait for its OWN dispatches; it returns this promise untouched and allocates
 * nothing unless a test has armed tracking.
 */
export function notifyAppointmentConfirmation(params: {
  shopId: string;
  appointmentId: string;
  now?: Date;
  /**
   * A notice that ONE visit moved, not the original booking. The series
   * ("3 of 6 booked - the others were taken") and party summaries describe
   * the first booking and are wrong later: a finished or cancelled visit is
   * not a time that "was already taken", and one moved member breaks a
   * back-to-back party's single start time. Left out when set.
   */
  moved?: boolean;
}): Promise<void> {
  return trackBackgroundWork(notifyAppointmentConfirmationImpl(params));
}

async function notifyAppointmentConfirmationImpl(params: {
  shopId: string;
  appointmentId: string;
  now?: Date;
  moved?: boolean;
}): Promise<void> {
  const now = params.now ?? new Date();
  try {
    const loaded = await loadAppointment(params.shopId, params.appointmentId);
    if (!loaded) return;
    const { shop, appt } = loaded;

    // --- SMS channel (consent + quiet-hours gated; currently disabled) ---
    if (!CONFIRMATION_SMS_ENABLED && !appt.confirmationSentAt) {
      logger.info(
        { shopId: shop.id, appointmentId: appt.id, reason: "confirmation_sms_disabled_cost" },
        "appointment confirmation SMS skipped",
      );
    }
    if (CONFIRMATION_SMS_ENABLED && !appt.confirmationSentAt) {
      const skip = skipReason(shop, appt.client!, now);
      if (skip) {
        logger.info(
          { shopId: shop.id, appointmentId: appt.id, reason: skip },
          "appointment confirmation SMS skipped",
        );
      } else {
        const body = buildAppointmentConfirmationBody({
          address: shop,
          firstName: appt.firstName,
          shopName: shop.name,
          serviceName: appt.service.name,
          startsAt: appt.startsAt,
          timezone: shop.timezone,
          staffName: appt.staff.name,
          manageToken: appt.manageToken,
        });
        const sent = await sendAppointmentSms(
          shop.id,
          appt.client!.id,
          appt.client!.phone!,
          body,
          shop.twilioNumber,
        );
        if (sent) {
          await forShop(shop.id).appointment.update({
            where: { id: appt.id },
            data: { confirmationSentAt: now },
          });
        }
      }
    }

    // --- EMAIL channel (independent gate + stamp; works while SMS is dark) ---
    if (!appt.confirmationEmailSentAt) {
      const emailTo = appt.email ?? appt.client!.email;
      const skip = emailSkipReason(shop, appt.client!, emailTo, now);
      if (skip) {
        logger.info(
          { shopId: shop.id, appointmentId: appt.id, reason: skip },
          "appointment confirmation email skipped",
        );
      } else {
        // 🔴 COUNTED FROM THE ROWS, NEVER FROM WHAT WAS REQUESTED OR HELD.
        // A customer who asked for twelve and got one must read "1 of 12".
        const series = appt.seriesId && !params.moved
          ? await runWithShop(shop.id, async (tx) => {
              const row = await tx.recurringSeries.findFirst({
                where: { id: appt.seriesId as string, shopId: shop.id },
                select: { count: true },
              });
              if (!row?.count) return null;
              const booked = await tx.appointment.findMany({
                where: { seriesId: appt.seriesId as string, shopId: shop.id, status: "BOOKED" },
                select: { startsAt: true },
                orderBy: { startsAt: "asc" },
              });
              return {
                requested: row.count,
                confirmed: booked.length,
                dates: booked.map((b) => formatApptTime(b.startsAt, shop.timezone)),
              };
            })
          : null;
        // 🔴 THE PARTY, COUNTED FROM THE ROWS THAT ACTUALLY LANDED - never
        // from what was asked for. A group whose third member was refused must
        // read as two appointments, because two is what the customer has.
        //
        // Only members still BOOKED are listed: a cancelled attendee is not
        // part of the visit any more, and printing them would have the barber
        // expecting somebody who is not coming.
        const group = appt.groupId && !params.moved
          ? await runWithShop(shop.id, async (tx) => {
              const members = await tx.appointment.findMany({
                where: { groupId: appt.groupId as string, shopId: shop.id, status: "BOOKED" },
                select: {
                  firstName: true,
                  startsAt: true,
                  priceAtBooking: true,
                  addOns: true,
                  offerRedemption: { select: { listPriceCents: true, discountCents: true } },
                  service: { select: { name: true, price: true } },
                },
                orderBy: { startsAt: "asc" },
              });
              if (members.length < 2) return null;
              const prices = members.map(clientFacingPrice);
              return {
                count: members.length,
                // The whole party's price, or none at all: a sum that skipped
                // a member priced in the shop would read as the full bill.
                totalCents: prices.reduce<number | null>(
                  (sum, p) => (sum === null || p === null ? null : sum + Math.round(p * 100)),
                  0,
                ),
                lines: members.map(
                  (m) =>
                    `${m.firstName} - ${m.service?.name ?? "Appointment"} - ${formatApptTime(
                      m.startsAt,
                      shop.timezone,
                    )}`,
                ),
              };
            })
          : null;
        const price = group
          ? shop.emailShowPrice && group.totalCents !== null
            ? { totalCents: group.totalCents, label: `Price for all ${group.count}` }
            : null
          : // One date's price: the other visits of a repeat can cost
            // something else (a holiday, a weekday price).
            emailPriceFor(shop, appt, series && series.confirmed > 1 ? "Price for this visit" : undefined);
        const email = buildAppointmentConfirmationEmail({
          address: shop,
          group,
          series,
          price,
          wording: { subject: shop.confirmEmailSubject, message: shop.confirmEmailMessage },
          firstName: appt.firstName,
          shopName: shop.name,
          serviceName: appt.service.name,
          startsAt: appt.startsAt,
          timezone: shop.timezone,
          staffName: appt.staff.name,
          manageToken: appt.manageToken,
          // The template cannot know whether the pass type is configured, and
          // an Add-to-Wallet button whose link 404s is worse than none.
          walletPassAvailable: appointmentWalletEnabled(),
          clientNote: shop.clientNote,
          // A move says so in the subject: "Booking confirmed" for a booking
          // the client already had read as a repeat, and the new time was lost.
          moved: params.moved === true,
        });
        const sent = await sendAppointmentEmail({
          shopId: shop.id,
          shopName: shop.name,
          to: emailTo!,
          subject: email.subject,
          text: email.text,
          html: email.html,
          kind: "confirmation",
          appointmentId: appt.id,
          // The stamp below stops a second send once this one is recorded; the
          // provider key covers the gap before it is (two dispatches in flight,
          // a crash between send and stamp - e.g. a chat Confirm retried after
          // a lost answer). Keyed on the TIME too, so a moved booking's new
          // confirmation is a new email, not a replay.
          idempotencyKey: `appt-confirmation:${appt.id}:${appt.startsAt.toISOString()}`,
        });
        if (sent) {
          await forShop(shop.id).appointment.update({
            where: { id: appt.id },
            data: { confirmationEmailSentAt: now },
          });
        }
      }
    }
  } catch (err) {
    logger.error(
      { err, shopId: params.shopId, appointmentId: params.appointmentId },
      "notifyAppointmentConfirmation failed",
    );
  }
}

type LoadedAppt = NonNullable<Awaited<ReturnType<typeof loadAppointment>>>["appt"];

/**
 * The APP half of "the shop booked you": one push to every device the client
 * has - their phone on this shop, and My ChairBack when the record is linked
 * to an account (sendPushToClient reaches both, once per device). Same gate as
 * the email twin: the shop has access and the client is not archived. Never
 * throws; a failure is logged and the booking is untouched.
 *
 * `moreVisits` > 0 = the first visit of a repeat the shop just set up, so the
 * one notification says it is not the only one (the email lists every date).
 */
async function pushClientBooked(
  shop: ApptShop,
  appt: LoadedAppt,
  now: Date,
  moreVisits = 0,
): Promise<void> {
  if (!appt.client || appt.client.archivedAt !== null) return;
  if (!hasActiveAccess(shop, { now })) return;
  const more = moreVisits > 0 ? ` - and ${moreVisits} more visit${moreVisits === 1 ? "" : "s"}` : "";
  try {
    await sendPushToClient({
      shopId: shop.id,
      clientId: appt.client.id,
      kind: "appointment",
      payload: {
        title: shop.name,
        body: `You're booked: ${appt.service.name}, ${formatApptTime(appt.startsAt, shop.timezone)}${more}.`,
        url: `${apiEnv().APP_BASE_URL}/book/manage/${appt.manageToken}`,
        tag: `booked-${appt.id}`,
      },
    });
  } catch (err) {
    logger.warn({ err, shopId: shop.id, appointmentId: appt.id }, "booked-by-shop push failed");
  }
}

/**
 * TELL A CLIENT THE SHOP BOOKED THEM - every booking a barber or manager makes
 * for a client from the dashboard (New appointment, Book again, booking off
 * the waitlist, a repeat), unless he unticked "Send them a confirmation".
 *
 * Eric, 2026-10-20: "when a barber manually books appointments customers get
 * notified either through email or through the app notifications." Until then
 * only a booking made from "Didn't finish booking" told the client
 * (confirmBookedFromList below); one made by phone or at the chair said
 * nothing, so a client booked by phone had no record of it unless the barber
 * texted them himself.
 *
 * What goes out is exactly what a client who books themselves gets - the
 * SAME confirmation email (notifyAppointmentConfirmation: its gates, its
 * once-only stamp, never a text) - plus a push to the app, because here the
 * client is not the one looking at a "you're booked" screen.
 *
 * 🔴 ONLY A FUTURE, CONFIRMED BOOKING. Read from the saved row, never from the
 * request: a visit entered after the fact (the time has passed) or one that is
 * no longer BOOKED is never announced as "you're booked".
 *
 * Fire-and-forget like the public page's confirmation: the barber's booking
 * never waits on, or fails because of, a mailer or a push service. Tracked so
 * a test can wait for it. Never throws.
 */
export function notifyClientBookedByShop(params: {
  shopId: string;
  appointmentId: string;
  now?: Date;
  /** The first visit of a repeat or a run: how many more were booked with it. */
  moreVisits?: number;
  /** A run's one email is already promised in the outbox: only the push is left. */
  pushOnly?: boolean;
}): Promise<void> {
  return trackBackgroundWork(notifyClientBookedByShopImpl(params));
}

async function notifyClientBookedByShopImpl(params: {
  shopId: string;
  appointmentId: string;
  now?: Date;
  moreVisits?: number;
  pushOnly?: boolean;
}): Promise<void> {
  const now = params.now ?? new Date();
  try {
    const loaded = await loadAppointment(params.shopId, params.appointmentId);
    if (!loaded) return;
    const { shop, appt } = loaded;
    if (appt.status !== "BOOKED" || appt.startsAt.getTime() <= now.getTime()) {
      logger.info(
        { shopId: shop.id, appointmentId: appt.id, reason: appt.status !== "BOOKED" ? "not_booked" : "in_the_past" },
        "booked-by-shop confirmation skipped",
      );
      return;
    }
    await pushClientBooked(shop, appt, now, params.moreVisits ?? 0);
    if (params.pushOnly) return;
    await notifyAppointmentConfirmation({ shopId: shop.id, appointmentId: appt.id, now });
  } catch (err) {
    logger.error(
      { err, shopId: params.shopId, appointmentId: params.appointmentId },
      "notifyClientBookedByShop failed",
    );
  }
}

/**
 * TELL A CLIENT THE SHOP MOVED THEM - an app push the moment a barber or
 * manager moves a booking to a new time or a different person, from the
 * Reschedule button, the appointment editor, or the barber's booking chat
 * (which goes through the Reschedule route's own handler, so it is one push).
 *
 * Owner report, 2026-10-26: a barber moved an appointment and the client's app
 * never showed it. The only notice was the confirmation EMAIL (texts are off),
 * and the editor sends that only when an email went out for the old time - so
 * a booking made at the chair moved in silence. A push costs nothing and goes
 * to a phone that already chose to hear from this shop, so it does not wait on
 * any earlier email: the email rule stays exactly as it was.
 *
 * Same gates as "you're booked" (pushClientBooked): the shop has access and the
 * client is not archived; a device row (or a linked account with its push
 * switch on) IS the consent - sendPushToClient reaches only those. Read from
 * the SAVED row, never the request: only a BOOKED visit still to come is
 * announced. Tagged like "you're booked", so the phone replaces that stale
 * notice (with the OLD time) instead of stacking beside it.
 *
 * Fire-and-forget like the email: the move never waits on, or fails because
 * of, a push service. Tracked so a test can wait for it. Never throws.
 */
export function notifyClientMovedByShop(params: {
  shopId: string;
  appointmentId: string;
  now?: Date;
  /** The move put them with a different person - named in the notice. */
  staffChanged?: boolean;
}): Promise<void> {
  return trackBackgroundWork(notifyClientMovedByShopImpl(params));
}

async function notifyClientMovedByShopImpl(params: {
  shopId: string;
  appointmentId: string;
  now?: Date;
  staffChanged?: boolean;
}): Promise<void> {
  const now = params.now ?? new Date();
  try {
    const loaded = await loadAppointment(params.shopId, params.appointmentId);
    if (!loaded) return;
    const { shop, appt } = loaded;
    if (appt.status !== "BOOKED" || appt.startsAt.getTime() <= now.getTime()) {
      logger.info(
        { shopId: shop.id, appointmentId: appt.id, reason: appt.status !== "BOOKED" ? "not_booked" : "in_the_past" },
        "moved-by-shop push skipped",
      );
      return;
    }
    if (!appt.client || appt.client.archivedAt !== null) return;
    if (!hasActiveAccess(shop, { now })) return;
    const withWhom = params.staffChanged ? ` with ${appt.staff.name}` : "";
    await sendPushToClient({
      shopId: shop.id,
      clientId: appt.client.id,
      kind: "appointment",
      payload: {
        title: "Appointment moved",
        body: `${shop.name}: now ${formatApptDayAt(appt.startsAt, shop.timezone)}${withWhom}`,
        url: `${apiEnv().APP_BASE_URL}/book/manage/${appt.manageToken}`,
        tag: `booked-${appt.id}`,
        data: { kind: "appointment_moved", appointmentId: appt.id },
      },
    });
  } catch (err) {
    logger.warn(
      { err, shopId: params.shopId, appointmentId: params.appointmentId },
      "moved-by-shop push failed",
    );
  }
}

/**
 * TELL A CLIENT THE SHOP BOOKED THEM - from "Didn't finish booking".
 *
 * Those clients tried to book online and left the card step; many believe they
 * are booked already, and with texting off the barber had no way to reach them
 * all ("I can't text everyone"). So booking one from that list sends them the
 * same confirmation email a client who books themselves gets, plus a push if
 * they use the app - the same two messages as notifyClientBookedByShop above,
 * except that this one WAITS for the email so the row can say whether it went.
 *
 * Answers what the barber may be told: "email" only when an email REALLY went
 * out. The send is awaited (it is bounded by the mailer's timeout) and the
 * answer is read from the durable stamp it writes - never predicted - so a
 * provider refusal, DRY_RUN or a missing address all read "none", and the
 * row tells the barber to text them. A confirmation already sent is never
 * sent twice (the stamp).
 */
export async function confirmBookedFromList(params: {
  shopId: string;
  appointmentId: string;
  now?: Date;
}): Promise<"email" | "none"> {
  const now = params.now ?? new Date();
  let willEmail = false;
  try {
    const loaded = await loadAppointment(params.shopId, params.appointmentId);
    if (!loaded || loaded.appt.status !== "BOOKED") return "none";
    const { shop, appt } = loaded;
    // A time that has already passed is not "you're booked".
    if (appt.startsAt.getTime() <= now.getTime()) return "none";
    const emailTo = appt.email ?? appt.client?.email ?? null;
    willEmail =
      appt.confirmationEmailSentAt === null &&
      appt.client !== null &&
      emailSkipReason(shop, appt.client, emailTo, now) === null &&
      emailDispatchMode() === "live";
    void trackBackgroundWork(pushClientBooked(shop, appt, now));
  } catch (err) {
    logger.error(
      { err, shopId: params.shopId, appointmentId: params.appointmentId },
      "confirmBookedFromList: could not read the booking",
    );
    return "none";
  }
  if (!willEmail) {
    // Still run it: a client with no email gets nothing, but the call is the
    // one place the decision is logged.
    void notifyAppointmentConfirmation({ shopId: params.shopId, appointmentId: params.appointmentId, now });
    return "none";
  }
  // 🔴 SUCCESS IS READ FROM THE DURABLE STAMP, as the group confirmation does
  // (appointmentGroupSettle.ts): a provider that refused the send leaves it
  // null, and the barber must then be told to text them.
  await notifyAppointmentConfirmation({ shopId: params.shopId, appointmentId: params.appointmentId, now });
  const stamped = await runWithShop(params.shopId, (tx) =>
    tx.appointment.findFirst({
      where: { id: params.appointmentId, shopId: params.shopId },
      select: { confirmationEmailSentAt: true },
    }),
  ).catch(() => null);
  return stamped?.confirmationEmailSentAt ? "email" : "none";
}

/**
 * Remind a customer before their appointment, over BOTH channels (independent
 * gates + stamps). SMS stamps reminderSentAt; email stamps reminderEmailSentAt.
 * A quiet-hours SMS skip leaves reminderSentAt null so the next tick retries;
 * email ignores quiet hours. Returns whether EITHER channel sent (the job logs
 * counts and re-queues on false). Never throws.
 */
export async function notifyAppointmentReminder(params: {
  shopId: string;
  appointmentId: string;
  now?: Date;
  /** The first of a back-to-back run: how many more follow it. */
  moreRightAfter?: number;
}): Promise<boolean> {
  const now = params.now ?? new Date();
  try {
    const loaded = await loadAppointment(params.shopId, params.appointmentId);
    if (!loaded) return false;
    const { shop, appt } = loaded;
    if (appt.status !== "BOOKED") return false; // canceled/done since queued

    let anySent = false;

    // --- SMS channel ---
    if (!appt.reminderSentAt) {
      const skip = skipReason(shop, appt.client!, now);
      if (skip) {
        logger.info(
          { shopId: shop.id, appointmentId: appt.id, reason: skip },
          "appointment reminder SMS skipped",
        );
      } else {
        const body = buildAppointmentReminderBody({
          address: shop,
          firstName: appt.firstName,
          shopName: shop.name,
          serviceName: appt.service.name,
          startsAt: appt.startsAt,
          timezone: shop.timezone,
          manageToken: appt.manageToken,
          moreRightAfter: params.moreRightAfter,
        });
        const sent = await sendAppointmentSms(
          shop.id,
          appt.client!.id,
          appt.client!.phone!,
          body,
          shop.twilioNumber,
        );
        if (sent) {
          await forShop(shop.id).appointment.update({
            where: { id: appt.id },
            data: { reminderSentAt: now },
          });
          anySent = true;
        }
      }
    }

    // --- EMAIL channel (independent gate + stamp) ---
    if (!appt.reminderEmailSentAt) {
      const emailTo = appt.email ?? appt.client!.email;
      const skip = emailSkipReason(shop, appt.client!, emailTo, now);
      if (skip) {
        logger.info(
          { shopId: shop.id, appointmentId: appt.id, reason: skip },
          "appointment reminder email skipped",
        );
      } else {
        const email = buildAppointmentReminderEmail({
          address: shop,
          firstName: appt.firstName,
          shopName: shop.name,
          serviceName: appt.service.name,
          startsAt: appt.startsAt,
          timezone: shop.timezone,
          staffName: appt.staff.name,
          manageToken: appt.manageToken,
          clientNote: shop.clientNote,
          moreRightAfter: params.moreRightAfter,
          // The first of a back-to-back run is one of several: its price alone
          // would read as the bill for all of them.
          price: (params.moreRightAfter ?? 0) > 0 ? null : emailPriceFor(shop, appt),
          wording: { subject: shop.reminderEmailSubject, message: shop.reminderEmailMessage },
        });
        const sent = await sendAppointmentEmail({
          shopId: shop.id,
          shopName: shop.name,
          to: emailTo!,
          subject: email.subject,
          text: email.text,
          html: email.html,
          kind: "reminder",
          appointmentId: appt.id,
        });
        if (sent) {
          await forShop(shop.id).appointment.update({
            where: { id: appt.id },
            data: { reminderEmailSentAt: now },
          });
          anySent = true;
        }
      }
    }

    return anySent;
  } catch (err) {
    logger.error(
      { err, shopId: params.shopId, appointmentId: params.appointmentId },
      "notifyAppointmentReminder failed",
    );
    return false;
  }
}

/**
 * The ~24h reminder for a SYNCED booking (Acuity / Square).
 *
 * Shops that kept their old calendar have Visit rows and no Appointment row, so
 * runAppointmentReminders - which reads Appointment - never saw them and those
 * shops got NO appointment reminders at all. That is the single most expected
 * feature in the category, and "keep your calendar, get everything else" is the
 * pitch, so the gap was commercial as much as technical.
 *
 * Deliberately routed through the SAME gates as the native reminder rather than
 * a parallel implementation: skipReason (access, archived, opt-out, consent,
 * phone, quiet hours) for SMS, emailSkipReason for email, sendAppointmentSms for
 * the Nudge ledger + DRY_RUN + provider. A synced client is a client; nothing
 * about consent or quiet hours changes because the booking arrived over an API.
 *
 * Idempotent per channel via Visit.reminderSentAt / reminderEmailSentAt. Callers
 * must exclude Visits that have a linked Appointment - see runSyncedVisitReminders.
 * Never throws.
 */
export async function notifySyncedVisitReminder(params: {
  shopId: string;
  visitId: string;
  now?: Date;
}): Promise<boolean> {
  const now = params.now ?? new Date();
  try {
    const [shop, visit] = await Promise.all([
      // Shop is read with PLAIN prisma, not forShop: Shop is default-deny under
      // RLS inside a shop transaction and would come back null.
      prisma.shop.findUnique({ where: { id: params.shopId }, select: SHOP_SELECT }),
      runWithShop(params.shopId, (tx) =>
        tx.visit.findFirst({
          where: { id: params.visitId },
          select: {
            id: true,
            status: true,
            scheduledAt: true,
            serviceName: true,
            // The provider's own manage page + whether the client may use it.
            // 🔴 Selected HERE and used ONLY to build the email button - never
            // logged, never returned to a caller. The URL's id[] is a
            // per-appointment token; holding it authorises changing the booking.
            customerManageUrl: true,
            customerCanReschedule: true,
            reminderSentAt: true,
            reminderEmailSentAt: true,
            client: {
              select: {
                id: true,
                firstName: true,
                optedOut: true,
                smsConsentAt: true,
                phone: true,
                email: true,
                archivedAt: true,
              },
            },
          },
        }),
      ),
    ]);
    if (!shop || !visit || !visit.client) return false;
    // Canceled / rescheduled / already-completed since the sweep queued it.
    if (visit.status !== "SCHEDULED") return false;

    let anySent = false;

    // --- SMS channel ---
    if (!visit.reminderSentAt) {
      const skip = skipReason(shop, visit.client, now);
      if (skip) {
        logger.info(
          { shopId: shop.id, visitId: visit.id, reason: skip },
          "synced visit reminder SMS skipped",
        );
      } else {
        const body = buildSyncedVisitReminderBody({
          firstName: visit.client.firstName,
          shopName: shop.name,
          serviceName: visit.serviceName,
          startsAt: visit.scheduledAt,
          timezone: shop.timezone,
        });
        const sent = await sendAppointmentSms(
          shop.id,
          visit.client.id,
          visit.client.phone!,
          body,
          shop.twilioNumber,
        );
        if (sent) {
          await forShop(shop.id).visit.update({
            where: { id: visit.id },
            data: { reminderSentAt: now },
          });
          anySent = true;
        }
      }
    }

    // --- EMAIL channel (independent gate + stamp) ---
    if (!visit.reminderEmailSentAt) {
      // No typed-email fallback here: a synced visit carries no booking form,
      // so the client record is the only address there is.
      const emailTo = visit.client.email;
      const skip = emailSkipReason(shop, visit.client, emailTo, now);
      if (skip) {
        logger.info(
          { shopId: shop.id, visitId: visit.id, reason: skip },
          "synced visit reminder email skipped",
        );
      } else {
        const email = buildSyncedVisitReminderEmail({
          firstName: visit.client.firstName,
          shopName: shop.name,
          serviceName: visit.serviceName,
          startsAt: visit.scheduledAt,
          timezone: shop.timezone,
          // 🔴 BOTH HALVES, OR NOTHING. Acuity returns a confirmationPage for
          // every appointment - including ones the shop has forbidden clients
          // to change - so the URL alone is not permission. Offering a button
          // onto a page with no reschedule option is the same failure as
          // pointing at the booking page: the customer taps, gets nowhere, and
          // now believes the shop is unreachable. Without both, the shell's
          // "contact the shop" line stands.
          manageUrl:
            visit.customerCanReschedule && visit.customerManageUrl
              ? visit.customerManageUrl
              : null,
          // The shop's own reminder words cover these clients too: for a shop
          // whose calendar lives in Acuity or Square, this is the only one of
          // the two emails we send. No price - what they charged or already
          // took for it is their record, not ours.
          wording: { subject: shop.reminderEmailSubject, message: shop.reminderEmailMessage },
        });
        const sent = await sendAppointmentEmail({
          shopId: shop.id,
          shopName: shop.name,
          to: emailTo!,
          subject: email.subject,
          text: email.text,
          html: email.html,
          kind: "synced_reminder",
        });
        if (sent) {
          await forShop(shop.id).visit.update({
            where: { id: visit.id },
            data: { reminderEmailSentAt: now },
          });
          anySent = true;
        }
      }
    }

    return anySent;
  } catch (err) {
    logger.error(
      { err, shopId: params.shopId, visitId: params.visitId },
      "notifySyncedVisitReminder failed",
    );
    return false;
  }
}

/** Customer-initiated booking events the barber gets alerted about. */
export type BarberBookingEventKind =
  | "booked" // instant booking landed on the calendar
  | "requested" // approval-mode request holding a slot (barber must act)
  | "rescheduled" // customer moved an existing booking via the manage page
  | "canceled"; // customer canceled via the manage page

const BARBER_EVENT_TITLE: Record<BarberBookingEventKind, string> = {
  booked: "New booking",
  requested: "New booking request",
  rescheduled: "Booking moved",
  canceled: "Booking canceled",
};

/**
 * Alert the BARBER that a customer just booked / requested / moved / canceled
 * an appointment - the business-side mirror of the customer confirmation
 * above. Two legs, the same transports as the lead-form alert in
 * routes/shops.ts:
 *
 *  - Native push to every device of the appointment's staff-linked user (in a
 *    multi-barber shop, the barber the appointment is actually FOR), falling
 *    back to the shop owner. sendPushToUser honors DRY_RUN internally.
 *  - SMS to shop.notifyPhone when the barber set one (the same alert number
 *    the lead and waitlist forms text; null = push/inbox only). The provider
 *    factory returns the noop sender under DRY_RUN.
 *
 * No consent/quiet-hours gate: this is an operational alert to the business
 * itself, not a client message (same stance as the lead-form alert, and why
 * there is no Nudge ledger row - that ledger is client-keyed). Fires AFTER the
 * booking transaction committed; fire-and-forget; never throws.
 */
/** Also dispatched with `void`; tracked for the same reason as above. */
export function notifyBarberBookingEvent(params: {
  shopId: string;
  appointmentId: string;
  kind: BarberBookingEventKind;
}): Promise<void> {
  return trackBackgroundWork(notifyBarberBookingEventImpl(params));
}

async function notifyBarberBookingEventImpl(params: {
  shopId: string;
  appointmentId: string;
  kind: BarberBookingEventKind;
}): Promise<void> {
  try {
    const shop = await prisma.shop.findUnique({
      where: { id: params.shopId },
      select: {
        id: true,
        name: true,
        timezone: true,
        ownerId: true,
        notifyPhone: true,
      },
    });
    if (!shop) return;
    const found = await runWithShop(params.shopId, async (tx) => {
      const row = await tx.appointment.findFirst({
        // No status filter: a "canceled" event reads the row it just canceled.
        where: { id: params.appointmentId, shopId: params.shopId },
        select: {
          id: true,
          startsAt: true,
          firstName: true,
          lastName: true,
          staffId: true,
          bookedVia: true,
          service: { select: { name: true } },
          staff: { select: { name: true, userId: true } },
        },
      });
      if (!row) return null;
      // Booked into one of his specials - and is that outside his hours? The
      // same answer the calendar chip gives (engines/specialBooking.ts).
      const kinds = await specialKinds(tx, params.shopId, shop.timezone, [row]);
      return { appt: row, special: specialKindOf(kinds, row.id) };
    });
    if (!found) return;
    const { appt, special } = found;

    // Booked into one of his specials: say so by the name, the same label the
    // calendar shows ("After hours", or "Special" for one inside his hours),
    // so he knows before he opens it.
    const who =
      ([appt.firstName, appt.lastName].filter(Boolean).join(" ") || "A customer") +
      specialNameSuffix(special);
    const when = formatApptTime(appt.startsAt, shop.timezone);
    const what = `${appt.service.name} with ${appt.staff.name}`;
    const body =
      params.kind === "booked"
        ? `${who} just booked ${what} - ${when}`
        : params.kind === "requested"
          ? `${who} requested ${what} - ${when}`
          : params.kind === "rescheduled"
            ? `${who} moved their ${what} to ${when}`
            : `${who} canceled their ${what} - ${when}`;

    // Who hears (alertRecipients, services/chairAlerts.ts): the barber whose
    // chair it is, and the owner too when he asked to hear about other chairs.
    // A REQUEST is different: only the owner's side can approve it, so the
    // owner always gets it and the barber gets a copy.
    //
    // Each person's own switches decide their own copy: a cancel and a new
    // booking are separately switchable, so a barber who only wants to hear
    // about cancellations gets exactly that whatever the owner chose.
    await sendToChair({
      shopId: shop.id,
      ownerId: shop.ownerId,
      chairUserId: appt.staff.userId,
      audience: params.kind === "requested" ? "decider" : "chairAndOwner",
      kind: params.kind === "canceled" ? "cancel" : "newBooking",
      message: {
        title: BARBER_EVENT_TITLE[params.kind],
        body,
        // Straight to THIS booking rather than the calendar it is on. No
        // address here on purpose: this fires when the booking is made, which
        // can be days before anyone drives anywhere - the fact is useful at
        // next-up time, and that is where it is sent.
        url: appointmentDeepLink(appt.id, { startsAt: appt.startsAt, timezone: shop.timezone }),
        // Per-appointment tag: successive events on the SAME booking replace
        // each other (booked -> moved -> canceled), different bookings stack.
        tag: `booking-event-${appt.id}`,
      },
    });
  } catch (err) {
    logger.error(
      { err, shopId: params.shopId, appointmentId: params.appointmentId },
      "notifyBarberBookingEvent failed",
    );
  }
}
