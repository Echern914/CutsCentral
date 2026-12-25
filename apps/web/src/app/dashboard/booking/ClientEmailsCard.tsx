"use client";

import { useEffect, useRef, useState, type MutableRefObject } from "react";
import {
  DEFAULT_CLIENT_EMAILS,
  EMAIL_MESSAGE_MAX,
  EMAIL_SUBJECT_MAX,
  EMAIL_TOKENS,
  normalizeEmailMessage,
  normalizeEmailSubject,
  unknownEmailTokens,
  type ClientEmailKind,
} from "@chairback/config/clientEmails";
import { Card, CardHeader } from "@/components/ui/Card";
import { Segmented } from "@/components/ui/Segmented";
import { useLeaveGuard } from "@/lib/useLeaveGuard";
import { previewClientEmailAction, saveClientEmailsAction, type ClientEmailSettings } from "./actions";

type Toast = (msg: string, kind?: "success" | "error") => void;
type Field = "subject" | "message";
type Wording = Record<ClientEmailKind, Record<Field, string>>;

/**
 * EMAILS TO CLIENTS - the shop's own subject and message on the confirmation
 * and the reminder, and whether they show the price. A barber: "we need a way
 * for people to customize the email, similar to Acuity".
 *
 * The boxes open holding what is sent TODAY - ours until they change it - so
 * there is wording to edit rather than an empty box to fill. Text that matches
 * ours (or an emptied box) is saved as "ours", so a later improvement to our
 * wording still reaches a shop that never really changed it.
 *
 * The preview is the real email from the API, not a drawing of it.
 */

const field =
  "min-h-[44px] w-full rounded-xl border border-subtle-strong bg-charcoal-800 px-3 py-2 text-sm text-offwhite placeholder:text-muted focus:border-gold/50";
const label = "mt-4 block text-xs font-medium uppercase tracking-[0.14em] text-muted";

/** Asked before anything that would throw unsaved wording away. */
export const EMAILS_LEAVE_MESSAGE = "You have unsaved email changes. Leave and lose them?";

/** Settle time before the preview asks the API again while they type. */
const PREVIEW_WAIT_MS = 500;

function shown(s: ClientEmailSettings): Wording {
  return {
    confirmation: {
      subject: s.confirmEmailSubject ?? DEFAULT_CLIENT_EMAILS.confirmation.subject,
      message: s.confirmEmailMessage ?? DEFAULT_CLIENT_EMAILS.confirmation.message,
    },
    reminder: {
      subject: s.reminderEmailSubject ?? DEFAULT_CLIENT_EMAILS.reminder.subject,
      message: s.reminderEmailMessage ?? DEFAULT_CLIENT_EMAILS.reminder.message,
    },
  };
}

/** What gets saved for one box: null when it is blank or word for word ours. */
function stored(kind: ClientEmailKind, which: Field, text: string): string | null {
  const clean = which === "subject" ? normalizeEmailSubject(text) : normalizeEmailMessage(text);
  return clean === DEFAULT_CLIENT_EMAILS[kind][which] ? null : clean;
}

function toSettings(w: Wording, emailShowPrice: boolean): ClientEmailSettings {
  return {
    confirmEmailSubject: stored("confirmation", "subject", w.confirmation.subject),
    confirmEmailMessage: stored("confirmation", "message", w.confirmation.message),
    reminderEmailSubject: stored("reminder", "subject", w.reminder.subject),
    reminderEmailMessage: stored("reminder", "message", w.reminder.message),
    emailShowPrice,
  };
}

