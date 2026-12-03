"use client";

import { useRef, useState } from "react";
import { studentRefusal, type StudentAction, type StudentStatus } from "@chairback/config/studentBusiness";
import { Dialog } from "@/components/ui/Dialog";
import { useToast } from "@/components/ui/Toast";
import { studentLinkAction } from "./actions";

export interface StudentInfo {
  status: StudentStatus;
  enrolledAt: string | null;
  licensedAt: string | null;
}

const quiet =
  "min-h-[40px] rounded-md border border-subtle px-4 text-xs text-muted transition-colors hover:bg-charcoal-700 hover:text-offwhite disabled:opacity-50";
const primary =
  "min-h-[40px] rounded-md bg-primary px-4 text-xs font-semibold text-on-primary transition-colors hover:bg-primary/90 disabled:opacity-50";

/** What each change is called, what it costs, and what it says when done. */
export function studentPrompt(
  action: StudentAction,
  name: string,
  freeDays: number,
): { title: string; body: string; confirm: string; done: string } {
  switch (action) {
    case "enroll":
      return {
        title: `Make ${name} a student business?`,
        body: "It's free while they're your student. Their public page is hidden and stays hidden, so no one can book them on their own until you confirm their license. We'll email them.",
        confirm: "Make it a student business",
        done: `${name} is a student business`,
      };
    case "license":
      return {
        title: `Confirm ${name} is licensed?`,
        body: `They can open their page and take their own clients. They get ${freeDays} days of Premium free, then pick a plan. This can't be changed back.`,
        confirm: "They're licensed",
        done: `${name} is licensed`,
      };
    case "unenroll":
      return {
        title: `Stop ${name} being a student business?`,
        body: "Their free student access ends now. Their business and everything in it stays theirs, and they pick a plan to keep using ChairBack.",
        confirm: "Not a student",
        done: `${name} is no longer a student business`,
      };
  }
}

/**
 * A SCHOOL'S STUDENT BUSINESSES, per member on the owner's Team page.
 *
 * A school partner marks a member a student business: free, and its public
 * page locked hidden, until the school confirms the license. Every change asks
 * first and says what it costs; the answer - done or refused, and why - shows
 * in the dialog's own footer, then the card re-reads the team from the server.
 */
export function StudentBusiness({
  linkId,
  businessName,
  student,
  canEnroll,
  freeDays,
  onChanged,
}: {
  linkId: string;
  businessName: string;
  student: StudentInfo | null;
  /** The owner's business is a school partner right now. */
  canEnroll: boolean;
  freeDays: number;
  /** Re-read the team: the server says what is true now. */
  onChanged: () => Promise<void> | void;
}) {
  const { toast } = useToast();
  const [asking, setAsking] = useState<StudentAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // A ref, not just `saving`: a second tap can land before the button
  // re-renders as disabled.
  const busy = useRef(false);

  function ask(action: StudentAction) {
    setError(null);
    setAsking(action);
  }

  async function confirm() {
    if (!asking || busy.current) return;
    busy.current = true;
    setSaving(true);
    setError(null);
    const action = asking;
    try {
      const res = await studentLinkAction(linkId, action);
      // Refused or not, show what the server now says.
      await onChanged();
      if (res.ok) {
        setAsking(null);
        toast(studentPrompt(action, businessName, freeDays).done, "success");
      } else {
        setError(studentRefusal(res.error));
      }
    } catch {
      setError(studentRefusal(undefined));
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  const prompt = asking ? studentPrompt(asking, businessName, freeDays) : null;

  return (
    <div className="mt-3 rounded-lg border border-subtle px-3 py-2.5" data-qa="student-business">
      {student?.status === "licensed" ? (
        <p className="text-xs text-emerald-soft">
          ✓ Licensed
          {student.licensedAt ? ` ${new Date(student.licensedAt).toLocaleDateString()}` : ""} - a
          business of their own now
        </p>
      ) : student?.status === "enrolled" ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-xs font-medium text-gold">Student business</p>
            <p className="mt-0.5 text-[11px] text-muted">
              Free while they&apos;re your student. Their page stays hidden until you confirm their
              license.
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap gap-2">
            <button type="button" onClick={() => ask("license")} className={primary}>
              They&apos;re licensed
            </button>
            <button type="button" onClick={() => ask("unenroll")} className={quiet}>
              Not a student
            </button>
          </div>
        </div>
      ) : canEnroll ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="min-w-0 text-[11px] text-muted">
            A student? Their own business is free and private until they&apos;re licensed.
          </p>
          <button type="button" onClick={() => ask("enroll")} className={quiet}>
            Make this a student business
          </button>
        </div>
      ) : null}

      <Dialog
        open={asking !== null}
        onClose={() => {
          if (!busy.current) setAsking(null);
        }}
        title={prompt?.title ?? "Student business"}
        footer={
          <div className="flex flex-col gap-2">
            {error && (
              <p className="text-xs text-danger-soft" role="alert">
                {error}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <button type="button" disabled={saving} onClick={() => setAsking(null)} className={quiet}>
                Cancel
              </button>
              <button type="button" disabled={saving} onClick={() => void confirm()} className={primary}>
                {saving ? "Saving…" : prompt?.confirm}
              </button>
            </div>
          </div>
        }
      >
        <p className="text-sm text-muted">{prompt?.body}</p>
      </Dialog>
    </div>
  );
}
