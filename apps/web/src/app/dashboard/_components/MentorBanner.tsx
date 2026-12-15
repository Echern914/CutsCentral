import Link from "next/link";
import { mentorBanner } from "@chairback/config/mentorship";

/**
 * Shown on EVERY dashboard page while a mentor is acting inside a student's
 * shop (me.shopMentor), so they never mistake it for their own: whatever
 * they change, they change for the student. Money, billing and people are
 * refused by the API (auth/mentorGate.ts) whatever the screen offers.
 */
export function MentorBanner({ shopName }: { shopName: string }) {
  return (
    <div className="px-4">
      <div
        role="region"
        aria-label="Mentor view"
        data-qa="mentor-banner"
        className="mx-auto mt-3 flex w-full max-w-6xl flex-col gap-2 rounded-2xl border border-gold/40 bg-gold/10 px-4 py-2.5 text-xs sm:flex-row sm:items-center sm:justify-between"
      >
        <p className="min-w-0 text-gold">{mentorBanner(shopName)}</p>
        <Link
          href="/dashboard/mentoring"
          className="inline-flex min-h-[44px] shrink-0 items-center text-offwhite underline-offset-4 hover:underline"
        >
          Mentoring
        </Link>
      </div>
    </div>
  );
}