export function ClientEmailsCard({
  initial,
  toast,
  calendar = "here",
  unsavedRef,
}: {
  initial: ClientEmailSettings;
  toast: Toast;
  /**
   * Where the shop's bookings live. "elsewhere" = Acuity or Square, which send
   * their own confirmation: the reminder is the only email of ours those
   * clients get, so it is the only one offered here. "both" = booked here,
   * with an Acuity or Square calendar synced in as well.
   */
  calendar?: "here" | "both" | "elsewhere";
  /** Lets the page ask before a tab switch unmounts this card with a draft in it. */
  unsavedRef?: MutableRefObject<(() => { dirty: boolean; saving: boolean }) | null>;
}) {
  const remindersOnly = calendar === "elsewhere";
  const [kind, setKind] = useState<ClientEmailKind>(remindersOnly ? "reminder" : "confirmation");
  const [wording, setWording] = useState<Wording>(() => shown(initial));
  const [showPrice, setShowPrice] = useState(initial.emailShowPrice);
  const [saved, setSaved] = useState<ClientEmailSettings>(initial);
  // Our own flag: useTransition's pending does not span the await (React 18).
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<"saved" | "failed" | null>(null);

  const [previewOpen, setPreviewOpen] = useState(false);
  const [preview, setPreview] = useState<{ subject: string; html: string } | null>(null);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [frameHeight, setFrameHeight] = useState(480);
  const previewRun = useRef(0);

  // Where a tapped "First name" goes: the box and caret they were last in.
  // Null until they have been in one - an untouched box reports its caret at
  // the very START, which would open the email with "{day}Hi ...".
  const lastField = useRef<Field | null>(null);
  // Counts every edit, so a save can tell whether they kept typing meanwhile.
  const edits = useRef(0);
  const subjectRef = useRef<HTMLInputElement>(null);
  const messageRef = useRef<HTMLTextAreaElement>(null);

  const { subject, message } = wording[kind];
  const next = toSettings(wording, showPrice);
  const changed = Object.fromEntries(
    Object.entries(next).filter(([k, v]) => v !== saved[k as keyof ClientEmailSettings]),
  ) as Partial<ClientEmailSettings>;
  const dirty = Object.keys(changed).length > 0;
  const custom = stored(kind, "subject", subject) !== null || stored(kind, "message", message) !== null;
  // Checked in BOTH emails: Save sends both, and a bad word in the one that
  // isn't open would otherwise be refused with nothing on screen to explain it.
  const badIn = (k: ClientEmailKind) => unknownEmailTokens(`${wording[k].subject}\n${wording[k].message}`);
  const badHere = badIn(kind);
  const other: ClientEmailKind = kind === "confirmation" ? "reminder" : "confirmation";
  const badThere = badIn(other);

  const live = useRef({ dirty, saving });
  live.current = { dirty, saving };
  useEffect(() => {
    if (!unsavedRef) return;
    unsavedRef.current = () => live.current;
    return () => {
      unsavedRef.current = null;
    };
  }, [unsavedRef]);
  useLeaveGuard(dirty, EMAILS_LEAVE_MESSAGE);

  function edited() {
    edits.current += 1;
    setStatus(null);
  }

  function write(which: Field, value: string) {
    setWording((w) => ({ ...w, [kind]: { ...w[kind], [which]: value } }));
    edited();
  }

  function insert(token: string) {
    const untouched = lastField.current === null;
    const which = lastField.current ?? "message";
    const el = which === "subject" ? subjectRef.current : messageRef.current;
    const text = wording[kind][which];
    const from = untouched ? text.length : (el?.selectionStart ?? text.length);
    const to = untouched ? text.length : (el?.selectionEnd ?? text.length);
    // Tacked onto the end of a sentence, it needs a space before it.
    const add = untouched && /\S$/.test(text) ? ` ${token}` : token;
    const value = text.slice(0, from) + add + text.slice(to);
    if (value.length > (which === "subject" ? EMAIL_SUBJECT_MAX : EMAIL_MESSAGE_MAX)) return;
    write(which, value);
    // After React has put the new text in the box, or the caret jumps to its end.
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(from + add.length, from + add.length);
    });
  }

  useEffect(() => {
    if (!previewOpen) return;
    const run = ++previewRun.current;
    const t = setTimeout(async () => {
      const r = await previewClientEmailAction({
        kind,
        subject: stored(kind, "subject", subject),
        message: stored(kind, "message", message),
        showPrice,
        // With no signal the call itself throws; after a deploy it can come back empty.
      }).catch(() => null);
      // A slower, older answer must not replace a newer one.
      if (run !== previewRun.current) return;
      setPreviewFailed(!r);
      if (r) setPreview(r);
    }, PREVIEW_WAIT_MS);
    return () => clearTimeout(t);
  }, [previewOpen, kind, subject, message, showPrice]);

  async function save() {
    if (saving) return;
    setSaving(true);
    setStatus(null);
    const before = wording;
    const cleaned = shown(next);
    const at = edits.current;
    // Only what they changed: a page left open since before someone else's save
    // would otherwise put the old wording back. With no signal the call throws.
    const r = await saveClientEmailsAction(changed).catch(() => null);
    setSaving(false);
    if (!r?.ok) {
      setStatus("failed");
      toast("Couldn't save your emails.", "error");
      return;
    }
    setSaved((s) => ({ ...s, ...changed }));
    // Show each box as it was saved - unless they typed in it meanwhile.
    const settle = (now: Wording, k: ClientEmailKind) => ({
      subject: now[k].subject === before[k].subject ? cleaned[k].subject : now[k].subject,
      message: now[k].message === before[k].message ? cleaned[k].message : now[k].message,
    });
    setWording((now) => ({ confirmation: settle(now, "confirmation"), reminder: settle(now, "reminder") }));
    if (edits.current === at) setStatus("saved");
    toast("Emails saved.", "success");
  }

  return (
    <Card id="client-emails" className="p-5">
      <CardHeader
        title="Emails to clients"
        subtitle={
          remindersOnly
            ? "Put the reminder email in your own words. The service and the time are always added underneath. The booking confirmation comes from Acuity or Square."
            : "Put the confirmation and reminder emails in your own words. The service, time, price, address and the button to move or cancel are always added underneath."
        }
      />

      {!remindersOnly && (
        <Segmented
          className="mt-4"
          size="comfortable"
          ariaLabel="Which email"
          options={[
            { key: "confirmation", label: "Confirmation" },
            { key: "reminder", label: "Reminder" },
          ]}
          value={kind}
          onChange={(k) => {
            setKind(k);
            // The caret was in the OTHER email's box.
            lastField.current = null;
          }}
        />
      )}

      <label className={label} htmlFor="client-email-subject">
        Subject
      </label>
      <input
        ref={subjectRef}
        id="client-email-subject"
        className={`${field} mt-1.5`}
        value={subject}
        maxLength={EMAIL_SUBJECT_MAX}
        onFocus={() => (lastField.current = "subject")}
        onChange={(e) => write("subject", e.target.value)}
      />

      <label className={label} htmlFor="client-email-message">
        Message
      </label>
      <textarea
        ref={messageRef}
        id="client-email-message"
        // By rows, not a second min-h: `field` already has one, and it wins.
        rows={5}
        className={`${field} mt-1.5 resize-y`}
        value={message}
        maxLength={EMAIL_MESSAGE_MAX}
        onFocus={() => (lastField.current = "message")}
        onChange={(e) => write("message", e.target.value)}
      />
      <p className="mt-1 text-right text-xs text-muted">
        {message.length}/{EMAIL_MESSAGE_MAX}
      </p>

      <p className="mt-1 text-xs text-muted">Tap to add. We fill these in for each client:</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {EMAIL_TOKENS.map((t) => (
          <button
            key={t.token}
            type="button"
            // Keep the box focused, so the caret is still where they left it.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => insert(t.token)}
            className="min-h-11 rounded-xl border border-subtle-strong px-3 text-sm text-offwhite transition-colors hover:bg-offwhite/[0.06]"
          >
            {t.label}
          </button>
        ))}
      </div>

      {badHere.length > 0 && (
        <p role="alert" className="mt-3 text-sm text-danger-soft">
          We can&apos;t fill in {badHere.join(", ")}. Clients would see it exactly like that. Use the buttons above
          instead.
        </p>
      )}
      {badHere.length === 0 && badThere.length > 0 && (
        <p role="alert" className="mt-3 text-sm text-danger-soft">
          Your {other} email has {badThere.join(", ")}, which we can&apos;t fill in. Fix it there before saving.
        </p>
      )}

      {custom && (
        <button
          type="button"
          onClick={() => {
            setWording((w) => ({ ...w, [kind]: { ...DEFAULT_CLIENT_EMAILS[kind] } }));
            lastField.current = null;
            edited();
          }}
          className="mt-3 min-h-11 text-sm text-muted underline underline-offset-2 transition-colors hover:text-offwhite"
        >
          Go back to the standard wording
        </button>
      )}

      {!remindersOnly && (
        <label className="mt-4 flex min-h-11 cursor-pointer items-start gap-3 border-t border-subtle pt-4">
          <input
            type="checkbox"
            className="mt-0.5 h-5 w-5 shrink-0 accent-gold"
            checked={showPrice}
            onChange={(e) => {
              setShowPrice(e.target.checked);
              edited();
            }}
          />
          <span className="min-w-0">
            <span className="block text-sm text-offwhite">Show the price</span>
            <span className="block text-xs text-muted">
              On both emails: what they booked at, any extras, and anything they already paid.
            </span>
          </span>
        </label>
      )}

      {!remindersOnly && (
        <p className="mt-3 text-xs text-muted">
          When you move a booking, the email always says the time changed, in our words.
          {calendar === "both" &&
            " Bookings made in Acuity or Square get your reminder message with just the service and the time."}
        </p>
      )}

      <button
        type="button"
        aria-expanded={previewOpen}
        aria-controls="client-email-preview"
        onClick={() => setPreviewOpen((o) => !o)}
        className="mt-3 min-h-11 w-full rounded-xl border border-subtle-strong px-5 py-2.5 text-sm font-semibold text-offwhite transition-colors hover:bg-offwhite/[0.06] sm:w-auto"
      >
        {previewOpen ? "Hide preview" : "Preview"}
      </button>
      {previewOpen && (
        <div id="client-email-preview" className="mt-3 min-w-0">
          {previewFailed ? (
            <p role="alert" className="text-sm text-danger-soft">
              Couldn&apos;t load the preview. Check your connection and try again.
            </p>
          ) : preview ? (
            <>
              <p className="text-xs text-muted">With a made-up client:</p>
              <p data-testid="client-email-preview-subject" className="mt-1 text-sm font-semibold text-offwhite [overflow-wrap:anywhere]">
                {preview.subject}
              </p>
              {/* sandbox without allow-scripts: nothing in the email can run.
                  allow-same-origin only so we can read its height. Taps are
                  off: the made-up booking's links lead nowhere. */}
              <iframe
                title="Email preview"
                sandbox="allow-same-origin"
                srcDoc={preview.html}
                tabIndex={-1}
                onLoad={(e) => {
                  const h = e.currentTarget.contentDocument?.documentElement.scrollHeight;
                  if (h) setFrameHeight(h);
                }}
                style={{ height: frameHeight }}
                className="pointer-events-none mt-2 w-full rounded-xl border border-subtle bg-white"
              />
            </>
          ) : (
            <p className="text-sm text-muted">Loading the preview…</p>
          )}
        </div>
      )}

      {status && (
        <p role="status" className={`mt-4 text-sm ${status === "saved" ? "text-emerald-soft" : "text-danger-soft"}`}>
          {status === "saved"
            ? "Saved. Emails sent from now on use this."
            : "Couldn't save. Check your connection and try again."}
        </p>
      )}
      <div className="mt-4">
        <button
          type="button"
          onClick={() => void save()}
          disabled={!dirty || saving || badHere.length > 0 || badThere.length > 0}
          className="min-h-11 w-full rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-on-primary disabled:opacity-50 sm:w-auto"
        >
          {saving ? "Saving…" : "Save emails"}
        </button>
      </div>
    </Card>
  );
}
