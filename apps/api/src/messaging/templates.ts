import {
  apiEnv,
  formatShopAddress,
  mapsUrlFor,
  MOBILE_APP,
  serviceNounForShop,
  shopAddressLines,
  type ShopAddressInput,
} from "@chairback/config";
import { clientNoteHeading, normalizeClientNote } from "@chairback/config/clientNote";
import {
  DEFAULT_CLIENT_EMAILS,
  fillEmailTokens,
  normalizeEmailMessage,
  normalizeEmailSubject,
  type EmailTokenValues,
} from "@chairback/config/clientEmails";
import { formatMovePriceCents } from "@chairback/config/shopPolicy";

const env = apiEnv();

/** The note's plain-text twin for an email's text part: "" when there is none. */
function clientNoteText(shopName: string, raw: string | null | undefined): string {
  const note = normalizeClientNote(raw);
  return note ? `${clientNoteHeading(shopName)}:\n${note}\n\n` : "";
}

/**
 * What a booking costs, as its emails say it. Built by the caller from the
 * booking's own rows (services/appointmentNotify.ts), never from today's menu:
 * it is the price the client booked at.
 */
export interface EmailPrice {
  totalCents: number;
  /** "Price" when absent; a party says "Price for all 3". */
  label?: string | null;
  /** The booking's extras, already inside the total. */
  addOns?: string[];
  /** Collected online already. */
  paidOnlineCents?: number;
  /** Collected in person already: a checkout can happen before the visit. */
  paidInPersonCents?: number;
  /** Still owed at the visit; only said when something has been paid. */
  remainingCents?: number | null;
}

/** The lines under the price: what is in it, and what is already paid. */
function emailPriceNotes(price: EmailPrice): string[] {
  const notes: string[] = [];
  if (price.addOns && price.addOns.length > 0) notes.push(`Includes ${price.addOns.join(", ")}`);
  const inPerson = price.paidInPersonCents ?? 0;
  const paid = (price.paidOnlineCents ?? 0) + inPerson;
  if (paid > 0) {
    // "Online" only when every cent of it was.
    const how = inPerson > 0 ? "paid" : "paid online";
    const left = price.remainingCents ?? 0;
    // 🔴 PAID IN FULL IS MEASURED, never read off "nothing left": a checked-out
    // booking owes 0 even when its deposit is all we hold (part of it was
    // refunded, or the shop let the rest go).
    notes.push(
      paid >= price.totalCents
        ? how.charAt(0).toUpperCase() + how.slice(1)
        : `${formatMovePriceCents(paid)} ${how}` + (left > 0 ? `, ${formatMovePriceCents(left)} left to pay` : ""),
    );
  }
  return notes;
}

/** The price's plain-text twin: "" when there is none to show. */
function emailPriceText(price: EmailPrice | null | undefined): string {
  if (!price) return "";
  const notes = emailPriceNotes(price);
  return (
    `${price.label ?? "Price"}: ${formatMovePriceCents(price.totalCents)}` +
    (notes.length > 0 ? ` (${notes.join("; ")})` : "") +
    "\n\n"
  );
}

/** The shop's own subject and opening message (config/clientEmails.ts). Null = ours. */
export interface EmailWording {
  subject?: string | null;
  message?: string | null;
}

/** What a shop's wording can name, for one booking. */
function emailTokenValues(p: {
  firstName: string | null;
  serviceName: string;
  shopName: string;
  staffName?: string | null;
  startsAt: Date;
  timezone: string;
}): EmailTokenValues {
  const { day, time } = apptDayAndTime(p.startsAt, p.timezone);
  return {
    firstName: p.firstName?.trim() || "there",
    service: p.serviceName,
    staff: p.staffName?.trim() || p.shopName,
    day,
    time,
    shop: p.shopName,
  };
}

/**
 * A reminder's subject and opening message, for a booking made here and for one
 * synced from the shop's own calendar alike. `message` null = our wording.
 */
function reminderWording(
  p: Parameters<typeof emailTokenValues>[0] & { wording?: EmailWording | null },
): { subject: string; message: string | null; tokens: EmailTokenValues } {
  const tokens = emailTokenValues(p);
  const custom = normalizeEmailMessage(p.wording?.message);
  return {
    subject:
      normalizeEmailSubject(
        fillEmailTokens(normalizeEmailSubject(p.wording?.subject) ?? DEFAULT_CLIENT_EMAILS.reminder.subject, tokens),
      ) ?? "Appointment reminder",
    message: custom === null ? null : fillEmailTokens(custom, tokens),
    tokens,
  };
}

/** Placeholders a barber can use in a custom SMS template. */
export const SMS_PLACEHOLDERS = ["{firstName}", "{shop}", "{bookingUrl}", "{rewardsUrl}"] as const;

/**
 * The built-in default template (used when a shop hasn't set a custom one),
 * keyed by the vertical's service noun so a nail/spa client isn't texted about a
 * "cut". `industry` is optional → falls back to the neutral "visit"; a shop's
 * custom `serviceNoun` ("twist") wins over the industry word when set.
 */
export function defaultSmsTemplate(
  industry?: string | null,
  hasBookingLink = true,
  serviceNoun?: string | null,
): string {
  const noun = serviceNounForShop({ industry, serviceNoun });
  // No external booking link: a single CTA to the rewards page (where the client
  // can rebook/contact), instead of printing the same URL twice for "book" and
  // "rewards".
  if (!hasBookingLink) {
    return (
      `Hey {firstName}, it's been a while since your last ${noun} at {shop}! ` +
      "Tap to come back: {rewardsUrl} Reply STOP to opt out."
    );
  }
  return (
    `Hey {firstName}, it's been a while since your last ${noun} at {shop}! ` +
    "Book your next one: {bookingUrl} • Your rewards: {rewardsUrl} Reply STOP to opt out."
  );
}

/** Back-compat export: the barber-default text (kept for any callers/tests). */
export const DEFAULT_SMS_TEMPLATE = defaultSmsTemplate("barber");

/**
 * Nudge SMS copy. Substitutes placeholders into the shop's custom template, or
 * the vertical-aware built-in default. "Reply STOP to opt out." is appended if
 * the template omits it (compliance safety net).
 */
export function buildNudgeBody(params: {
  firstName: string | null;
  shopName: string;
  bookingUrl: string | null;
  magicToken: string;
  template?: string | null;
  industry?: string | null;
  serviceNoun?: string | null;
}): string {
  const rewardsUrl = `${env.APP_BASE_URL}/r/${params.magicToken}`;
  const hasLink = Boolean(params.bookingUrl?.trim());
  // The default template drops the duplicate "book" line when there's no link;
  // a CUSTOM template is honored verbatim (its {bookingUrl} falls back below).
  const tpl =
    params.template?.trim() || defaultSmsTemplate(params.industry, hasLink, params.serviceNoun);

  // No external booking link => point "Book" at the client's rewards page.
  const bookingUrl = params.bookingUrl?.trim() || rewardsUrl;
  const body = tpl
    .replaceAll("{firstName}", params.firstName ?? "there")
    .replaceAll("{shop}", params.shopName)
    .replaceAll("{bookingUrl}", bookingUrl)
    .replaceAll("{rewardsUrl}", rewardsUrl);

  return withStopNotice(body);
}

/** Render a template for a settings preview (sample data, no real client). */
export function previewNudgeBody(
  template: string | null,
  shopName: string,
  bookingUrl: string | null,
  industry?: string | null,
  serviceNoun?: string | null,
): string {
  return buildNudgeBody({
    firstName: "Marcus",
    shopName,
    // Sample link for the preview when the shop has none (the real send falls
    // back to the rewards page, but the preview shows a representative URL).
    bookingUrl: bookingUrl?.trim() || "https://book.example.com",
    magicToken: "PREVIEW",
    template,
    industry,
    serviceNoun,
  });
}

/**
 * The built-in win-back default (used when a shop hasn't set winbackTemplate).
 * Warmer + longer-absence framing than the regular rebooking nudge, since the
 * recipient is DEEPLY lapsed (well past their cadence) rather than just overdue.
 * Same placeholders + STOP-notice safety net as the nudge default.
 */
export function defaultWinbackTemplate(
  industry?: string | null,
  hasBookingLink = true,
  serviceNoun?: string | null,
): string {
  const noun = serviceNounForShop({ industry, serviceNoun });
  const opener =
    `Hey {firstName}, we've missed you at {shop}! ` +
    `It's been a while since your last ${noun} - we'd love to see you back. `;
  // No booking link: a single rewards-page CTA instead of the same URL twice.
  if (!hasBookingLink) {
    return opener + "Tap to come back: {rewardsUrl} Reply STOP to opt out.";
  }
  return opener + "Book any time: {bookingUrl} • Your rewards: {rewardsUrl} Reply STOP to opt out.";
}

/**
 * Win-back SMS copy. Same substitution + STOP-notice rules as buildNudgeBody,
 * but defaults to the warmer win-back template. A shop's winbackTemplate (when
 * set) overrides it.
 */
