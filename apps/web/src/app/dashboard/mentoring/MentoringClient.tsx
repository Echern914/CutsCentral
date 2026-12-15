"use client";

import { useState, useTransition } from "react";
import { Card, CardHeader } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { FormError } from "@/components/ui/FormError";
import { useToast } from "@/components/ui/Toast";
import { switchShopAction } from "../actions";
import {
  acceptMentorTermsAction,
  createMentorInviteAction,
  removeMentorAction,
  revokeMentorInviteAction,
  stopMentoringAction,
} from "./actions";

export interface MentorSide {
  termsVersion: string;
  termsAccepted: boolean;
  terms: string[];
  can: string[];
  cannot: string[];
  invites: { id: string; createdAt: string; expiresAt: string }[];
  students: { shopId: string; name: string; since: string }[];
}

export interface StudentSide {
  mentors: { id: string; name: string; email: string; since: string }[];
}

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });

/** A button that asks once more before doing something you can't undo. */
function ConfirmButton({ label, confirm, onConfirm, disabled }: {
  label: string;
  confirm: string;
  onConfirm: () => void;
  disabled?: boolean;
}) {
  const [asking, setAsking] = useState(false);
  return (
    <Button
      variant="secondary"
      disabled={disabled}
      onClick={() => {
        if (asking) {
          setAsking(false);
          onConfirm();
        } else setAsking(true);
      }}
      onBlur={() => setAsking(false)}
    >
      {asking ? confirm : label}
    </Button>
  );
}

