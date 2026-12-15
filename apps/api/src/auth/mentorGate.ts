import type { Request } from "express";

/**
 * WHAT A MENTOR SEAT IS REFUSED - one function, run by requireShop on every
 * request a mentor makes inside a student's shop.
 *
 * A mentor seat (ShopMember.mentorSince) acts as MANAGER, so every owner-only
 * route (billing, integrations, the team, deleting the shop) is already closed
 * to it by requireOwner. This closes the rest of Eric's list (2026-12-15):
 * money a manager CAN normally move - checkout, charging a card, cash, Tap to
 * Pay, refunds, no-show and late-cancel fees, recorded tips, payment settings
 * and payouts - plus people and billing again, belt and braces.
 *
 * 🔴 READS ARE NOT BLOCKED. A mentor monitors: they may SEE payments and the
 * calendar. Only a write (anything but GET/HEAD/OPTIONS) is checked.
 *
 * 🔴 A NEW MONEY ROUTE MUST BE CLASSIFIED. mentorGate.test.ts lists every
 * mutating route whose path looks like money or people, and fails until each
 * one is either blocked here or allowed there with a reason.
 */

/** Whole areas a mentor may never write to. Matched against the path, no query. */
const BLOCKED_PREFIXES: readonly string[] = [
  "/api/checkout/", // take payment after the cut, charge a card, cash, Tap to Pay, refund
  "/api/payments/", // payment settings, Stripe payouts, card reader
  "/api/billing/", // the student's plan
  "/api/team/", // people (owner-only already)
  "/api/teams/", // team links: which businesses this one is linked to
  "/api/mentorship/mentors/", // removing a student's OTHER mentors
  "/api/affiliate/", // the shop's affiliate payouts
  "/api/partner/", // partner cash-outs
  "/api/onboarding/team/", // adding people during setup
  "/api/acuity/oauth/", // disconnecting the student's Acuity calendar
  "/api/square/oauth/", // disconnecting the student's Square import
  "/api/mcp/connections/", // the student's assistant connections
];

/** Single appointment actions that charge, refund or record money. */
const BLOCKED_APPOINTMENT_ACTIONS =
  /^\/api\/booking\/appointments\/[^/]+\/(checkout|terminal-intent|no-show|undo-no-show|card-fee|deposit-refund|tip-refund|recorded-tip)$/;

const CANCEL = /^\/api\/booking\/appointments\/[^/]+\/cancel$/;

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** The path a request names, without its query string. */
function pathOf(originalUrl: string): string {
  const q = originalUrl.indexOf("?");
  return (q === -1 ? originalUrl : originalUrl.slice(0, q)).replace(/\/+$/, "") + "/";
}

/**
 * True when a mentor seat must be refused this request. Pure on the parts of
 * the request it reads, so the coverage test can ask it about any path.
 */
export function isMentorBlocked(req: Pick<Request, "method" | "originalUrl" | "body">): boolean {
  if (READ_METHODS.has(req.method.toUpperCase())) return false;
  const withSlash = pathOf(req.originalUrl);
  const path = withSlash.slice(0, -1);
  if (BLOCKED_PREFIXES.some((p) => withSlash.startsWith(p))) return true;
  if (BLOCKED_APPOINTMENT_ACTIONS.test(path)) return true;
  // Cancelling is calendar work and stays open - but "the client cancelled
  // late, charge the fee" is a charge.
  if (CANCEL.test(path) && (req.body as { lateCancelFee?: unknown } | undefined)?.lateCancelFee === true) {
    return true;
  }
  return false;
}