export function buildWinbackBody(params: {
  firstName: string | null;
  shopName: string;
  bookingUrl: string | null;
  magicToken: string;
  template?: string | null;
  industry?: string | null;
  serviceNoun?: string | null;
}): string {
  const rewardsUrl = `${env.APP_BASE_URL}/r/${params.magicToken}`;
  const hasLink = Boolean(params.bookingUrl?.trim());
  const tpl =
    params.template?.trim() ||
    defaultWinbackTemplate(params.industry, hasLink, params.serviceNoun);

  // No external booking link => point "Book" at the client's rewards page.
  const bookingUrl = params.bookingUrl?.trim() || rewardsUrl;
  const body = tpl
    .replaceAll("{firstName}", params.firstName ?? "there")
    .replaceAll("{shop}", params.shopName)
    .replaceAll("{bookingUrl}", bookingUrl)
    .replaceAll("{rewardsUrl}", rewardsUrl);

  return withStopNotice(body);
}

/** Render a win-back template for a settings preview (sample data). */
export function previewWinbackBody(
  template: string | null,
  shopName: string,
  bookingUrl: string | null,
  industry?: string | null,
  serviceNoun?: string | null,
): string {
  return buildWinbackBody({
    firstName: "Marcus",
    shopName,
    bookingUrl: bookingUrl?.trim() || "https://book.example.com",
    magicToken: "PREVIEW",
    template,
    industry,
    serviceNoun,
  });
}

/** Append the compliance opt-out line unless the copy already carries one. */
/**
 * The shop address, formatted for a message.
 *
 * 🔴 Every one of these builders takes the shop's ADDRESS COLUMNS, not a
 * pre-formatted string, and asks `@chairback/config` to render them. The
 * alternative - each caller formatting its own - is exactly how the
 * receptionist ended up with a different idea of a "good enough" address than
 * the calendar attachment. `formatShopAddress` returns null when there is no
 * usable address, and every use below is therefore conditional: a shop that
 * has not published one says nothing rather than guessing.
 */
function withStopNotice(body: string): string {
  return /reply stop/i.test(body) ? body : `${body} Reply STOP to opt out.`;
}

/**
 * "You earned a punch" confirmation, sent right after a completed visit earns
 * loyalty punches. Transactional (the client just paid for a service), but it
 * still carries the STOP notice and a link to their live rewards page so the
 * balance it quotes is always verifiable. `earned` is how many this visit added;
 * `balance` is the new running total. `nextReward`, when present, gives the
 * client a concrete "X to go" goal (the cheapest reward still out of reach).
 */
export function buildPunchEarnedBody(params: {
  firstName: string | null;
  shopName: string;
  magicToken: string;
  earned: number;
  balance: number;
  // Which punch card the earn landed on. null/absent = the default card, and
  // the copy reads exactly as it did before card types existed.
  cardName?: string | null;
  nextReward?: { name: string; remaining: number } | null;
}): string {
  // Straight to the punch card (/rewards), not the shop-page landing: this text
  // promises punches, so the tap must open punches. The nudge/winback builders
  // above deliberately keep the bare /r/ landing - those messages say "come
  // back in", and the landing is the shop page with the Book button.
  const rewardsUrl = `${env.APP_BASE_URL}/r/${params.magicToken}/rewards`;
  const who = params.firstName ?? "there";
  const punchWord = params.earned === 1 ? "punch" : "punches";
  const totalWord = params.balance === 1 ? "punch" : "punches";
  const onCard = params.cardName ? ` on your ${params.cardName} card` : "";
  const parts = [
    `Hey ${who}, you just earned ${params.earned} ${punchWord}${onCard} at ${params.shopName}!`,
    `You're at ${params.balance} ${totalWord}.`,
  ];
  // nextReward is always a reward still out of reach (remaining > 0); the caller
  // (nextRewardFor) filters to punchCost > balance, so there's no "ready" case
  // here - a just-affordable reward simply has no nextReward.
  if (params.nextReward) {
    parts.push(`${params.nextReward.remaining} more for your ${params.nextReward.name}.`);
  }
  parts.push(`See your rewards: ${rewardsUrl}`);
  return withStopNotice(parts.join(" "));
}

/**
 * "Reward redeemed" confirmation, sent when the barber cashes in a reward for
 * the client at the chair. Reassures the client the redemption registered and
 * shows what's left, with the rewards link for the full picture.
 */
export function buildRewardRedeemedBody(params: {
  firstName: string | null;
  shopName: string;
  magicToken: string;
  rewardName: string;
  balance: number;
  // null/absent = default card -> copy reads exactly as before card types.
  cardName?: string | null;
}): string {
  // /rewards for the same reason as buildPunchEarnedBody: the message is about
  // their card, so the link opens their card.
  const rewardsUrl = `${env.APP_BASE_URL}/r/${params.magicToken}/rewards`;
  const who = params.firstName ?? "there";
  const totalWord = params.balance === 1 ? "punch" : "punches";
  const onCard = params.cardName ? ` on your ${params.cardName} card` : "";
  const body =
    `Hey ${who}, you just redeemed ${params.rewardName} at ${params.shopName}! ` +
    `Enjoy. You have ${params.balance} ${totalWord} left${onCard}. ` +
    `Your rewards: ${rewardsUrl}`;
  return withStopNotice(body);
}

/**
 * Web Push notification copy. Distinct from the SMS builders above: no STOP
 * notice (push has its own per-device unsubscribe - the browser permission and
 * the in-app toggle) and no URL in the body (the click target is carried as the
 * notification's `url`, not pasted as text). Short by design - a notification is
 * a glance, with the full picture one tap away on the rewards page. title/body
 * map straight onto showNotification(title, { body }) in the service worker.
 */
export interface PushCopy {
  title: string;
  body: string;
}

/** "You earned a punch" push - the push-first twin of buildPunchEarnedBody. */
export function buildPunchEarnedPush(params: {
  firstName: string | null;
  shopName: string;
  earned: number;
  balance: number;
  // null/absent = default card -> copy reads exactly as before card types.
  cardName?: string | null;
  nextReward?: { name: string; remaining: number } | null;
}): PushCopy {
  const punchWord = params.earned === 1 ? "punch" : "punches";
  const totalWord = params.balance === 1 ? "punch" : "punches";
  const onCard = params.cardName ? ` on your ${params.cardName} card` : "";
  const parts = [`You're at ${params.balance} ${totalWord}${onCard}.`];
  if (params.nextReward) {
    parts.push(`${params.nextReward.remaining} more for your ${params.nextReward.name}.`);
  }
  return {
    title: `+${params.earned} ${punchWord} at ${params.shopName}`,
    body: parts.join(" "),
  };
}

/** "Reward redeemed" push - the push-first twin of buildRewardRedeemedBody. */
export function buildRewardRedeemedPush(params: {
  shopName: string;
  rewardName: string;
  balance: number;
  // null/absent = default card -> copy reads exactly as before card types.
  cardName?: string | null;
}): PushCopy {
  const totalWord = params.balance === 1 ? "punch" : "punches";
  const onCard = params.cardName ? ` on your ${params.cardName} card` : "";
  return {
    title: `${params.rewardName} redeemed`,
    body: `Enjoy your reward at ${params.shopName}. ${params.balance} ${totalWord} left${onCard}.`,
  };
}

/** Rebooking-nudge push - the push-first twin of buildNudgeBody. */
export function buildNudgePush(params: {
  firstName: string | null;
  shopName: string;
  industry?: string | null;
  serviceNoun?: string | null;
}): PushCopy {
  const who = params.firstName ?? "there";
  const noun = serviceNounForShop(params);
  return {
    title: `Time for your next ${noun}, ${who}?`,
    body: `It's been a while since ${params.shopName}. Tap to book your next one.`,
  };
}

/** Win-back push copy: warmer "we've missed you" for the deeply-lapsed client. */
export function buildWinbackPush(params: {
  firstName: string | null;
  shopName: string;
  industry?: string | null;
  serviceNoun?: string | null;
}): PushCopy {
  const who = params.firstName ?? "there";
  const noun = serviceNounForShop(params);
  return {
    title: `We've missed you, ${who}!`,
    body: `It's been a while since your last ${noun} at ${params.shopName}. Tap to book.`,
  };
}

/**
 * Render an appointment instant as a short, human "Sat, Jun 28 at 2:30 PM" in
 * the shop's timezone. Falls back to the raw locale string on a bad zone (never
 * throws - a copy issue must not break a send).
 */
export function formatApptTime(at: Date, timezone: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(at);
  } catch {
    return at.toUTCString();
  }
}

/**
 * "Tue, Oct 28 at 3:00 PM" in the SHOP's zone - the new time in a "your
 * appointment moved" notice, where it is the whole message and reads as a
 * sentence rather than a field.
 */
export function formatApptDayAt(at: Date, timezone: string): string {
  const { day, time } = apptDayAndTime(at, timezone);
  return time ? `${day} at ${time}` : day;
}

/**
 * "Tue, Oct 28" and "3:00 PM" in the SHOP's zone. A zone the runtime does not
 * know gives the whole UTC string as the day and no time, never a throw.
 */
function apptDayAndTime(at: Date, timezone: string): { day: string; time: string } {
  try {
    const day = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      weekday: "short",
      month: "short",
      day: "numeric",
    }).format(at);
    const time = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hour: "numeric",
      minute: "2-digit",
    }).format(at);
    return { day, time };
  } catch {
    return { day: at.toUTCString(), time: "" };
  }
}

/**
 * "Booking confirmed" SMS, sent right after a customer self-books on the native
 * page. Transactional (the customer just asked for this), but it still carries
 * the STOP notice and a link to manage (cancel/reschedule) the appointment.
 */