function List({ title, items, tone }: { title: string; items: string[]; tone: "can" | "cannot" }) {
  return (
    <div>
      <p className="text-xs font-semibold uppercase tracking-wide text-muted">{title}</p>
      <ul className="mt-1.5 space-y-1 text-sm">
        {items.map((t) => (
          <li key={t} className="flex gap-2">
            <span aria-hidden className={tone === "can" ? "text-gold" : "text-danger-soft"}>
              {tone === "can" ? "✓" : "✕"}
            </span>
            <span className="min-w-0">{t}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function MentoringClient({
  mentor,
  student,
  canInvite,
}: {
  mentor: MentorSide;
  /** Null when the viewer isn't this shop's owner (only an owner manages its mentors). */
  student: StudentSide | null;
  /** False while acting in someone else's shop: links are made from your own. */
  canInvite: boolean;
}) {
  const { toast } = useToast();
  const [pending, start] = useTransition();
  const [agreed, setAgreed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);

  const run = (work: () => Promise<{ ok: boolean; error?: string }>, done?: string) => {
    setError(null);
    start(async () => {
      const res = await work();
      if (!res.ok) setError(res.error ?? "Something went wrong. Try again.");
      else if (done) toast(done, "success");
    });
  };

  return (
    <div className="space-y-6">
      {student ? (
        <Card>
          <CardHeader title="Your mentors" subtitle="People you've let into your shop to help you." />
          <div className="space-y-4 px-5 py-4">
            {student.mentors.length === 0 ? (
              <p className="text-sm text-muted">
                No mentor yet. When a mentor sends you a link, open it while you&apos;re signed in to your shop.
              </p>
            ) : (
              <ul className="space-y-3" aria-label="Your mentors">
                {student.mentors.map((m) => (
                  <li key={m.id} className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold">{m.name}</p>
                      <p className="truncate text-xs text-muted">
                        {m.email} · since {day(m.since)}
                      </p>
                    </div>
                    <ConfirmButton
                      label="Remove mentor"
                      confirm={`Tap again to remove ${m.name}`}
                      disabled={pending}
                      onConfirm={() => run(() => removeMentorAction(m.id), `${m.name} no longer has access`)}
                    />
                  </li>
                ))}
              </ul>
            )}
            <p className="text-xs text-muted">Removing a mentor ends their access straight away.</p>
          </div>
        </Card>
      ) : null}

      <Card>
        <CardHeader title="Mentor students" subtitle="Help a student run their shop, with their permission." />
        <div className="space-y-5 px-5 py-4">
          {!mentor.termsAccepted ? (
            <section aria-label="Mentor terms" className="space-y-4">
              <p className="text-sm">
                A student you mentor can let you into their shop to see it and make changes. First, read and accept
                the mentor terms.
              </p>
              <ol className="list-decimal space-y-2 pl-5 text-sm">
                {mentor.terms.map((t) => (
                  <li key={t}>{t}</li>
                ))}
              </ol>
              <div className="grid gap-4 sm:grid-cols-2">
                <List title="You can" items={mentor.can} tone="can" />
                <List title="You can't" items={mentor.cannot} tone="cannot" />
              </div>
              <label className="flex min-h-[44px] items-center gap-3 text-sm">
                <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="h-5 w-5" />
                I agree to the mentor terms
              </label>
              <Button
                disabled={!agreed || pending}
                onClick={() => run(() => acceptMentorTermsAction(mentor.termsVersion), "You can invite students now")}
              >
                Accept and continue
              </Button>
            </section>
          ) : (
            <>
              <section aria-label="Invite a student" className="space-y-3">
                <p className="text-sm">
                  Make a link and send it to one student. They read exactly what you&apos;ll be able to do, and you&apos;re
                  in once they accept. Each link works once, for 7 days.
                </p>
                {canInvite ? (
                  <Button
                    disabled={pending}
                    onClick={() =>
                      run(async () => {
                        const res = await createMentorInviteAction();
                        if (res.ok && res.url) setLink(res.url);
                        return res;
                      })
                    }
                  >
                    Make an invite link
                  </Button>
                ) : (
                  <p className="text-sm text-muted">Switch to your own shop to make an invite link.</p>
                )}
                {link ? (
                  <div className="space-y-2 rounded-xl border border-subtle p-3">
                    <p className="break-all text-sm" data-qa="mentor-invite-link">
                      {link}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        variant="secondary"
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText(link);
                            toast("Link copied", "success");
                          } catch {
                            toast("Couldn't copy - press and hold the link to copy it");
                          }
                        }}
                      >
                        Copy link
                      </Button>
                      {typeof navigator !== "undefined" && "share" in navigator ? (
                        <Button
                          variant="secondary"
                          onClick={() => {
                            void navigator.share({ text: "I'd like to mentor you on ChairBack:", url: link }).catch(() => {});
                          }}
                        >
                          Share
                        </Button>
                      ) : null}
                    </div>
                    <p className="text-xs text-muted">This link won&apos;t be shown again. Make a new one any time.</p>
                  </div>
                ) : null}
                {mentor.invites.length > 0 ? (
                  <ul className="space-y-2" aria-label="Unused links">
                    {mentor.invites.map((i) => (
                      <li key={i.id} className="flex items-center justify-between gap-3 text-sm">
                        <span className="text-muted">
                          Link made {day(i.createdAt)} · works until {day(i.expiresAt)}
                        </span>
                        <Button
                          variant="secondary"
                          disabled={pending}
                          onClick={() => run(() => revokeMentorInviteAction(i.id), "Link cancelled")}
                        >
                          Cancel link
                        </Button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </section>

              <section aria-label="Your students" className="space-y-3">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted">Your students</p>
                {mentor.students.length === 0 ? (
                  <p className="text-sm text-muted">No students yet.</p>
                ) : (
                  <ul className="space-y-3">
                    {mentor.students.map((s) => (
                      <li key={s.shopId} className="flex flex-wrap items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold">{s.name}</p>
                          <p className="text-xs text-muted">since {day(s.since)}</p>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <Button variant="secondary" disabled={pending} onClick={() => start(() => switchShopAction(s.shopId))}>
                            Open their shop
                          </Button>
                          <ConfirmButton
                            label="Stop mentoring"
                            confirm="Tap again to stop"
                            disabled={pending}
                            onConfirm={() => run(() => stopMentoringAction(s.shopId), `You've stopped mentoring ${s.name}`)}
                          />
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </>
          )}
          <FormError>{error}</FormError>
        </div>
      </Card>
    </div>
  );
}
