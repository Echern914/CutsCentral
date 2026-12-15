/**
 * MENTORSHIP - the words and the version, shared by the API and every screen.
 *
 * Eric, 2026-12-15: barbers can mentor students (licensed barbers, or barbers
 * "trying to get into the game"). A mentor who wants to monitor a student's
 * whole page first signs up and accepts terms saying they will be monitoring
 * and able to make changes inside the student's shop. His decisions:
 *   - BOTH accept: the mentor accepts the mentor terms, then the student reads
 *     exactly what the mentor can do and accepts the student terms;
 *   - a mentor can NOT touch billing, payouts or charges, delete the shop, or
 *     add or remove people (the API enforces this: auth/mentorGate.ts);
 *   - the student can remove the mentor at any time;
 *   - each pays their own plan; mentoring itself costs nothing.
 *
 * 🔴 THE TERMS WORDING IS A DRAFT FOR ERIC TO APPROVE. Changing either text in
 * a way that changes what anyone agreed to means bumping
 * MENTORSHIP_TERMS_VERSION: the API refuses an accept that names an old
 * version, so nobody can agree to words they were not shown.
 *
 * Pure: no I/O.
 */

/** Bump when the meaning of either terms text changes. */
export const MENTORSHIP_TERMS_VERSION = "2026-12-15";

/** How long a mentor's invite link lasts. */
export const MENTOR_INVITE_TTL_DAYS = 7;

/** Live (unused, unexpired) invite links one mentor may hold at once. */
export const MENTOR_MAX_LIVE_INVITES = 20;

/** What a mentor can do in a student's shop - shown to BOTH before they accept. */
export const MENTOR_CAN: readonly string[] = [
  "See and change the calendar: book, move and cancel appointments",
  "See clients and their visit history",
  "Change services, prices, hours and time off",
  "Edit the public page and booking settings",
  "See insights and reviews",
];

/** What a mentor can NOT do - the API refuses these, whatever the screen shows. */
export const MENTOR_CANNOT: readonly string[] = [
  "Billing or the subscription",
  "Payouts, bank details or payment settings",
  "Charging cards, taking payment, refunds, or no-show and late-cancel fees",
  "Adding or removing people, or other mentors",
  "Disconnecting Acuity, Square or an assistant",
  "Deleting the shop",
];

/** The mentor's agreement, accepted once before they can send invite links. */
export const MENTOR_TERMS: readonly string[] = [
  "When a student accepts, you will be able to see and change their shop on ChairBack, including their calendar and their clients' names, phone numbers and visit history.",
  "You will use that access only to help your student run their business, and you will keep their clients' information private. You won't copy it, contact their clients for your own business, or share it with anyone.",
  "Your student can see the changes you make and can remove you at any time. When they do, your access ends straight away.",
  "Mentoring is free. Your own ChairBack plan stays the same, and your student pays for their own.",
];

/** The student's agreement, accepted on the invite link. */
export const STUDENT_TERMS: readonly string[] = [
  "Your mentor will be able to see and change your shop on ChairBack, including your calendar and your clients' names, phone numbers and visit history.",
  "You are choosing to share this with your mentor. You can see the changes they make and remove them at any time in Mentoring, and their access ends straight away.",
  "Your billing, payouts and money stay yours: your mentor can't charge cards, issue refunds, change payment settings or your plan, add people, or delete your shop.",
];

/** Said by the API (and shown in a toast) when a mentor tries a blocked action. */
export const MENTOR_BLOCKED_MESSAGE =
  "Mentors can't do this. Billing, payments and people stay with the shop owner.";

/** The banner a mentor sees while acting inside a student's shop. */
export function mentorBanner(shopName: string): string {
  return `You're in ${shopName}'s shop as their mentor. Money, billing and people stay theirs.`;
}

/** The invite link a mentor sends. Token is the raw one-time token. */
export function mentorInviteUrl(appBaseUrl: string, token: string): string {
  return `${appBaseUrl.replace(/\/+$/, "")}/mentor/join?token=${encodeURIComponent(token)}`;
}