export function buildAppointmentConfirmationBody(params: {
  firstName: string | null;
  shopName: string;
  serviceName: string;
  startsAt: Date;
  timezone: string;
  staffName?: string | null;
  manageToken: string;
  address?: ShopAddressInput | null;
}): string {
  const when = formatApptTime(params.startsAt, params.timezone);
  const manageUrl = `${env.APP_BASE_URL}/book/manage/${params.manageToken}`;
  const who = params.firstName ?? "there";
  const withWhom = params.staffName ? ` with ${params.staffName}` : "";
  const address = params.address ? formatShopAddress(params.address) : null;
  const body =
    `Hi ${who}, your ${params.serviceName} at ${params.shopName}${withWhom} is booked for ${when}. ` +
    (address ? `${address}. ` : "") +
    `Need to reschedule or cancel? ${manageUrl}`;
  return withStopNotice(body);
}

/** " and 3 more right after", or nothing. A run gets one reminder, so it says so. */
function moreRightAfterText(more: number | undefined): string {
  return more && more > 0 ? ` and ${more} more right after` : "";
}

/**
 * "Appointment reminder" SMS, sent ~24h before a native booking. Same manage
 * link so the customer can cancel/reschedule if plans changed.
 */
export function buildAppointmentReminderBody(params: {
  firstName: string | null;
  shopName: string;
  serviceName: string;
  startsAt: Date;
  timezone: string;
  manageToken: string;
  address?: ShopAddressInput | null;
  /** The first of a back-to-back run: how many more follow it. */
  moreRightAfter?: number;
}): string {
  const when = formatApptTime(params.startsAt, params.timezone);
  const manageUrl = `${env.APP_BASE_URL}/book/manage/${params.manageToken}`;
  const who = params.firstName ?? "there";
  // The address rides along because it is FREE here: this message is already
  // two segments and a typical address keeps it inside two (measured, and
  // pinned in templates.test.ts). If that budget is ever exceeded the test
  // fails rather than the SMS bill quietly doubling.
  const address = params.address ? formatShopAddress(params.address) : null;
  const body =
    `Reminder, ${who}: your ${params.serviceName} at ${params.shopName} is ${when}${moreRightAfterText(params.moreRightAfter)}. ` +
    (address ? `${address}. ` : "") +
    `See you then! Manage: ${manageUrl}`;
  return withStopNotice(body);
}

/**
 * Reminder for a SYNCED booking (Acuity / Square), the twin of
 * buildAppointmentReminderBody with one deliberate difference: no manage link.
 *
 * A synced visit has no ChairBack manage token - the booking lives in the
 * barber's own calendar, and /book/manage/<token> would 404. Pointing a client
 * at a dead link is worse than not offering one, so the copy tells them to
 * reply to the shop instead, which lands in the inbox the barber already reads.
 */
export function buildSyncedVisitReminderBody(params: {
  firstName: string | null;
  shopName: string;
  serviceName: string | null;
  startsAt: Date;
  timezone: string;
}): string {
  const when = formatApptTime(params.startsAt, params.timezone);
  const who = params.firstName ?? "there";
  // serviceName is nullable on Visit (some syncs carry no service label), so
  // the sentence has to read correctly without it.
  const what = params.serviceName ? `your ${params.serviceName}` : "your appointment";
  const body =
    `Reminder, ${who}: ${what} at ${params.shopName} is ${when}. ` +
    `See you then! Need to change it? Just reply.`;
  return withStopNotice(body);
}

/**
 * Transactional email for native bookings. Distinct from the SMS builders: email
 * carries NO STOP notice (that's a TCPA/SMS thing) and returns subject + a plain
 * text part + an HTML part. The HTML is a single self-contained inline-styled
 * card - no external CSS/images so it renders the same in every client. Email is
 * the confirmation channel that works even while SMS is dark (no consent needed).
 */
export interface EmailCopy {
  subject: string;
  text: string;
  html: string;
}

/**
 * The shared appointment-email shell: details card + one action button.
 *
 * 🔴 THE BUTTON MUST BE THE ONLY ROUTE OFFERED. This footer used to end with
 * "…or reply to this email", and clients did exactly that - which is how a
 * tester's client tried to reschedule. Replies go NOWHERE: every appointment
 * email is sent `from: EMAIL_FROM` (the platform address) with no reply-to, so
 * a reply reaches ChairBack's own inbox, not the barber who could actually move
 * the appointment. Inviting a reply was inviting silence.
 *
 * The label names the ACTION rather than the page ("Reschedule or cancel", not
 * "Manage appointment") - a client skimming on a phone is looking for the verb
 * they came for, and /book/manage really does both in a tap since #218.
 */
function appointmentEmailHtml(params: {
  heading: string;
  intro: string;
  shopName: string;
  serviceName: string;
  when: string;
  staffName?: string | null;
  /** Omitted for SYNCED bookings: they have no ChairBack manage page, and a
   *  "Manage appointment" button leading to a 404 is worse than no button. */
  manageUrl?: string | null;
  /**
   * "Add to Calendar" (.ics). Universal - every calendar app opens it - so
   * when present it renders unconditionally, ALWAYS beside (never replaced
   * by) the Wallet button.
   */
  calendarUrl?: string | null;
  /**
   * "Add to Apple Wallet" (.pkpass). Only passed while the appointment pass
   * type is actually configured (appointmentWalletEnabled()); a button whose
   * link 404s is worse than no button.
   */
  walletPassUrl?: string | null;
  /**
   * A pre-rendered block placed under the details card - today the standing
   * appointment summary. Already escaped by its caller.
   */
  extraBlock?: string | null;
  /** The one-line "get the app" close. Confirmation emails only. */
  appStoreUrl?: string | null;
  /**
   * The shop's address columns. Rendered as a tappable "Where" block when the
   * shop has published a usable one - this is the single most-asked question
   * about an appointment, and the email is where people look for it.
   */
  address?: ShopAddressInput | null;
  /**
   * The shop's note for clients (config/clientNote.ts) - "Please arrive 10
   * minutes early". Owner-typed, so ESCAPED here like every other field; line
   * breaks become <br>. Null/blank renders nothing.
   */
  clientNote?: string | null;
  /** What it costs, inside the details card. Null = not shown. */
  price?: EmailPrice | null;
}): string {
  const withWhom = params.staffName
    ? `<div style="color:#71717a;font-size:14px;margin-top:2px">with ${escapeHtml(params.staffName)}</div>`
    : "";
  const note = normalizeClientNote(params.clientNote);
  const noteBlock = note
    ? `<div style="margin:0 28px 16px;padding:14px 16px;background:#0f0f0f;border:1px solid #2a2a2a;border-radius:12px">
      <div style="color:#71717a;font-size:12px;letter-spacing:.04em;text-transform:uppercase">${escapeHtml(clientNoteHeading(params.shopName))}</div>
      <div style="color:#fafafa;font-size:14px;line-height:1.5;margin-top:6px">${note
        .split("\n")
        .map((l) => escapeHtml(l))
        .join("<br>")}</div>
    </div>`
    : "";
  // "Where" sits INSIDE the details card, under the time, because that is the
  // block people screenshot. The address is a link so a phone can hand it
  // straight to a maps app; a shop with no published address renders nothing.
  const addressLines = params.address ? shopAddressLines(params.address) : [];
  const mapsUrl = params.address ? mapsUrlFor(params.address) : null;
  const whereBlock =
    addressLines.length > 0
      ? `<div style="border-top:1px solid #2a2a2a;margin-top:12px;padding-top:12px">
        <div style="color:#71717a;font-size:12px;letter-spacing:.04em;text-transform:uppercase">Where</div>
        ${
          mapsUrl
            ? `<a href="${escapeAttr(mapsUrl)}" style="color:#fafafa;font-size:14px;line-height:1.5;text-decoration:none;display:block;margin-top:4px">${addressLines.map((l) => escapeHtml(l)).join("<br>")}<span style="color:#D4AF37;display:block;margin-top:4px;font-size:13px;font-weight:600">Get directions</span></a>`
            : `<div style="color:#fafafa;font-size:14px;line-height:1.5;margin-top:4px">${addressLines.map((l) => escapeHtml(l)).join("<br>")}</div>`
        }
      </div>`
      : "";
  // The price sits with the time and the place: the other thing people open
  // the email to check.
  const priceBlock = params.price
    ? `<div style="border-top:1px solid #2a2a2a;margin-top:12px;padding-top:12px">
        <div style="color:#71717a;font-size:12px;letter-spacing:.04em;text-transform:uppercase">${escapeHtml(params.price.label ?? "Price")}</div>
        <div style="color:#fafafa;font-size:16px;font-weight:600;margin-top:4px">${escapeHtml(formatMovePriceCents(params.price.totalCents))}</div>
        ${emailPriceNotes(params.price)
          .map((n) => `<div style="color:#a1a1aa;font-size:13px;line-height:1.5;margin-top:2px">${escapeHtml(n)}</div>`)
          .join("")}
      </div>`
    : "";
  const footer = params.manageUrl
    ? `<a href="${escapeAttr(params.manageUrl)}" style="display:inline-block;background:#D4AF37;color:#0f0f0f;font-size:15px;font-weight:700;text-decoration:none;padding:13px 22px;border-radius:10px">Reschedule or cancel</a>
      <p style="color:#71717a;font-size:12px;line-height:1.5;margin:16px 0 0">Pick a new time yourself — no need to call or reply.</p>`
    // SYNCED bookings have no ChairBack manage page, so there is no button to
    // offer. Point them at the shop rather than at a reply nobody reads.
    : `<p style="color:#71717a;font-size:12px;line-height:1.5;margin:0">Need to cancel or reschedule? Contact ${escapeHtml(params.shopName)} directly.</p>`;
  // Secondary "keep it handy" row: calendar always (when offered), Wallet only
  // when the pass type is live. Quiet outline buttons - the gold manage button
  // stays the page's single loud action.
  const keepButtons = [
    params.walletPassUrl
      ? `<a href="${escapeAttr(params.walletPassUrl)}" style="display:inline-block;border:1px solid #3f3f46;color:#fafafa;font-size:13px;font-weight:600;text-decoration:none;padding:10px 16px;border-radius:10px;margin:0 8px 8px 0">&#63743; Add to Apple Wallet</a>`
      : "",
    params.calendarUrl
      ? `<a href="${escapeAttr(params.calendarUrl)}" style="display:inline-block;border:1px solid #3f3f46;color:#fafafa;font-size:13px;font-weight:600;text-decoration:none;padding:10px 16px;border-radius:10px;margin:0 8px 8px 0">&#128197; Add to Calendar</a>`
      : "",
  ].join("");
  const keepRow = keepButtons
    ? `<div style="padding:0 28px 8px">${keepButtons}</div>`
    : "";
  const appRow = params.appStoreUrl
    ? `<div style="border-top:1px solid #2a2a2a;margin:0 28px;padding:16px 0 20px">
      <p style="color:#71717a;font-size:12px;line-height:1.5;margin:0">Book faster next time — <a href="${escapeAttr(params.appStoreUrl)}" style="color:#D4AF37;text-decoration:none;font-weight:600">get the ChairBack app</a>.</p>
    </div>`
    : "";
  return `<!-- appointment email -->
<div style="background:#0f0f0f;padding:32px 16px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif">
  <div style="max-width:480px;margin:0 auto;background:#1a1a1a;border:1px solid #2a2a2a;border-radius:16px;overflow:hidden">
    <div style="padding:28px 28px 8px">
      <div style="color:#D4AF37;font-size:13px;font-weight:600;letter-spacing:.04em;text-transform:uppercase">${escapeHtml(params.shopName)}</div>
      <h1 style="color:#fafafa;font-size:20px;font-weight:700;margin:10px 0 6px">${escapeHtml(params.heading)}</h1>
      <p style="color:#a1a1aa;font-size:15px;line-height:1.5;margin:0">${params.intro
        .split("\n")
        .map((l) => escapeHtml(l))
        .join("<br>")}</p>
    </div>
    <div style="margin:16px 28px;padding:16px 18px;background:#0f0f0f;border:1px solid #2a2a2a;border-radius:12px">
      <div style="color:#fafafa;font-size:16px;font-weight:600">${escapeHtml(params.serviceName)}</div>
      ${withWhom}
      <div style="color:#D4AF37;font-size:15px;font-weight:600;margin-top:8px">${escapeHtml(params.when)}</div>
      ${priceBlock}
      ${whereBlock}
    </div>
    ${noteBlock}
    ${params.extraBlock ?? ""}
    ${keepRow}
    <div style="padding:4px 28px 28px">
      ${footer}
    </div>
    ${appRow}
  </div>
</div>`;
}

