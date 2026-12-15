import type { Metadata } from "next";
import { apiGet } from "@/lib/api";
import { getMe } from "@/lib/me";
import { MentoringClient, type MentorSide, type StudentSide } from "./MentoringClient";

export const metadata: Metadata = { title: "Mentoring" };

/**
 * MENTORING (Eric, 2026-12-15). Two halves on one page:
 *   - "Your mentors": the shop OWNER sees who they've let in and removes them
 *     (the API answers 403 to anyone else, and the card isn't shown);
 *   - "Mentor students": the person's own mentor terms, invite links and
 *     students. Links are made from your own shop, so not while acting in a
 *     student's or a team's shop.
 */
export default async function MentoringPage() {
  const [me, mentorRes, studentRes] = await Promise.all([
    getMe(),
    apiGet<MentorSide>("/api/mentorship/me"),
    apiGet<StudentSide>("/api/mentorship/mentors"),
  ]);

  if (!mentorRes.ok || !mentorRes.data) {
    return (
      <main className="mx-auto w-full max-w-3xl px-5 py-8">
        <h1 className="font-display text-2xl">Mentoring</h1>
        <p className="mt-3 text-sm text-muted">Couldn&apos;t load mentoring right now. Refresh to try again.</p>
      </main>
    );
  }

  const owner = me.data?.shopRole === "OWNER" || me.data?.shopRole == null;
  return (
    <main className="mx-auto w-full max-w-3xl px-5 py-8">
      <h1 className="font-display text-2xl">Mentoring</h1>
      <p className="mt-1 text-sm text-muted">
        Mentors help students run their shops. A mentor gets in only when the student accepts, and the student can remove
        them any time. Mentoring is free.
      </p>
      <div className="mt-6">
        <MentoringClient
          mentor={mentorRes.data}
          student={studentRes.ok ? studentRes.data : null}
          canInvite={owner && !me.data?.shopMentor}
        />
      </div>
    </main>
  );
}
