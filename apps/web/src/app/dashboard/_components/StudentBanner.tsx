import Link from "next/link";
import { STUDENT_PAGE_LOCKED } from "@chairback/config/studentBusiness";

/**
 * Shown on the dashboard home of a STUDENT business, in place of the hidden
 * page banner: that one offers "Turn it back on", which the API refuses while
 * the school hasn't confirmed the license. This says what is true instead -
 * the account is free, the page is private, and who opens it.
 */
export function StudentBanner() {
  return (
    <div
      role="region"
      aria-label="Student business"
      data-qa="student-banner"
      className="mb-6 flex flex-col gap-3 rounded-2xl border border-gold/40 bg-gold/5 px-5 py-4 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="min-w-0">
        <p className="text-sm font-semibold text-gold">Student business - free while you&apos;re in school</p>
        <p className="mt-0.5 text-xs text-muted">
          {STUDENT_PAGE_LOCKED} Until then, set everything up so you&apos;re ready on day one.
        </p>
      </div>
      <Link
        href="/dashboard/site"
        className="inline-flex min-h-[44px] shrink-0 items-center rounded-xl border border-subtle px-5 text-sm text-offwhite transition-colors duration-150 ease-out hover:bg-charcoal-700"
      >
        Build your page
      </Link>
    </div>
  );
}