/**
 * "Booking confirmed" email - the email twin of buildAppointmentConfirmationBody.
 *
 * Besides the manage button it carries the KEEP-IT-HANDY row: "Add to
 * Calendar" (.ics - universal, always offered) and "Add to Apple Wallet" -
 * only when the appointment pass type is configured, because a button whose
 * link 404s is worse than none. Both, never one instead of the other: Wallet
 * is iOS-only and a calendar entry serves everyone. Closes with the app CTA.
 *
 * 🔴 EMAIL ONLY. The SMS twin deliberately carries none of these links - an
 * SMS is 160 chars of trust and the manage URL is already spending most of it.
 */
export function buildAppointmentConfirmationEmail(params: {
  firstName: string | null;
  shopName: string;
  serviceName: string;
  startsAt: Date;
  timezone: string;
  staffName?: string | null;
  manageToken: string;
  /** Set by the caller iff appointmentWalletEnabled() - the template cannot know. */
  walletPassAvailable?: boolean;
  address?: ShopAddressInput | null;
  /**
   * A STANDING APPOINTMENT this booking belongs to.
   *
   * 🔴 THE EMAIL MUST NOT ROUND UP. A customer who asked for twelve and got
   * one has to read "1 of 12", not "you're booked" over a single date with the
   * other eleven unmentioned - which is exactly what this email did before,
   * despite a comment in the booking route claiming "the email says it
   * repeats". It said nothing at all.
   *
   * `confirmed` is counted from the rows AFTER the series settles, never from
   * what was requested or held.
   */
  series?: {
    requested: number;
    confirmed: number;
    /** Already formatted in the shop's zone, soonest first. */
    dates: string[];
  } | null;
  /**
   * A BACK-TO-BACK PARTY this booking belongs to.
   *
   * 🔴 ONE EMAIL FOR THE WHOLE VISIT, NOT ONE PER CHAIR. Three appointments
   * are three rows on the barber's calendar, but they are ONE thing that
   * happened to the customer - and three near-identical confirmations landing
   * together reads as a bug, not as thoroughness. So only the FIRST member is
   * notified, and it carries everybody.
   *
   * Every line is already formatted in the shop's zone by the caller, in
   * sitting order: "Eric - Haircut - 2:00 PM".
   */
  group?: {
    /** How many people are in the party, counted from the rows that landed. */
    count: number;
    lines: string[];
  } | null;
  /** The shop's note for clients ("Please arrive 10 minutes early"). */
  clientNote?: string | null;
  /**
   * This booking was MOVED (a new time or a different person), not just made.
   * Said in the subject and the heading: a "Booking confirmed" email for a
   * booking the client already had reads like a duplicate of the first one,
   * and the changed time inside it goes unnoticed. The caller sends no series
   * or party summary with it (those describe the original booking).
   */
  moved?: boolean;
  /** What it costs. Null/absent = not shown (unpriced, or the shop turned it off). */
  price?: EmailPrice | null;
  /**
   * The shop's own subject and message. NOT used on a move: that email exists
   * to say the time changed, and "You're booked!" over a new time would hide it.
   */
  wording?: EmailWording | null;
}): EmailCopy {
  const when = formatApptTime(params.startsAt, params.timezone);
  const moved = params.moved === true;
  const movedWhen = formatApptDayAt(params.startsAt, params.timezone);
  const manageUrl = `${env.APP_BASE_URL}/book/manage/${params.manageToken}`;
  // Served by the API (they stream files); the manage PAGE stays on the web app.
  const calendarUrl = `${env.API_BASE_URL}/api/book/manage/${params.manageToken}/calendar.ics`;
  const walletPassUrl = params.walletPassAvailable
    ? `${env.API_BASE_URL}/api/book/manage/${params.manageToken}/wallet-pass`
    : null;
  const who = params.firstName ?? "there";
  const withWhom = params.staffName ? ` with ${params.staffName}` : "";
  const address = params.address ? formatShopAddress(params.address) : null;

  // The standing-appointment summary, worded from what actually landed.
  const ser = params.series ?? null;
  const shortfall = ser ? ser.requested - ser.confirmed : 0;
  const seriesLine = ser
    ? shortfall > 0
      ? `This repeats: ${ser.confirmed} of the ${ser.requested} visits you asked for are booked. ` +
        `We could not book the other ${shortfall} - those times were already taken. ` +
        `Call ${params.shopName} if you'd like to find replacements.`
      : `This repeats: all ${ser.confirmed} visits are booked.`
    : null;
  const seriesDates = ser && ser.dates.length > 0 ? ser.dates : [];
  const seriesText = seriesLine
    ? `\n${seriesLine}\n` +
      (seriesDates.length > 0 ? seriesDates.map((d) => `  - ${d}`).join("\n") + "\n" : "")
    : "";
  // The party summary. Same shape as the standing-appointment block above,
  // because it answers the same question: "what exactly did I just book?"
  const grp = params.group && params.group.count > 1 ? params.group : null;
  const groupLine = grp
    ? `${grp.count} back-to-back appointments, one after the other.`
    : null;
  const groupText = groupLine
    ? `\n${groupLine}\n` + grp!.lines.map((l) => `  - ${l}`).join("\n") + "\n"
    : "";
  const groupHtml = groupLine
    ? `<div style="margin:0 28px 16px;padding:14px 16px;background:#0f0f0f;border:1px solid #2a2a2a;border-radius:12px">
      <div style="color:#a1a1aa;font-size:14px;line-height:1.5">${escapeHtml(groupLine)}</div>
      <div style="color:#fafafa;font-size:14px;margin-top:10px">${grp!.lines
        .map((l) => `<div style="padding:2px 0">${escapeHtml(l)}</div>`)
        .join("")}</div>
    </div>`
    : "";

  const seriesHtml = seriesLine
    ? `<div style="margin:0 28px 16px;padding:14px 16px;background:#0f0f0f;border:1px solid ${
        shortfall > 0 ? "#a16207" : "#2a2a2a"
      };border-radius:12px">
      <div style="color:${
        shortfall > 0 ? "#fbbf24" : "#a1a1aa"
      };font-size:14px;line-height:1.5">${escapeHtml(seriesLine)}</div>
      ${
        seriesDates.length > 0
          ? `<div style="color:#fafafa;font-size:14px;margin-top:10px">${seriesDates
              .map((d) => `<div style="padding:2px 0">${escapeHtml(d)}</div>`)
              .join("")}</div>`
          : ""
      }
    </div>`
    : "";

  // On a move both stay ours: see `wording` above.
  const customMessage = moved ? null : normalizeEmailMessage(params.wording?.message);
  const tokens = emailTokenValues({
    ...params,
    // A party is named by its size: one service's name when three people are
    // booked would understate what the customer is opening.
    serviceName: grp ? `${grp.count} appointments` : params.serviceName,
  });
  const message = customMessage === null ? null : fillEmailTokens(customMessage, tokens);

  return {
    subject: moved
      ? `Your appointment moved: ${movedWhen}`
      : // Cleaned again once filled: a name the client typed is in it now.
        (normalizeEmailSubject(
          fillEmailTokens(
            normalizeEmailSubject(params.wording?.subject) ?? DEFAULT_CLIENT_EMAILS.confirmation.subject,
            tokens,
          ),
        ) ?? "Booking confirmed"),
    text:
      (message !== null
        ? // Their words may not name the service or the time, so the facts follow.
          `${message}\n\n${tokens.service}${withWhom}\n${when}\n`
        : moved
        ? `Hi ${who}, your ${params.serviceName} at ${params.shopName} has moved. It's now ${movedWhen}${withWhom}.\n`
        : grp
          ? `Hi ${who}, your group is booked at ${params.shopName}${withWhom}, starting ${when}.\n`
          : `Hi ${who}, your ${params.serviceName} at ${params.shopName}${withWhom} is booked for ${when}.\n`) +
      groupText +
      seriesText +
      `\n` +
      emailPriceText(params.price) +
      (address ? `Where: ${address}\n\n` : "") +
      clientNoteText(params.shopName, params.clientNote) +
      `Add to calendar: ${calendarUrl}\n` +
      (walletPassUrl ? `Add to Apple Wallet: ${walletPassUrl}\n` : "") +
      `\nNeed to reschedule or cancel? ${manageUrl}\n\n` +
      `Book faster next time - get the ChairBack app: ${MOBILE_APP.appStoreUrl}`,
    html: appointmentEmailHtml({
      heading: moved ? "Your appointment moved" : "You're booked",
      intro: moved
        ? `Hi ${who}, your appointment has moved. Here are the new details:`
        : (message ??
          (grp
            ? `Hi ${who}, your group is confirmed. Here is the whole visit:`
            : fillEmailTokens(DEFAULT_CLIENT_EMAILS.confirmation.message, tokens))),
      // A booking is never BOTH a party and a standing appointment (a group is
      // one visit; a series repeats), so concatenating is safe and keeps the
      // template from growing a second slot it does not need.
      extraBlock: groupHtml + seriesHtml || null,
      shopName: params.shopName,
      serviceName: params.serviceName,
      when,
      staffName: params.staffName,
      manageUrl,
      calendarUrl,
      walletPassUrl,
      appStoreUrl: MOBILE_APP.appStoreUrl,
      address: params.address,
      clientNote: params.clientNote,
      price: params.price,
    }),
  };
}

