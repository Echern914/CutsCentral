/**
 * STUDENT BUSINESS ACCOUNTS - the rules and the words, shared by the API and
 * every screen that shows them.
 *
 * A school on ChairBack (a shop an operator marked as a school partner) can
 * mark a business on its team as a STUDENT business:
 *
 *   enrolled - free while the student is at the school, and its public page
 *              stays hidden: a student cannot take paying clients on their own
 *              before they hold a licence, so nothing can be booked from it;
 *   licensed - the school confirmed the licence. The page can go live, and the
 *              graduate gets GRADUATE_FREE_DAYS of Premium free, after which
 *              they pick a plan like any other business.
 *
 * Pure: no I/O. The one writer is the API's services/studentBusiness.ts.
 */

export const STUDENT_STATUSES = ["enrolled", "licensed"] as const;
export type StudentStatus = (typeof STUDENT_STATUSES)[number];

/** Free Premium a graduate gets from the day the school confirms the licence. */
export const GRADUATE_FREE_DAYS = 90;

/** What the school's owner can do to a member of its team. */
export const STUDENT_ACTIONS = ["enroll", "license", "unenroll"] as const;
export type StudentAction = (typeof STUDENT_ACTIONS)[number];

/** A Shop.studentStatus value this build knows, or null for anything else. */
export function studentStatusOf(raw: unknown): StudentStatus | null {
  return raw === "enrolled" || raw === "licensed" ? raw : null;
}

/** When a graduate's free months end, counted from the licence. */
export function graduateFreeUntil(licensedAt: Date): Date {
  return new Date(licensedAt.getTime() + GRADUATE_FREE_DAYS * 86_400_000);
}

/** Why the page switch is locked for an enrolled student - one sentence, said everywhere. */
export const STUDENT_PAGE_LOCKED =
  "Your page stays private while you're a student. Your school opens it when you're licensed.";

/** Why an enrollment was refused, in the school owner's words. */
export function studentRefusal(code: string | undefined): string {
  switch (code) {
    case "not_school":
      return "Student businesses aren't switched on for your school yet. Contact ChairBack support.";
    case "already_student":
      return "That business is already a student business.";
    case "already_licensed":
      return "That business is already licensed, so it can't be a student business again.";
    case "already_subscribed":
      return "That business already pays for a plan, so it can't be a student business.";
    case "already_free":
      return "That business already has free access from ChairBack.";
    case "not_enrolled":
      return "That business isn't a student business any more.";
    case "not_found":
      return "That was already handled";
    default:
      return "Couldn't save that - try again";
  }
}
