import type { Prisma } from "@chairback/db";
import { graduateFreeUntil, type StudentAction } from "@chairback/config/studentBusiness";

/**
 * STUDENT BUSINESS ACCOUNTS - the only code that writes Shop.studentStatus.
 *
 * A school (Shop.schoolPartner, set by an operator) marks a business on its
 * team as a student business. The rules live in config/studentBusiness.ts;
 * this file is what makes them true in the database:
 *
 *   enroll   - the business becomes free (compAccess held true) and its public
 *              page is hidden and LOCKED hidden (routes/shops.ts refuses to
 *              turn it on), so nothing is booked or sold before a licence;
 *   license  - the school confirms the licence: the lock and the comp end, and
 *              the graduate's free Premium months start on trialEndsAt, which
 *              every access check and the trial reminders already read;
 *   unenroll - "not a student after all", or the business left the team before
 *              a licence: the free access ends and the page is theirs again.
 *
 * 🔴 EVERY WRITE IS A COMPARE-AND-SET on the status it expects. Two taps, or a
 * tap racing the student leaving the team, change the business once: the
 * second matches nothing and is reported as already handled.
 *
 * 🔴 ENROLLING NEVER TOUCHES A BUSINESS THAT IS ALREADY FREE OR PAYING. An
 * operator comp is not the school's to end (licensing would strip it), and a
 * paying business would keep being billed for a page it can no longer show.
 * Both are refused by name, so the enrollment is always the ONLY reason an
 * enrolled business is comped - which is what lets `license` and `unenroll`
 * end the comp without asking who started it.
 */

/** Subscription states in which the business is, or may still be, billed. */
const BILLED_STATUSES = new Set(["active", "trialing", "past_due", "unpaid"]);

export type StudentChange =
  | { ok: true; member: StudentMember; freeUntil: Date | null }
  | { ok: false; error: StudentRefusalCode };

export type StudentRefusalCode =
  | "not_found"
  | "not_school"
  | "already_student"
  | "already_licensed"
  | "already_subscribed"
  | "already_free"
  | "not_enrolled";

export interface StudentMember {
  shopId: string;
  name: string;
  ownerEmail: string;
}

/**
 * Apply one change for the school `teamShopId` to the member on `linkId`.
 * Runs in the caller's transaction (runAsOwner: a team link joins two
 * businesses, so no single shop's row-level scope can read it).
 */
export async function changeStudent(
  tx: Prisma.TransactionClient,
  input: { teamShopId: string; linkId: string; action: StudentAction; now?: Date },
): Promise<StudentChange> {
  const now = input.now ?? new Date();
  // Only an ACTIVE member of THIS school's team. A pending request has been
  // granted nothing yet, and a link to another team is not this owner's.
  const link = await tx.teamLink.findFirst({
    where: { id: input.linkId, teamShopId: input.teamShopId, status: "ACTIVE" },
    select: {
      teamShop: { select: { schoolPartner: true } },
      memberShop: {
        select: {
          id: true,
          name: true,
          compAccess: true,
          subscriptionStatus: true,
          studentStatus: true,
          studentSchoolShopId: true,
          trialEndsAt: true,
          owner: { select: { email: true } },
        },
      },
    },
  });
  if (!link) return { ok: false, error: "not_found" };
  const shop = link.memberShop;
  const member: StudentMember = { shopId: shop.id, name: shop.name, ownerEmail: shop.owner.email };
  const mine = shop.studentSchoolShopId === input.teamShopId;

  if (input.action === "enroll") {
    // Read fresh in the transaction, not from the request's cached shop: an
    // operator switching the school off must stop the next enrollment.
    if (!link.teamShop.schoolPartner) return { ok: false, error: "not_school" };
    if (shop.studentStatus === "enrolled") return { ok: false, error: "already_student" };
    // A graduate is a business of their own: a school can neither hide their
    // live page again nor restart their free months.
    if (shop.studentStatus === "licensed") return { ok: false, error: "already_licensed" };
    if (BILLED_STATUSES.has(shop.subscriptionStatus)) return { ok: false, error: "already_subscribed" };
    if (shop.compAccess) return { ok: false, error: "already_free" };
    const { count } = await tx.shop.updateMany({
      where: {
        id: shop.id,
        compAccess: false,
        subscriptionStatus: shop.subscriptionStatus,
        studentStatus: null,
      },
      data: {
        studentStatus: "enrolled",
        studentSchoolShopId: input.teamShopId,
        studentEnrolledAt: now,
        studentLicensedAt: null,
        compAccess: true,
        publicPageEnabled: false,
      },
    });
    return count === 1 ? { ok: true, member, freeUntil: null } : { ok: false, error: "not_found" };
  }

  // Licensing and un-enrolling act only on THIS school's enrolled student.
  if (shop.studentStatus !== "enrolled" || !mine) return { ok: false, error: "not_enrolled" };
  const stillEnrolledHere = {
    id: shop.id,
    studentStatus: "enrolled",
    studentSchoolShopId: input.teamShopId,
  };

  if (input.action === "license") {
    // The free months never SHORTEN time the business already had.
    const earned = graduateFreeUntil(now);
    const freeUntil =
      shop.trialEndsAt && shop.trialEndsAt.getTime() > earned.getTime() ? shop.trialEndsAt : earned;
    const { count } = await tx.shop.updateMany({
      where: stillEnrolledHere,
      data: {
        studentStatus: "licensed",
        studentLicensedAt: now,
        compAccess: false,
        trialEndsAt: freeUntil,
        // A new free period: its "a week left" and "ends tomorrow" emails are
        // owed again, whatever the first trial already sent.
        trialReminderStage: 0,
        // publicPageEnabled stays as it is: opening is the graduate's own tap.
      },
    });
    return count === 1 ? { ok: true, member, freeUntil } : { ok: false, error: "not_found" };
  }

  const { count } = await tx.shop.updateMany({ where: stillEnrolledHere, data: NOT_A_STUDENT });
  return count === 1 ? { ok: true, member, freeUntil: null } : { ok: false, error: "not_found" };
}

/** What un-enrolling writes: the free access ends, and the page is theirs again. */
const NOT_A_STUDENT = {
  studentStatus: null,
  studentSchoolShopId: null,
  studentEnrolledAt: null,
  compAccess: false,
} as const;

/**
 * A team link just ended (the school removed them, or they left): if the
 * member was an ENROLLED student of that school, the student business ends
 * with it. A licensed graduate keeps everything - the free months are theirs.
 * Returns whether anything changed.
 */
export async function endStudentOnLeave(
  tx: Prisma.TransactionClient,
  linkId: string,
): Promise<boolean> {
  const link = await tx.teamLink.findUnique({
    where: { id: linkId },
    select: { teamShopId: true, memberShopId: true },
  });
  if (!link) return false;
  const { count } = await tx.shop.updateMany({
    where: { id: link.memberShopId, studentStatus: "enrolled", studentSchoolShopId: link.teamShopId },
    data: NOT_A_STUDENT,
  });
  return count === 1;
}