/**
 * "Your appointment was canceled" - the email a customer never used to get.
 *
 * 🔴 NO MANAGE BUTTON. The shared shell's footer offers "Reschedule or
 * cancel", which is worse than useless once the appointment is gone: the link
 * still resolves, shows a canceled booking, and offers nothing. This template
 * therefore builds its own footer with a BOOK AGAIN call to action - the only
 * thing the customer can actually do next, when the shop has somewhere that
 * will book them - and passes no manageUrl.
 *
 * Carries no ids, no tokens and no internal notes: the customer needs to know
 * WHICH appointment is gone and how to get another one, and nothing else.
 */
export function buildAppointmentCanceledEmail(params: {
  firstName: string | null;
  shopName: string;
  /**
   * Where "Book another appointment" goes: bookNowUrl (config/bookingLinks.ts).
   * Null - a booking page switched off, no usable link - leaves the button out
   * rather than sending the customer to a page that will not book them.
   */
  bookUrl: string | null;
  serviceName: string;
  startsAt: Date;
  timezone: string;
  staffName?: string | null;
  /** Shown only when the shop has published one. */
  contactLine?: string | null;
}): EmailCopy {
  const when = formatApptTime(params.startsAt, params.timezone);
  const who = params.firstName ?? "there";
  const withWhom = params.staffName ? ` with ${params.staffName}` : "";
  const bookUrl = params.bookUrl;
  const contact = params.contactLine?.trim() || null;

  const textLines = [
    `Hi ${who}, your ${params.serviceName} at ${params.shopName}${withWhom} on ${when} has been canceled.`,
  ];
  if (bookUrl) textLines.push(``, `Book another appointment: ${bookUrl}`);
  if (contact) textLines.push(``, contact);

  const cta = bookUrl
    ? `<a href="${escapeAttr(bookUrl)}" style="display:inline-block;background:#D4AF37;color:#0f0f0f;font-size:15px;font-weight:700;text-decoration:none;padding:13px 22px;border-radius:10px">Book another appointment</a>`
    : "";
  const contactHtml = contact
    ? `<p style="color:#71717a;font-size:12px;line-height:1.5;margin:16px 0 0">${escapeHtml(contact)}</p>`
    : "";

  return {
    subject: `Canceled: ${params.serviceName} at ${params.shopName}`,
    text: textLines.join("\n"),
    html: `<!-- appointment canceled email -->
<div style="background:#0f0f0f;padding:32px 16px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif">
  <div style="max-width:480px;margin:0 auto;background:#1a1a1a;border:1px solid #2a2a2a;border-radius:16px;overflow:hidden">
    <div style="padding:28px 28px 8px">
      <div style="color:#D4AF37;font-size:13px;font-weight:600;letter-spacing:.04em;text-transform:uppercase">${escapeHtml(params.shopName)}</div>
      <h1 style="color:#fafafa;font-size:20px;font-weight:700;margin:10px 0 6px">Your appointment was canceled</h1>
      <p style="color:#a1a1aa;font-size:15px;line-height:1.5;margin:0">Hi ${escapeHtml(who)}, this appointment is no longer booked.</p>
    </div>
    <div style="margin:16px 28px;padding:16px 18px;background:#0f0f0f;border:1px solid #2a2a2a;border-radius:12px">
      <div style="color:#fafafa;font-size:16px;font-weight:600;text-decoration:line-through">${escapeHtml(params.serviceName)}</div>
      ${params.staffName ? `<div style="color:#71717a;font-size:14px;margin-top:2px">with ${escapeHtml(params.staffName)}</div>` : ""}
      <div style="color:#71717a;font-size:15px;font-weight:600;margin-top:8px;text-decoration:line-through">${escapeHtml(when)}</div>
    </div>
    <div style="padding:4px 28px 28px">
      ${cta}
      ${contactHtml}
    </div>
  </div>
</div>`,
  };
}

/**
 * "PICK ANOTHER TIME" - to a client who started booking, didn't finish, and
 * whose time someone else has since booked. Sent once, when the barber asks
 * (Didn't finish booking -> "Email them to pick a new time"). Many of these
 * clients believe they are booked; this says plainly that they are not, and
 * hands them the shop's booking page with their service and staff picked.
 *
 * Carries no manage token: there is no appointment of theirs to manage.
 */
export function buildPickAnotherTimeEmail(params: {
  firstName: string | null;
  shopName: string;
  /** The booking page, with the service and staff they wanted picked. */
  bookUrl: string;
  serviceName: string;
  startsAt: Date;
  timezone: string;
  staffName?: string | null;
  /** Shown only when the shop has published one. */
  contactLine?: string | null;
}): EmailCopy {
  const when = formatApptTime(params.startsAt, params.timezone);
  const who = params.firstName ?? "there";
  const withWhom = params.staffName ? ` with ${params.staffName}` : "";
  const contact = params.contactLine?.trim() || null;

  const textLines = [
    `Hi ${who}, you started booking ${params.serviceName} at ${params.shopName}${withWhom} for ${when}, but the booking wasn't finished, and that time has since been booked by someone else. You're not booked for it.`,
    ``,
    `Pick another time: ${params.bookUrl}`,
  ];
  if (contact) textLines.push(``, contact);

  const contactHtml = contact
    ? `<p style="color:#71717a;font-size:12px;line-height:1.5;margin:16px 0 0">${escapeHtml(contact)}</p>`
    : "";

  return {
    subject: `Pick another time at ${params.shopName}`,
    text: textLines.join("\n"),
    html: `<!-- pick another time email -->
<div style="background:#0f0f0f;padding:32px 16px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif">
  <div style="max-width:480px;margin:0 auto;background:#1a1a1a;border:1px solid #2a2a2a;border-radius:16px;overflow:hidden">
    <div style="padding:28px 28px 8px">
      <div style="color:#D4AF37;font-size:13px;font-weight:600;letter-spacing:.04em;text-transform:uppercase">${escapeHtml(params.shopName)}</div>
      <h1 style="color:#fafafa;font-size:20px;font-weight:700;margin:10px 0 6px">That time was taken</h1>
      <p style="color:#a1a1aa;font-size:15px;line-height:1.5;margin:0">Hi ${escapeHtml(who)}, you started booking this but didn't finish, and someone else has since booked that time. You're not booked for it.</p>
    </div>
    <div style="margin:16px 28px;padding:16px 18px;background:#0f0f0f;border:1px solid #2a2a2a;border-radius:12px">
      <div style="color:#71717a;font-size:16px;font-weight:600">${escapeHtml(params.serviceName)}</div>
      ${params.staffName ? `<div style="color:#71717a;font-size:14px;margin-top:2px">with ${escapeHtml(params.staffName)}</div>` : ""}
      <div style="color:#71717a;font-size:15px;font-weight:600;margin-top:8px">${escapeHtml(when)}</div>
    </div>
    <div style="padding:4px 28px 28px">
      <a href="${escapeAttr(params.bookUrl)}" style="display:inline-block;background:#D4AF37;color:#0f0f0f;font-size:15px;font-weight:700;text-decoration:none;padding:13px 22px;border-radius:10px">Pick another time</a>
      ${contactHtml}
    </div>
  </div>
</div>`,
  };
}

