"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { FormError } from "@/components/ui/FormError";
import { acceptMentorAction } from "@/app/dashboard/mentoring/actions";

/**
 * What the student reads, and accepts, before a mentor gets into their shop.
 * Every line comes from @chairback/config/mentorship via the API, so this
 * screen can't promise anything the API doesn't enforce.
 */
export function MentorJoinClient({
  token,
  mentorName,
  shopName,
  termsVersion,
  terms,
  can,
  cannot,
}: {
  token: string;
  mentorName: string;
  shopName: string;
  termsVersion: string;
  terms: string[];
  can: string[];
  cannot: string[];
}) {
  const router = useRouter();
  const [agreed, setAgreed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [pending, start] = useTransition();

  if (done) {
    return (
      <div className="space-y-4 rounded-2xl border border-subtle p-6">
        <h1 className="font-display text-2xl">{mentorName} is now your mentor</h1>
        <p className="text-sm text-muted">
          You can see what they change, and remove them any time, in Mentoring.
        </p>
        <Button onClick={() => router.push("/dashboard/mentoring")}>Go to Mentoring</Button>
      </div>
    );
  }

  return (
    <div className="space-y-5 rounded-2xl border border-subtle p-6">
      <div>
        <h1 className="font-display text-2xl">{mentorName} wants to mentor you</h1>
        <p className="mt-1 text-sm text-muted">
          If you accept, {mentorName} can work in <strong className="text-offwhite">{shopName}</strong> on ChairBack.
        </p>
      </div>
      <div className="space-y-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-muted">{mentorName} can</p>
          <ul className="mt-1.5 space-y-1 text-sm" aria-label="Your mentor can">
            {can.map((t) => (
              <li key={t} className="flex gap-2">
                <span aria-hidden className="text-gold">✓</span>
                <span className="min-w-0">{t}</span>
              </li>
            ))}
          </ul>
        </div>
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-muted">{mentorName} can&apos;t</p>
          <ul className="mt-1.5 space-y-1 text-sm" aria-label="Your mentor can't">
            {cannot.map((t) => (
              <li key={t} className="flex gap-2">
                <span aria-hidden className="text-danger-soft">✕</span>
                <span className="min-w-0">{t}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
      <ol className="list-decimal space-y-2 pl-5 text-sm">
        {terms.map((t) => (
          <li key={t}>{t}</li>
        ))}
      </ol>
      <label className="flex min-h-[44px] items-center gap-3 text-sm">
        <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="h-5 w-5" />
        I agree, and I want {mentorName} as my mentor
      </label>
      <FormError>{error}</FormError>
      <Button
        className="w-full"
        disabled={!agreed || pending}
        onClick={() => {
          setError(null);
          start(async () => {
            const res = await acceptMentorAction(token, termsVersion);
            if (res.ok) setDone(true);
            else setError(res.error ?? "Couldn't accept. Try again.");
          });
        }}
      >
        {pending ? "Accepting…" : "Accept mentor"}
      </Button>
      <p className="text-xs text-muted">Not now? Just close this page. Nothing changes until you accept.</p>
    </div>
  );
}