/**
 * The one-card shell the tip emails share: a heading, a line, the visit, and
 * ONE action. Its own, rather than the appointment shell, because that shell's
 * button is always "Reschedule or cancel" - the wrong verb for a visit that is
 * over. Nothing here invites a reply: replies reach nobody (see above).
 */
function tipEmailHtml(params: {
  marker: string;
  shopName: string;
  heading: string;
  intro: string;
  serviceName: string;
  when: string;
  staffName?: string | null;
  /** A line under the visit, e.g. the amount and reference. Plain text. */
  detail?: string | null;
  actionLabel: string;
  actionUrl: string;
  note: string;
}): string {
  return `<!-- ${params.marker} -->
<div style="background:#0f0f0f;padding:32px 16px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif">
  <div style="max-width:480px;margin:0 auto;background:#1a1a1a;border:1px solid #2a2a2a;border-radius:16px;overflow:hidden">
    <div style="padding:28px 28px 8px">
      <div style="color:#D4AF37;font-size:13px;font-weight:600;letter-spacing:.04em;text-transform:uppercase">${escapeHtml(params.shopName)}</div>
      <h1 style="color:#fafafa;font-size:20px;font-weight:700;margin:10px 0 6px">${escapeHtml(params.heading)}</h1>
      <p style="color:#a1a1aa;font-size:15px;line-height:1.5;margin:0">${escapeHtml(params.intro)}</p>
    </div>
    <div style="margin:16px 28px;padding:16px 18px;background:#0f0f0f;border:1px solid #2a2a2a;border-radius:12px">
      <div style="color:#fafafa;font-size:16px;font-weight:600">${escapeHtml(params.serviceName)}</div>
      ${params.staffName ? `<div style="color:#71717a;font-size:14px;margin-top:2px">with ${escapeHtml(params.staffName)}</div>` : ""}
      <div style="color:#D4AF37;font-size:15px;font-weight:600;margin-top:8px">${escapeHtml(params.when)}</div>
      ${params.detail ? `<div style="color:#a1a1aa;font-size:14px;margin-top:8px">${escapeHtml(params.detail)}</div>` : ""}
    </div>
    <div style="padding:4px 28px 28px">
      <a href="${escapeAttr(params.actionUrl)}" style="display:inline-block;background:#D4AF37;color:#0f0f0f;font-size:15px;font-weight:700;text-decoration:none;padding:13px 22px;border-radius:10px">${escapeHtml(params.actionLabel)}</a>
      <p style="color:#71717a;font-size:12px;line-height:1.5;margin:16px 0 0">${escapeHtml(params.note)}</p>
    </div>
  </div>
</div>`;
}

/**
 * "LEAVE A TIP" - one email about an hour after a visit the shop finished,
 * when the shop takes tips online. Optional, said plainly; the link opens the
 * client's own appointment page with the tip card in view (?tip=1).
 */
export function buildTipRequestEmail(params: {
  firstName: string | null;
  shopName: string;
  serviceName: string;
  startsAt: Date;
  timezone: string;
  staffName?: string | null;
  manageToken: string;
  /** When tipping closes (tipWindowClosesAt). */
  closesAt: Date;
}): EmailCopy {
  const when = formatApptTime(params.startsAt, params.timezone);
  const closes = formatApptTime(params.closesAt, params.timezone);
  const who = params.firstName ?? "there";
  const tipUrl = `${env.APP_BASE_URL}/book/manage/${params.manageToken}?tip=1`;
  return {
    subject: `Thanks for visiting ${params.shopName}`,
    text:
      `Hi ${who}, thanks for your ${params.serviceName} at ${params.shopName} on ${when}.\n\n` +
      `If you'd like to leave a tip, you can add one from your appointment page until ${closes}: ${tipUrl}\n\n` +
      `Tipping is optional, and every tip goes to ${params.shopName}. Questions? Contact ${params.shopName} directly.`,
    html: tipEmailHtml({
      marker: "tip request email",
      shopName: params.shopName,
      heading: "Thanks for coming in",
      intro: `Hi ${who}, thanks for your visit. If you'd like to leave a tip, you can add one here.`,
      serviceName: params.serviceName,
      when,
      staffName: params.staffName,
      actionLabel: "Leave a tip",
      actionUrl: tipUrl,
      note: `Optional. You can tip until ${closes}, and every tip goes to ${params.shopName}.`,
    }),
  };
}

/**
 * THE TIP RECEIPT - once per paid tip. Names no card: a tip has no saved brand
 * or last four, and it may have been Apple Pay or Link.
 */
export function buildTipReceiptEmail(params: {
  firstName: string | null;
  shopName: string;
  serviceName: string;
  startsAt: Date;
  timezone: string;
  staffName?: string | null;
  /** "$8.00" - formatTipCents. */
  amount: string;
  paidAt: Date;
  /** The tail of the Stripe id, upper-cased. */
  reference: string;
  manageToken: string;
}): EmailCopy {
  const when = formatApptTime(params.startsAt, params.timezone);
  const paidWhen = formatApptTime(params.paidAt, params.timezone);
  const who = params.firstName ?? "there";
  const manageUrl = `${env.APP_BASE_URL}/book/manage/${params.manageToken}`;
  return {
    subject: `Receipt: ${params.amount} tip to ${params.shopName}`,
    text:
      `Hi ${who}, thank you for your ${params.amount} tip to ${params.shopName} for your ${params.serviceName} on ${when}. ` +
      `Paid ${paidWhen}. Reference: ${params.reference}.\n\n` +
      `Questions? Contact ${params.shopName} directly. Your appointment page shows this tip: ${manageUrl}`,
    html: tipEmailHtml({
      marker: "tip receipt email",
      shopName: params.shopName,
      heading: `Thank you for the ${params.amount} tip`,
      intro: `Hi ${who}, your tip went to ${params.shopName}.`,
      serviceName: params.serviceName,
      when,
      staffName: params.staffName,
      detail: `${params.amount} tip, paid ${paidWhen}. Reference ${params.reference}.`,
      actionLabel: "View your visit",
      actionUrl: manageUrl,
      note: `Questions? Contact ${params.shopName} directly.`,
    }),
  };
}

/** "Appointment reminder" email - the email twin of buildAppointmentReminderBody. */
export function buildAppointmentReminderEmail(params: {
  firstName: string | null;
  shopName: string;
  serviceName: string;
  startsAt: Date;
  timezone: string;
  staffName?: string | null;
  manageToken: string;
  address?: ShopAddressInput | null;
  /** The shop's note for clients ("Please arrive 10 minutes early"). */
  clientNote?: string | null;
  /** The first of a back-to-back run: how many more follow it. */
  moreRightAfter?: number;
  /** What it costs. Null/absent = not shown. */
  price?: EmailPrice | null;
  /** The shop's own subject and message (config/clientEmails.ts). */
  wording?: EmailWording | null;
}): EmailCopy {
  const when = formatApptTime(params.startsAt, params.timezone);
  const manageUrl = `${env.APP_BASE_URL}/book/manage/${params.manageToken}`;
  const who = params.firstName ?? "there";
  const address = params.address ? formatShopAddress(params.address) : null;
  const more = moreRightAfterText(params.moreRightAfter);
  const { subject, message, tokens } = reminderWording(params);
  return {
    subject,
    text:
      (message !== null
        ? `${message}\n\n${params.serviceName}${params.staffName ? ` with ${params.staffName}` : ""}\n${when}${more}\n\n`
        : `Reminder, ${who}: your ${params.serviceName} at ${params.shopName} is ${when}${more}. See you then!\n\n`) +
      emailPriceText(params.price) +
      (address ? `Where: ${address}\n\n` : "") +
      clientNoteText(params.shopName, params.clientNote) +
      `Reschedule or cancel: ${manageUrl}\n\n` +
      `Keep your appointments and rewards in one place - get the ChairBack app: ${MOBILE_APP.appStoreUrl}`,
    html: appointmentEmailHtml({
      heading: "See you soon",
      intro: message ?? fillEmailTokens(DEFAULT_CLIENT_EMAILS.reminder.message, tokens),
      shopName: params.shopName,
      serviceName: params.serviceName,
      when: `${when}${more}`,
      staffName: params.staffName,
      manageUrl,
      appStoreUrl: MOBILE_APP.appStoreUrl,
      address: params.address,
      clientNote: params.clientNote,
      price: params.price,
    }),
  };
}

/**
 * Reminder EMAIL for a SYNCED booking - the email twin of
 * buildSyncedVisitReminderBody. No staff line (Visit carries no staff), so the
 * card degrades to shop + service + when.
 *
 * 🔴 THE BUTTON APPEARS ONLY WITH A REAL, PERMITTED LINK, and it must never be
 * faked with the shop's booking URL. That link books a NEW appointment; it
 * cannot move this one, which lives in the shop's own Acuity/Square calendar.
 * A customer who taps "Reschedule", lands on a booking page and picks a slot
 * believing the first is gone leaves the shop short a chair AND still holding
 * the original.
 *
 * The sync now captures Acuity's own per-appointment confirmationPage, so
 * `manageUrl` can be genuine. The CALLER passes it only when Acuity also
 * reports `canClientReschedule` (see services/appointmentNotify.ts): the URL
 * exists even for appointments the shop has locked, and a button onto a page
 * that offers nothing is its own kind of lie. With no permitted link the
 * shared shell keeps its "contact the shop" footer, exactly as before.
 *
 * 🔴 THE MISSING "RESCHEDULE" BUTTON IS NOT AN OVERSIGHT, and it must not be
 * papered over with the shop's booking URL. That link books a NEW appointment;
 * it cannot move this one, which lives in the shop's own Acuity/Square
 * calendar. A customer who taps "Reschedule" and lands on a booking page will
 * book a second slot believing the first is gone - so the shop loses a chair
 * AND still has the original on the books. Until the sync captures the
 * provider's own reschedule link (Acuity returns one per appointment; nothing
 * stores it today), "contact the shop" is the only honest instruction.
 *
 * Email matters more here than on the native side: a shop that has not cleared
 * 10DLC is SMS-dark, and for those shops this is the only reminder that can
 * physically go out.
 */
export function buildSyncedVisitReminderEmail(params: {
  firstName: string | null;
  shopName: string;
  serviceName: string | null;
  startsAt: Date;
  timezone: string;
  /**
   * The PROVIDER's own page for this appointment (Acuity's confirmationPage),
   * passed ONLY when that provider also says the customer may reschedule it.
   */
  manageUrl?: string | null;
  /** The shop's own subject and message, as on the native reminder. */
  wording?: EmailWording | null;
}): EmailCopy {
  const when = formatApptTime(params.startsAt, params.timezone);
  const who = params.firstName ?? "there";
  const service = params.serviceName ?? "Appointment";
  const what = params.serviceName ? `your ${params.serviceName}` : "your appointment";
  const { subject, message, tokens } = reminderWording({ ...params, serviceName: service });
  return {
    subject,
    text:
      (message !== null
        ? `${message}\n\n${service}\n${when}\n\n`
        : `Reminder, ${who}: ${what} at ${params.shopName} is ${when}. See you then!\n\n`) +
      // The action first when there is one, the app second - a customer who
      // opened this to change a time should not have to read past an advert.
      (params.manageUrl ? `Reschedule or cancel: ${params.manageUrl}\n\n` : "") +
      `Keep your appointments and rewards in one place - get the ChairBack app: ${MOBILE_APP.appStoreUrl}`,
    html: appointmentEmailHtml({
      heading: "See you soon",
      intro: message ?? fillEmailTokens(DEFAULT_CLIENT_EMAILS.reminder.message, tokens),
      shopName: params.shopName,
      serviceName: service,
      when,
      // Absent -> the shell keeps its "contact the shop" footer, unchanged.
      manageUrl: params.manageUrl ?? undefined,
      appStoreUrl: MOBILE_APP.appStoreUrl,
    }),
  };
}

/** Escape text interpolated into HTML element content. */
function escapeHtml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** Escape text interpolated into an HTML attribute (the manage URL). */
function escapeAttr(s: string): string {
  return escapeHtml(s);
}

/* ----------------------------- "slot just opened" ----------------------------- */

/**
 * BARBER alert when a native appointment cancels and a slot frees up. Goes to
 * the barber's own number/device (no consent gate), so no STOP notice. Tells
 * them how many waitlisters could take the freed time so they can work it.
 */
export function buildSlotOpenedBarberBody(params: {
  shopName: string;
  serviceName: string | null;
  when: string;
  waitlistCount: number;
}): string {
  const svc = params.serviceName ? `${params.serviceName} ` : "";
  const who =
    params.waitlistCount === 1
      ? "1 person on your waitlist could take it"
      : `${params.waitlistCount} people on your waitlist could take it`;
  return `A ${svc}slot just opened at ${params.shopName} on ${params.when}. ${who}.`;
}

/** BARBER push twin of buildSlotOpenedBarberBody. */
export function buildSlotOpenedBarberPush(params: {
  serviceName: string | null;
  when: string;
  waitlistCount: number;
}): PushCopy {
  const svc = params.serviceName ? `${params.serviceName} ` : "";
  const who =
    params.waitlistCount === 1
      ? "1 waitlister could fit"
      : `${params.waitlistCount} waitlisters could fit`;
  return {
    title: "A slot just opened",
    body: `${svc}${params.when} — ${who}. Tap to reach out.`,
  };
}

/**
 * BARBER push when a client's cancellation went to Auto-fill: the time is not
 * the barber's to work by hand right now, it is already being offered.
 */
export function buildAutoFillBarberPush(params: { serviceName: string | null; when: string }): PushCopy {
  const svc = params.serviceName ? `${params.serviceName} ` : "";
  return {
    title: "A client cancelled",
    body: `${svc}${params.when} opened. Your Gold members get first pick, then everyone with your app hears about it.`,
  };
}

/**
 * "Tue, Oct 28 at 3:00 PM" in the shop's zone - the time an opening push names.
 * Falls back to a UTC string for a zone the runtime does not know.
 */
export function formatOpeningWhen(at: Date, timezone: string): string {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).formatToParts(at);
    const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
    return `${get("weekday")}, ${get("month")} ${get("day")} at ${get("hour")}:${get("minute")} ${get("dayPeriod")}`;
  } catch {
    return at.toUTCString();
  }
}

/**
 * CUSTOMER push for Auto-fill's last stage: the time is open on the booking
 * page, and every client of the shop with the app hears it at once - first to
 * book gets it. The same words to everyone, so nobody's name is in it.
 */
export function buildAutoFillEveryonePush(params: { shopName: string; when: string }): PushCopy {
  return {
    title: "An opening just came up",
    body: `${params.shopName}: ${params.when} - tap to book`,
  };
}

/** CUSTOMER push twin of buildSlotOpenedCustomerEmail (short, link in the tap). */
export function buildSlotOpenedCustomerPush(params: {
  firstName: string | null;
  shopName: string;
  when: string;
}): PushCopy {
  const who = params.firstName ?? "there";
  return {
    title: `A slot just opened at ${params.shopName}`,
    body: `${who}, ${params.when} is now available — tap to grab it before it's gone.`,
  };
}

/**
 * CUSTOMER "a slot just opened" email to a waitlisted lead. No STOP notice
 * (email), and a direct link to the booking page. Reuses the appointment email
 * card shell for a consistent look.
 */
export function buildSlotOpenedCustomerEmail(params: {
  firstName: string | null;
  shopName: string;
  serviceName: string | null;
  when: string;
  bookingUrl: string;
}): EmailCopy {
  const who = params.firstName ?? "there";
  const svc = params.serviceName ?? "appointment";
  return {
    subject: `A spot just opened at ${params.shopName}`,
    text:
      `Hi ${who}, good news — a ${svc} slot just opened at ${params.shopName} on ${params.when}. ` +
      `You're on the waitlist, so grab it before someone else does: ${params.bookingUrl}`,
    html: appointmentEmailHtml({
      heading: "A slot just opened",
      intro: `Hi ${who}, you're on the waitlist at ${params.shopName} — and a spot just freed up. Book it before it's gone:`,
      shopName: params.shopName,
      serviceName: svc,
      when: params.when,
      manageUrl: params.bookingUrl,
    }),
  };
}

/**
 * Waitlist OFFER push: unlike the old "come fight for it" nudge, this slot is
 * being HELD for exactly this person - say so, and say for how long.
 */
export function buildWaitlistOfferCustomerPush(params: {
  firstName: string | null;
  shopName: string;
  when: string;
  holdMinutes: number;
  /** Approval-mode shop: the tap submits a REQUEST, so never promise a booking. */
  approvalRequired: boolean;
}): PushCopy {
  const who = params.firstName ?? "there";
  const cta = params.approvalRequired ? "Tap to request it." : "Tap to book.";
  return {
    title: `${params.shopName} is holding a spot for you`,
    body: `${who}, ${params.when} is yours if you want it — we're holding it for ${params.holdMinutes} minutes. ${cta}`,
  };
}

/**
 * Waitlist OFFER email. The claim link is the credential (its hash is all the
 * server keeps), and the deadline is stated in the shop's own clock so
 * "holding until 3:42 PM" means what the customer thinks it means.
 */
export function buildWaitlistOfferCustomerEmail(params: {
  firstName: string | null;
  shopName: string;
  serviceName: string | null;
  staffName: string | null;
  when: string;
  holdUntil: string;
  claimUrl: string;
  /** Approval-mode shop: the link submits a REQUEST the shop still confirms. */
  approvalRequired: boolean;
}): EmailCopy {
  const who = params.firstName ?? "there";
  const svc = params.serviceName ?? "appointment";
  const act = params.approvalRequired
    ? `Request it here: ${params.claimUrl} (${params.shopName} confirms requests before they're final.)`
    : `Book it here: ${params.claimUrl}`;
  const intro = params.approvalRequired
    ? `Hi ${who}, you're next on the waitlist at ${params.shopName} — this time is reserved for you until ${params.holdUntil}. One tap sends your request, and ${params.shopName} confirms it:`
    : `Hi ${who}, you're next on the waitlist at ${params.shopName} — this time is reserved for you until ${params.holdUntil}. One tap books it:`;
  return {
    subject: `We're holding ${params.when} for you at ${params.shopName}`,
    text:
      `Hi ${who} — you're up. A ${svc} slot opened at ${params.shopName} on ${params.when}` +
      `${params.staffName ? ` with ${params.staffName}` : ""}, and it's being held just for you ` +
      `until ${params.holdUntil}. ${act} ` +
      `If the time doesn't work, open the same link and tap "Pass it to the next person" so they get it sooner, ` +
      `or "Take me off this waitlist" to stop offers for this request. Or do nothing, and the hold lapses on its own.`,
    html: appointmentEmailHtml({
      heading: "This spot is being held for you",
      intro,
      shopName: params.shopName,
      serviceName: svc,
      when: params.when,
      staffName: params.staffName,
      manageUrl: params.claimUrl,
    }),
  };
}

/**
 * Promotion blast SMS copy. Same compliance safety net as nudges (STOP is
 * always present); the booking link is the call to action.
 */
export function buildPromoBody(params: {
  firstName: string | null;
  shopName: string;
  bookingUrl: string | null;
  title: string;
  description?: string | null;
  code?: string | null;
}): string {
  const parts = [
    `Hey ${params.firstName ?? "there"} — ${params.shopName}: ${params.title}.`,
  ];
  if (params.description?.trim()) parts.push(params.description.trim());
  if (params.code?.trim()) parts.push(`Show code ${params.code.trim()}.`);
  // Only add the booking CTA when the shop has an external link; with no link a
  // promo is informational (the client replies / walks in).
  if (params.bookingUrl?.trim()) parts.push(`Book: ${params.bookingUrl.trim()}`);
  return withStopNotice(parts.join(" "));
}

/**
 * Walk-In Mode kiosk verification code. Transactional and terse: the person
 * is standing at the tablet that asked for it. Deliberately NO link and no
 * STOP notice - a verification text is not a conversation channel, and extra
 * words push a six-digit code below the notification fold.
 *
 * 🔴 The code exists in this string and in the challenge row's HASH - callers
 * must never log this body or store it on a Nudge row.
 */
export function buildWalkInVerificationBody(params: {
  shopName: string;
  code: string;
}): string {
  return `${params.code} is your ${params.shopName} check-in code. It expires in 5 minutes.`;
}

/**
 * "Use my saved card" on a new phone: the code that lets this device book with
 * the card the client saved at this shop. Same shape and the same rules as the
 * kiosk code above - terse, no link, never logged or stored (only its hash
 * is). The last line is for the one who did not ask.
 */
export function buildSavedCardCodeBody(params: { shopName: string; code: string }): string {
  return (
    `${params.code} is your code to use your saved card at ${params.shopName}. ` +
    `It expires in 5 minutes. Didn't ask for it? You can ignore this.`
  );
}

/**
 * Walk-In Mode tracking link ("My Place in Line"). Transactional - it IS the
 * thing the customer just asked the kiosk for. The URL carries the credential
 * in its FRAGMENT, so this body must never be persisted either (Nudge rows
 * for this kind store body: null).
 */
export function buildWalkInLinkBody(params: {
  shopName: string;
  url: string;
}): string {
  return (
    `You're in line at ${params.shopName}. Watch your spot and get updates here: ` +
    `${params.url} Reply STOP to opt out.`
  );
}

/**
 * Walk-In Mode queue texts. All TRANSACTIONAL - each one answers a check-in
 * the customer made minutes ago. Terse on purpose (a queue ping read at a
 * glance), STOP notice included because the entry's consent covers a short
 * series of them.
 */
export function buildWalkInNextBody(params: { shopName: string }): string {
  return (
    `You're next in line at ${params.shopName}! Stay close - ` +
    `your barber will call you up shortly. Reply STOP to opt out.`
  );
}

export function buildWalkInReadyBody(params: {
  shopName: string;
  barberName: string | null;
}): string {
  const who = params.barberName ? `${params.barberName} is` : "Your barber is";
  return `${who} ready for you at ${params.shopName} - head to the front! Reply STOP to opt out.`;
}

export function buildWalkInRemovedBody(params: { shopName: string }): string {
  return (
    `Your spot in line at ${params.shopName} was released. ` +
    `If that's a surprise, check with the front desk - you can rejoin any time. Reply STOP to opt out.`
  );
}

/**
 * The receipt for a saved card charged for the SERVICE itself, after the cut.
 *
 * The v1 service-charge consent promises "You will get a receipt by email every
 * time", so this goes out for every such charge and says the four things a
 * receipt must: how much, to which card, for what, and when. It also repeats
 * the other promise the customer was made - that they can stop the shop
 * charging this card from their appointment link - because a receipt is the
 * moment somebody who has changed their mind is looking.
 */
export function buildServiceChargeReceiptEmail(params: {
  firstName: string | null;
  shopName: string;
  serviceName: string;
  startsAt: Date;
  timezone: string;
  cents: number;
  brand: string | null;
  last4: string | null;
  chargedAt: Date;
  /** A short, display-safe reference the shop can find the payment by. */
  reference: string;
  manageToken: string;
  /**
   * The card was saved for no-show fees only and charged on the customer's
   * yes at the shop. Says so, instead of "you agreed when you booked", and
   * drops the line about stopping charges: there was no standing permission.
   */
  agreedInPerson?: boolean;
}): EmailCopy {
  const when = formatApptTime(params.startsAt, params.timezone);
  const chargedWhen = formatApptTime(params.chargedAt, params.timezone);
  const manageUrl = `${env.APP_BASE_URL}/book/manage/${params.manageToken}`;
  const who = params.firstName ?? "there";
  const dollars = `$${(params.cents / 100).toFixed(2)}`;
  const card = params.last4
    ? `your ${params.brand ? `${params.brand} ` : ""}card ending ${params.last4}`
    : "the card you saved";
  const what = `your ${params.serviceName} at ${params.shopName} on ${when}`;
  const basis = params.agreedInPerson
    ? `You OK'd this with ${params.shopName} at your appointment.`
    : "You agreed to this when you booked.";
  const stopText = params.agreedInPerson
    ? `Questions? Contact ${params.shopName} directly. Your appointment link: ${manageUrl}`
    : `Questions? Contact ${params.shopName} directly. You can stop ${params.shopName} charging this card from your appointment link: ${manageUrl}`;
  const stopHtml = params.agreedInPerson
    ? `Questions? Contact ${params.shopName} directly.`
    : `You can stop ${params.shopName} charging this card from your appointment link.`;
  return {
    subject: `Receipt: ${dollars} paid to ${params.shopName}`,
    text:
      `Hi ${who}, ${dollars} was charged to ${card} on ${chargedWhen} for ${what}.\n\n` +
      `${basis} Reference: ${params.reference}.\n\n` +
      stopText,
    html: appointmentEmailHtml({
      heading: `Receipt: ${dollars} paid`,
      intro:
        `Hi ${who}, ${dollars} was charged to ${card} on ${chargedWhen} for ${what}. ` +
        `${basis} Reference: ${params.reference}. ` +
        stopHtml,
      shopName: params.shopName,
      serviceName: params.serviceName,
      when,
      manageUrl,
    }),
  };
}

/**
 * "Your card was charged" - the one message a customer must hear from us and
 * not from their bank statement. Sent only after an off-session charge to a
 * card on file SUCCEEDED (a decline goes to the barber instead). Says the
 * amount, the reason, and which card, and hands over the manage link so the
 * appointment it refers to is one tap away.
 */
export function buildCardChargedEmail(params: {
  firstName: string | null;
  shopName: string;
  serviceName: string;
  startsAt: Date;
  timezone: string;
  cents: number;
  reason: "no_show" | "late_cancel";
  brand: string | null;
  last4: string | null;
  manageToken: string;
}): EmailCopy {
  const when = formatApptTime(params.startsAt, params.timezone);
  const manageUrl = `${env.APP_BASE_URL}/book/manage/${params.manageToken}`;
  const who = params.firstName ?? "there";
  const dollars = `$${(params.cents / 100).toFixed(2)}`;
  const card = params.last4
    ? `your ${params.brand ? `${params.brand} ` : ""}card ending ${params.last4}`
    : "the card you saved";
  const why =
    params.reason === "no_show"
      ? `the ${params.serviceName} at ${params.shopName} on ${when} was missed`
      : `the ${params.serviceName} at ${params.shopName} on ${when} was cancelled inside the shop's cancellation window`;
  return {
    subject: `${dollars} charged to your card - ${params.shopName}`,
    text:
      `Hi ${who}, ${dollars} was charged to ${card} because ${why}.\n\n` +
      `This is the fee you agreed to when you saved your card for this booking. Questions? Contact ${params.shopName} directly.\n\n` +
      `The appointment: ${manageUrl}`,
    html: appointmentEmailHtml({
      heading: `${dollars} charged`,
      intro: `Hi ${who}, ${dollars} was charged to ${card} because ${why}. This is the fee you agreed to when you saved your card for this booking.`,
      shopName: params.shopName,
      serviceName: params.serviceName,
      when,
      manageUrl,
    }),
  };
}
