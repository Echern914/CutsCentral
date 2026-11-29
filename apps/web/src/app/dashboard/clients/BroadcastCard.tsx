"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { LOYALTY_TIERS, LOYALTY_TIER_KEYS } from "@chairback/config/constants";
import { describeTierAudience } from "@chairback/config/tierRules";
import { Card, CardHeader } from "@/components/ui/Card";
import { LoadFailed } from "@/components/ui/LoadFailed";
import { Segmented } from "@/components/ui/Segmented";
import { loadAction, type LoadFailure } from "@/lib/loadAction";
import { useToast } from "@/components/ui/Toast";
import { useVocab } from "@/components/VocabProvider";
import { cn } from "@/lib/cn";
import {
  broadcastServiceOptionsAction,
  changeHiddenServicesAction,
  listBroadcastsAction,
  previewBroadcastAction,
  removeBroadcastAction,
  sendBroadcastAction,
  type BroadcastChannel,
  type BroadcastPreview,
  type BroadcastRow,
  type LoyaltyTierKey,
  type ServiceOption,
  type SinceDays,
} from "./broadcastActions";

/**
 * ONE MESSAGE TO MANY CLIENTS.
 *
 * 🔴 THE NUMBER IS THE POINT. Before anything is sent, this says exactly how
 * many people will receive it out of how many were considered, and names every
 * exclusion - "1,900 have no email address" is a fact the barber can act on,
 * where a blast that quietly reaches a third of who he pictured is how a shop
 * concludes the feature is broken.
 *
 * 🔴 AND THE SECOND NUMBER IS THE POINT TOO. Pressing send does not deliver
 * anything: it freezes the audience and queues it. So this says "Queued for
 * 412" and then SHOWS THE PROGRESS, rather than claiming "they'll get it in a
 * minute or two" - which was a promise about the future dressed as a receipt,
 * and which a barber watching nothing happen would answer by pressing send
 * again.
 *
 * 🔴 TWO CHANNELS, AND THE COST IS SAID OUT LOUD. App notifications are free
 * and unmetered. Email is metered because it costs money, and the remaining
 * allowance is on screen BEFORE the send rather than in a refusal afterwards.
 * There is deliberately no SMS option: a text to a whole client book would
 * empty a month's texting allowance in one tap.
 *
 * 🔴 THE MESSAGE COMES FIRST, AND THE SERVICE LIST IS SHORT. A shop that moved
 * over from another booking system can carry seventy service names, some of
 * them three lines long. Listed in full above the message box they pushed the
 * box and Send several screens down a phone. So the words are written first,
 * and By service shows a handful with a search, the rest behind "Show all".
 *
 * 🔴 WHAT WAS SENT IS ITS OWN TAB, AND EACH ROW IS TELLABLE APART. A row that
 * shows only the title reads the same for every message a shop sends under its
 * own name. Each row carries the words and when it went out; the buttons wait
 * behind a tap so the list can be scanned.
 */

const CHANNELS: { value: BroadcastChannel; label: string; hint: string }[] = [
  { value: "push", label: "App notification", hint: "Free · anyone who installed the app" },
  { value: "email", label: "Email", hint: "Counts against your monthly allowance" },
];

/** Highest first. The labels are the ones every other rewards surface shows. */
const TIERS: { value: LoyaltyTierKey; label: string }[] = [...LOYALTY_TIER_KEYS]
  .reverse()
  .map((k) => ({ value: k, label: LOYALTY_TIERS[k].label }));

/**
 * What fits, per channel. Mirrors BODY_LIMITS/SUBJECT_LIMITS in the API - the
 * server is the authority and refuses in words, this is what stops the barber
 * writing four paragraphs before finding out.
 *
 * A phone truncates a notification somewhere around 150-240 characters, so a
 * 4,000-character push is four paragraphs the customer never sees, with the
 * offer cut off mid-word.
 */
const FALLBACK_LIMITS: Record<BroadcastChannel, { subject: number; body: number }> = {
  email: { subject: 120, body: 4000 },
  push: { subject: 60, body: 300 },
};

const IN_FLIGHT = new Set(["QUEUED", "SENDING"]);

/** How far back "had the service" looks. Upcoming bookings always count. */
const WINDOWS: { value: SinceDays; label: string }[] = [
  { value: null, label: "Any time" },
  { value: 90, label: "Last 90 days" },
  { value: 365, label: "Last 12 months" },
];

/** Services listed before "Show all". Picked ones are always listed too. */
const SERVICES_SHOWN = 6;
/** Sent messages listed before "Show all". */
const HISTORY_SHOWN = 6;

type Tab = "write" | "sent";

/** "Fade, Braids and 2 more" - for the confirm and the history line. */
function listNames(names: string[]): string {
  if (names.length <= 2) return names.join(" and ");
  if (names.length === 3) return `${names[0]}, ${names[1]} and ${names[2]}`;
  return `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`;
}

const field =
  "min-h-[44px] w-full rounded-xl border border-subtle-strong bg-charcoal-800 px-3 py-2 text-sm text-offwhite placeholder:text-muted outline-none focus:border-gold/50";

const chip = (on: boolean) =>
  cn(
    // 44px: these are tapped with a thumb, on a phone, all day.
    "flex min-h-[44px] items-center rounded-lg border px-3.5 text-sm font-medium transition-colors duration-150 ease-out",
    on ? "border-transparent bg-gold/20 text-gold" : "border-subtle text-muted hover:text-offwhite",
  );

const stepLabel = "text-xs font-medium uppercase tracking-wide text-muted";

/** A message started elsewhere (a promo's "Email or notify"), opened ready to edit. */
export interface BroadcastDraft {
  subject: string;
  body: string;
  tiers: LoyaltyTierKey[];
}

export function BroadcastCard({
  rewardsEnabled = true,
  draft = null,
}: {
  rewardsEnabled?: boolean;
  draft?: BroadcastDraft | null;
}) {
  const { toast } = useToast();
  const vocab = useVocab();
  const [pending, start] = useTransition();
  const [tab, setTab] = useState<Tab>("write");
  const [channel, setChannel] = useState<BroadcastChannel>("push");
  // A draft's tiers only when tiers exist - the API refuses them otherwise.
  const [tiers, setTiers] = useState<LoyaltyTierKey[]>(rewardsEnabled ? (draft?.tiers ?? []) : []);
  const [subject, setSubject] = useState(draft?.subject ?? "");
  const [body, setBody] = useState(draft?.body ?? "");
  // By service: an axis of its own, ANDed with the tiers. On with nothing
  // picked is not "everyone" - it sends nothing until a service is picked.
  const [byService, setByService] = useState(false);
  const [serviceKeys, setServiceKeys] = useState<string[]>([]);
  const [sinceDays, setSinceDays] = useState<SinceDays>(365);
  const [serviceOptions, setServiceOptions] = useState<ServiceOption[] | null>(null);
  // Each read below can fail. Before, a failure showed as an answer: "No
  // services yet.", "0 of 0 will get this", or no Recent messages at all.
  const [optionsFailure, setOptionsFailure] = useState<LoadFailure | null>(null);
  const [optionsTry, setOptionsTry] = useState(0);
  const [previewFailure, setPreviewFailure] = useState<LoadFailure | null>(null);
  const [historyFailure, setHistoryFailure] = useState<LoadFailure | null>(null);
  const needsService = byService && serviceKeys.length === 0;
  const [preview, setPreview] = useState<BroadcastPreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [history, setHistory] = useState<BroadcastRow[]>([]);
  // Send asks once, in the page. A native confirm reads "Cancel / OK" inside
  // the phone app and says nothing about what OK does.
  const [confirming, setConfirming] = useState(false);
  // 🔴 A REF, NOT `pending`. The page's own confirm does not block a second
  // tap the way a native one did, and `pending` is not set until React has
  // re-rendered: two taps in one frame would queue the message twice.
  const sendingRef = useRef(false);
  const removingRef = useRef(false);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const subjectRef = useRef<HTMLInputElement | null>(null);
  // "Edit & resend" opens the composer; this lands the cursor in it once open.
  const [focusComposer, setFocusComposer] = useState(false);
  useEffect(() => {
    if (tab !== "write" || !focusComposer) return;
    subjectRef.current?.focus();
    subjectRef.current?.scrollIntoView?.({ block: "center", behavior: "smooth" });
    setFocusComposer(false);
  }, [tab, focusComposer]);

  /** Load a sent message back into the composer, to change and send again. */
  function editFrom(b: BroadcastRow) {
    setChannel(b.channel);
    setTiers(rewardsEnabled ? (b.audienceTiers ?? []) : []);
    const keys = b.audienceServiceKeys ?? [];
    setByService(keys.length > 0);
    setServiceKeys(keys);
    if (keys.length > 0) setSinceDays(b.audienceSinceDays ?? null);
    setSubject(b.subject ?? "");
    setBody(b.body);
    setConfirming(false);
    setTab("write");
    setFocusComposer(true);
  }

  /** Called once the barber has said yes in the row. */
  function removeRow(b: BroadcastRow) {
    if (removingRef.current) return;
    removingRef.current = true;
    start(async () => {
      try {
        const r = await removeBroadcastAction(b.id);
        if (!r.ok) {
          toast(r.message ?? "Couldn't remove that.", "error");
          return;
        }
        setHistory((h) => h.filter((x) => x.id !== b.id));
        toast("Removed from your list", "success");
      } finally {
        removingRef.current = false;
      }
    });
  }

  const limits = preview?.limits ?? FALLBACK_LIMITS[channel];

  // The audience is re-counted whenever the question changes, so the number on
  // screen is always the answer to what is currently selected.
  const services = byService ? { keys: serviceKeys, sinceDays } : undefined;
  const refresh = useCallback(async () => {
    // Nothing picked yet: there is no group to count, and the API refuses it.
    if (byService && serviceKeys.length === 0) {
      setPreview(null);
      return;
    }
    setLoading(true);
    const r = await loadAction(() =>
      previewBroadcastAction({
        channel,
        tiers,
        ...(byService ? { services: { keys: serviceKeys, sinceDays } } : {}),
      }),
    );
    const ok = r.ok && r.value.ok && r.value.preview ? r.value.preview : null;
    setPreview(ok);
    setPreviewFailure(ok ? null : r.ok ? "failed" : r.failure);
    setLoading(false);
  }, [channel, tiers, byService, serviceKeys, sinceDays]);

  // The list, with each service's count for this window.
  useEffect(() => {
    if (!byService) return;
    let live = true;
    setServiceOptions(null);
    setOptionsFailure(null);
    void loadAction(() => broadcastServiceOptionsAction(sinceDays)).then((r) => {
      if (!live) return;
      if (r.ok && r.value.ok) setServiceOptions(r.value.options ?? []);
      else setOptionsFailure(r.ok ? "failed" : r.failure);
    });
    return () => {
      live = false;
    };
  }, [byService, sinceDays, optionsTry]);

  const refreshHistory = useCallback(async () => {
    const r = await loadAction(listBroadcastsAction);
    if (r.ok && r.value.ok && r.value.broadcasts) {
      setHistory(r.value.broadcasts.filter((b) => b.status !== "DRAFT"));
      setHistoryFailure(null);
    } else setHistoryFailure(r.ok ? "failed" : r.failure);
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    void refreshHistory();
  }, [refreshHistory]);

  // 🔴 POLL ONLY WHILE SOMETHING IS ACTUALLY MOVING. A blast takes a minute or
  // two to drain, and a progress line that never updates is indistinguishable
  // from a feature that stopped. Once nothing is in flight the timer is cleared
  // rather than left running on a page a barber leaves open all day.
  const anyInFlight = history.some((b) => IN_FLIGHT.has(b.status));
  useEffect(() => {
    if (!anyInFlight) {
      if (pollRef.current) clearInterval(pollRef.current);
      pollRef.current = null;
      return;
    }
    if (pollRef.current) return;
    pollRef.current = setInterval(() => void refreshHistory(), 5000);
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
      pollRef.current = null;
    };
  }, [anyInFlight, refreshHistory]);

  function toggleTier(t: LoyaltyTierKey) {
    setTiers((prev) => (prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t]));
  }

  function toggleService(key: string) {
    setServiceKeys((prev) => (prev.includes(key) ? prev.filter((x) => x !== key) : [...prev, key]));
  }

  function everyone() {
    setTiers([]);
    setByService(false);
    setServiceKeys([]);
  }

  const reachable = preview?.reachable ?? 0;
  const blocked = preview?.blocker ?? null;
  const otherChannel: BroadcastChannel = channel === "email" ? "push" : "email";
  const otherCount = preview?.channels?.[otherChannel];
  const pushReach = preview?.channels?.push.reachable ?? 0;
  const noEmailYes =
    channel === "email" &&
    !preview?.channels?.email.unavailable &&
    (preview?.skipped.some((s) => s.reason === "not_permitted") ?? false);
  const tooLong = subject.length > limits.subject || body.length > limits.body;
  const canSend =
    !pending &&
    !loading &&
    !blocked &&
    !tooLong &&
    !needsService &&
    reachable > 0 &&
    subject.trim() !== "" &&
    body.trim() !== "";

  // An answer that stopped being sendable (the count moved to zero, a pick was
  // cleared) takes the question back with it.
  useEffect(() => {
    if (!canSend && !pending) setConfirming(false);
  }, [canSend, pending]);

  /** "an app notification to 23 clients who had Fade" - the confirm's words. */
  function sendSentence(): string {
    const pickedNames = (serviceOptions ?? [])
      .filter((o) => serviceKeys.includes(o.key))
      .map((o) => o.label);
    const who = byService
      ? `${reachable} ${tiers.length === 0 ? vocab.clientNounPlural : describeTierAudience(tiers)} who had ${listNames(pickedNames)}`
      : tiers.length === 0
        ? `all ${reachable} of your ${vocab.clientNounPlural}`
        : `${reachable} ${describeTierAudience(tiers)}`;
    const how = channel === "email" ? "an email" : "an app notification";
    return `Send ${how} to ${who}? This can't be undone.`;
  }

  function send() {
    if (sendingRef.current) return;
    sendingRef.current = true;
    start(async () => {
      try {
        const r = await sendBroadcastAction({
          channel,
          tiers,
          ...(services ? { services } : {}),
          subject: subject.trim(),
          body: body.trim(),
        });
        if (!r.ok) {
          toast(r.error ?? "Couldn't send that.", "error");
          return;
        }
        // 🔴 "QUEUED", NOT "THEY'LL GET IT". At this instant the audience is
        // frozen and the allowance is reserved; nothing has been delivered. The
        // Sent tab is where the rest of the truth shows up, so it opens.
        toast(`Queued for ${r.recipients ?? reachable}. Watch it go out here.`, "success");
        setSubject("");
        setBody("");
        setConfirming(false);
        setTab("sent");
        void refresh();
        void refreshHistory();
      } finally {
        sendingRef.current = false;
      }
    });
  }

  return (
    <Card>
      <CardHeader
        title={`Message your ${vocab.clientNounPlural}`}
        subtitle={
          rewardsEnabled ? "One message to everyone, or just one rewards tier." : "One message to everyone."
        }
      />

      <div className="px-5 pb-5 pt-4">
        <Segmented
          ariaLabel="Messages"
          size="comfortable"
          value={tab}
          onChange={setTab}
          options={[
            { key: "write", label: "New message" },
            { key: "sent", label: history.length > 0 ? `Sent · ${history.length}` : "Sent" },
          ]}
        />

        {tab === "sent" ? (
          <BroadcastHistory
            rows={history}
            failure={historyFailure}
            onRetry={() => void refreshHistory()}
            vocab={vocab.clientNounPlural}
            busy={pending}
            onEdit={editFrom}
            onRemove={removeRow}
            onWrite={() => setTab("write")}
          />
        ) : (
          <div className="mt-5 flex flex-col gap-6">
            {/* 1. THE WORDS. What the barber came here to do. */}
            <section className="flex flex-col gap-2" aria-label="Your message">
              <p className={stepLabel}>Your message</p>
              <input
                ref={subjectRef}
                className={field}
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                maxLength={limits.subject}
                placeholder={channel === "email" ? "Subject" : "Notification title"}
                aria-label={channel === "email" ? "Subject" : "Notification title"}
              />
              <textarea
                // rows, not a min-height class: `field` carries its own
                // min-height and the two classes do not reliably out-rank each
                // other, which left this box two lines tall.
                rows={4}
                className={cn(field, "resize-y")}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                maxLength={limits.body}
                // A mechanic has bays, not chairs. The example a barber is shown
                // while composing is presentation copy like any other, and reading
                // the wrong trade's word back at him is how a shop decides this
                // tool was not built for it.
                placeholder={`Two ${vocab.stationNounPlural} open this Friday — first come, first served.`}
                aria-label="Message"
              />
              {/* The count only appears once it starts to matter: a character
                  counter on an empty box is noise, and on a push at 240 it is the
                  difference between the offer arriving and being cut off. */}
              {channel === "push" && body.length > limits.body * 0.6 && (
                <p className="text-xs text-muted">
                  {limits.body - body.length} characters left — phones cut a
                  notification off around here. Send it as an email if you need more room.
                </p>
              )}
            </section>

            {/* 2. WHO. */}
            <section aria-label="Who gets it">
              <p className={stepLabel}>Who gets it</p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={everyone}
                  aria-pressed={tiers.length === 0 && !byService}
                  className={chip(tiers.length === 0 && !byService)}
                >
                  Everyone
                </button>
                {/* BY SERVICE. Its own axis: with a tier picked too, a client has
                    to be both. */}
                <button
                  type="button"
                  onClick={() => setByService((v) => !v)}
                  aria-pressed={byService}
                  className={chip(byService)}
                >
                  By service
                </button>
              </div>
              {/* Tiers are part of rewards. With rewards off there are no gold
                  members to aim at - and the API refuses a tier audience anyway.
                  🔴 EACH TIER SAYS HOW MANY ARE IN IT. Most of a book may have no
                  tier yet, and "Gold" with no number reads like a big group. */}
              {rewardsEnabled && (
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <span className="text-xs text-muted">Or by rewards tier:</span>
                  {TIERS.map((t) => {
                    const count = preview?.tierCounts?.[t.value];
                    return (
                      <button
                        key={t.value}
                        type="button"
                        onClick={() => toggleTier(t.value)}
                        aria-pressed={tiers.includes(t.value)}
                        className={chip(tiers.includes(t.value))}
                      >
                        {t.label}
                        {count !== undefined && ` · ${count}`}
                      </button>
                    );
                  })}
                </div>
              )}
              {!rewardsEnabled && (
                <p className="mt-1.5 text-xs text-muted">
                  Sending by rewards tier (Gold, Silver or Bronze) needs rewards turned on.
                </p>
              )}

              {byService && (
                <ServicePicker
                  options={serviceOptions}
                  failure={optionsFailure}
                  onRetry={() => setOptionsTry((n) => n + 1)}
                  onListChanged={() => setOptionsTry((n) => n + 1)}
                  picked={serviceKeys}
                  onToggle={toggleService}
                  sinceDays={sinceDays}
                  onSinceDays={setSinceDays}
                />
              )}
            </section>

            {/* 3. HOW. */}
            <section aria-label="Send it as">
              <p className={stepLabel}>Send it as</p>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                {CHANNELS.map((c) => (
                  <button
                    key={c.value}
                    type="button"
                    onClick={() => setChannel(c.value)}
                    aria-pressed={channel === c.value}
                    className={cn(
                      "rounded-xl border px-3.5 py-2.5 text-left transition-colors",
                      channel === c.value
                        ? "border-gold/60 bg-gold/10"
                        : "border-subtle hover:border-strong",
                    )}
                  >
                    <span className="block text-sm font-medium text-offwhite">{c.label}</span>
                    <span className="mt-0.5 block text-xs text-muted">{c.hint}</span>
                  </button>
                ))}
              </div>
              {/* Said once, plainly, so nobody goes hunting for it. */}
              <p className="mt-1.5 text-xs text-muted">
                Text messages aren&apos;t an option here on purpose — one text to your
                whole book would spend a month&apos;s texting allowance in a single tap.
              </p>
            </section>

            {/* 🔴 THE REAL NUMBER, AND WHO IS MISSING FROM IT. */}
            <div className="rounded-xl border border-subtle bg-charcoal-700/50 px-3.5 py-3">
              {/* 🔴 ALWAYS THE NUMBERS AND THE REASONS, even at zero - a zero with
                  no reason is exactly the screen that reads as "broken". A blocker
                  is said on top of them, never instead of them. */}
              {needsService ? (
                <p className="text-sm text-muted">Pick at least one service to see who gets this.</p>
              ) : loading ? (
                <p className="text-sm text-muted">Counting…</p>
              ) : previewFailure ? (
                <LoadFailed
                  what={`how many ${vocab.clientNounPlural} get this`}
                  failure={previewFailure}
                  onRetry={() => void refresh()}
                />
              ) : (
                <>
                  {preview?.channels?.[channel]?.unavailable ? (
                    <p className="text-sm text-offwhite">This email can&apos;t be sent from your shop yet.</p>
                  ) : (
                    <p className="text-sm text-offwhite">
                      <span className="font-semibold">{reachable}</span> of{" "}
                      {preview?.considered ?? 0} {vocab.clientNounPlural} will get this{" "}
                      {channel === "email" ? "email" : "notification"}.
                    </p>
                  )}
                  {otherCount && (
                    <p className="mt-0.5 text-xs text-muted">
                      {otherCount.unavailable
                        ? "Email can't be sent from your shop yet."
                        : `As ${otherChannel === "email" ? "an email" : "an app notification"}: ${otherCount.reachable} of ${preview?.considered ?? 0}.`}
                    </p>
                  )}
                  {preview?.emailsRemaining !== null && preview?.emailsRemaining !== undefined && (
                    <p className="mt-0.5 text-xs text-muted">
                      {preview.emailsRemaining} emails left in your allowance this month.
                    </p>
                  )}
                  {(preview?.skipped.length ?? 0) > 0 && (
                    <ul className="mt-2 flex flex-col gap-0.5" aria-label="Who won't get it">
                      {preview!.skipped.map((s) => (
                        <li key={s.reason} className="text-xs text-muted">
                          {s.count} · {s.label}
                        </li>
                      ))}
                    </ul>
                  )}
                  {/* Marketing email needs each customer's own yes - an address on
                      file is not one. Said plainly, so "0 will get this" reads as
                      the rule working, not the feature broken - and with the
                      channel that does reach them, counted. */}
                  {noEmailYes && (
                    <p className="mt-2 text-xs leading-relaxed text-gold">
                      {reachable === 0
                        ? `Nobody who can get email here has said yes to your marketing emails yet, so this email can't go to anyone.${
                            pushReach > 0
                              ? ` Send it as an app notification instead — that reaches ${pushReach} of them.`
                              : ""
                          }`
                        : "Marketing email only goes to people who have said yes to it."}
                    </p>
                  )}
                  {blocked && !(blocked.kind === "no_recipients" && noEmailYes) && (
                    <p className="mt-2 text-sm text-gold">{blocked.message}</p>
                  )}
                </>
              )}
            </div>

            {/* 🔴 A blast cannot be recalled. The question names the real number
                and the channel, because "are you sure?" on its own tells nobody
                anything - and it is asked here, in the page's own words. */}
            {confirming ? (
              <div
                role="alertdialog"
                aria-label="Send this message?"
                className="rounded-xl border border-gold/40 bg-gold/10 px-3.5 py-3"
              >
                <p className="text-sm text-offwhite">{sendSentence()}</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={send}
                    disabled={!canSend}
                    className="min-h-[44px] rounded-xl bg-primary px-5 text-sm font-semibold text-on-primary disabled:opacity-50"
                  >
                    {pending ? "Queueing…" : "Yes, send it"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirming(false)}
                    disabled={pending}
                    className="min-h-[44px] rounded-xl border border-subtle px-5 text-sm font-medium text-offwhite transition-colors hover:bg-offwhite/5 disabled:opacity-50"
                  >
                    Not yet
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirming(true)}
                disabled={!canSend}
                className="min-h-[44px] self-start rounded-xl bg-primary px-6 text-sm font-semibold text-on-primary disabled:opacity-50"
              >
                Send
              </button>
            )}
            {channel === "email" && (
              <p className="text-xs text-muted">
                Every email carries an unsubscribe link and your shop address, because
                marketing email has to. Anyone who unsubscribes still gets their
                booking confirmations and reminders.
              </p>
            )}
          </div>
        )}
      </div>
    </Card>
  );
}

/**
 * "Only clients who had…": a short list with a search, not every name at once.
 *
 * Each service says how many had it, so a pick that reaches three people looks
 * like three people. A picked service is always listed, whatever the search or
 * the fold says, so a pick can never be hidden and forgotten.
 *
 * 🔴 THE SHOP DECIDES WHAT IS ON THE LIST. A shop that moved over from another
 * booking system asked "any way for me to remove some from here?" - seventy
 * names, most of them old ones it will never message about. "Edit list" lets
 * the owner hide those. A hidden service is off this list and nothing else:
 * one that is PICKED still shows (a message aimed at it must say so), and
 * hiding never changes who a message reaches.
 */
function ServicePicker({
  options,
  failure,
  onRetry,
  onListChanged,
  picked,
  onToggle,
  sinceDays,
  onSinceDays,
}: {
  options: ServiceOption[] | null;
  failure: LoadFailure | null;
  onRetry: () => void;
  /** The shop hid or put back services: read the list again. */
  onListChanged: () => void;
  picked: string[];
  onToggle: (key: string) => void;
  sinceDays: SinceDays;
  onSinceDays: (d: SinceDays) => void;
}) {
  const [q, setQ] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [editing, setEditing] = useState(false);
  // What the last save did, said in the box it happened in.
  const [savedNote, setSavedNote] = useState<string | null>(null);
  // Off the list unless it is picked: a pick is never out of sight.
  const listed = useMemo(
    () => (options ?? []).filter((o) => !o.hidden || picked.includes(o.key)),
    [options, picked],
  );
  const hiddenCount = (options ?? []).filter((o) => o.hidden).length;
  // A long list leads with the services most clients had, so the six on show
  // are the six most likely wanted, and a menu item nobody has booked yet does
  // not take one of the places. A short list keeps the menu's own order.
  const all = useMemo(() => {
    const list = listed;
    if (list.length <= SERVICES_SHOWN) return list;
    return list.map((o, i) => ({ o, i })).sort((a, b) => b.o.clients - a.o.clients || a.i - b.i).map((x) => x.o);
  }, [listed]);
  const needle = q.trim().toLowerCase();
  const visible = useMemo(() => {
    if (needle) return all.filter((o) => picked.includes(o.key) || o.label.toLowerCase().includes(needle));
    if (showAll) return all;
    const head = all.slice(0, SERVICES_SHOWN);
    const rest = all.slice(SERVICES_SHOWN).filter((o) => picked.includes(o.key));
    return [...head, ...rest];
  }, [all, needle, showAll, picked]);
  const hidden = all.length - visible.length;

  if (editing) {
    return (
      <div className="mt-3 rounded-xl border border-subtle px-3 py-3">
        <ServiceListEditor
          onCancel={() => setEditing(false)}
          onSaved={(note) => {
            setEditing(false);
            setSavedNote(note);
            setQ("");
            onListChanged();
          }}
        />
      </div>
    );
  }

  return (
    <div className="mt-3 rounded-xl border border-subtle px-3 py-3">
      <p className="text-xs text-muted">Who had</p>
      {/* How far back comes first: it changes every count below it. */}
      <div className="mt-1.5 flex flex-wrap gap-1.5" role="group" aria-label="When">
        {WINDOWS.map((w) => (
          <button
            key={String(w.value)}
            type="button"
            onClick={() => onSinceDays(w.value)}
            aria-pressed={sinceDays === w.value}
            className={chip(sinceDays === w.value)}
          >
            {w.label}
          </button>
        ))}
      </div>

      {all.length > SERVICES_SHOWN && (
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={`Search ${all.length} services`}
          aria-label="Search services"
          className={cn(field, "mt-3")}
        />
      )}

      <div className="mt-2 flex flex-col gap-1" role="group" aria-label="Services">
        {failure ? (
          <LoadFailed what="your services" failure={failure} onRetry={onRetry} />
        ) : options === null ? (
          <span className="text-xs text-muted">Loading your services…</span>
        ) : all.length === 0 && hiddenCount > 0 ? (
          // Not "No services yet.": they exist, the shop hid them all.
          <span className="text-xs text-muted">
            Every service is hidden from this list. Tap Edit list to bring some back.
          </span>
        ) : all.length === 0 ? (
          <span className="text-xs text-muted">No services yet.</span>
        ) : visible.length === 0 ? (
          <span className="text-xs text-muted">No service matches “{q.trim()}”.</span>
        ) : (
          visible.map((o) => {
            const on = picked.includes(o.key);
            return (
              <button
                key={o.key}
                type="button"
                onClick={() => onToggle(o.key)}
                aria-pressed={on}
                // The words a screen reader gets, and the ones the help answers
                // quote: "Braids (from Acuity) · 1".
                aria-label={`${o.label}${o.source === "synced" ? " (from Acuity)" : ""} · ${o.clients}`}
                className={cn(
                  "flex min-h-[44px] w-full items-center gap-3 rounded-lg border px-3 py-2 text-left transition-colors",
                  on ? "border-gold/50 bg-gold/10" : "border-subtle hover:border-strong",
                )}
              >
                <span
                  aria-hidden
                  className={cn(
                    "flex h-5 w-5 shrink-0 items-center justify-center rounded-md border text-[11px] font-bold",
                    on ? "border-primary bg-primary text-on-primary" : "border-subtle-strong text-transparent",
                  )}
                >
                  ✓
                </span>
                <span className="min-w-0 flex-1">
                  {/* Two lines, not one: imported names often differ only at the end. */}
                  <span className={cn("line-clamp-2 text-sm", on ? "text-offwhite" : "text-offwhite/90")}>
                    {o.label}
                  </span>
                  {o.source === "synced" && <span className="block text-[11px] text-muted">From Acuity</span>}
                  {/* Only ever seen on a pick: hidden and unpicked is not listed. */}
                  {o.hidden && (
                    <span className="block text-[11px] text-muted">Hidden from this list, still picked</span>
                  )}
                </span>
                <span className="shrink-0 text-xs tabular-nums text-muted">{o.clients}</span>
              </button>
            );
          })
        )}
      </div>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-4">
        {!needle && all.length > SERVICES_SHOWN && (
          <button
            type="button"
            onClick={() => setShowAll((v) => !v)}
            className="flex min-h-[44px] items-center text-xs font-medium text-gold underline-offset-4 hover:underline"
          >
            {showAll ? "Show fewer" : `Show all ${all.length} services`}
          </button>
        )}
        {/* Offered once there is a list to tidy. Says how many are hidden, so
            a service that "went missing" has an obvious place to look. */}
        {!failure && options !== null && options.length > 0 && (
          <button
            type="button"
            onClick={() => {
              setSavedNote(null);
              setEditing(true);
            }}
            className="ml-auto flex min-h-[44px] items-center text-xs font-medium text-gold underline-offset-4 hover:underline"
          >
            {hiddenCount > 0 ? `Edit list · ${hiddenCount} hidden` : "Edit list"}
          </button>
        )}
      </div>
      {savedNote && (
        <p role="status" className="text-xs text-emerald-soft">
          {savedNote}
        </p>
      )}
      {needle !== "" && hidden > 0 && visible.length > 0 && (
        <p className="mt-2 text-xs text-muted">
          {visible.length} of {all.length} services shown.
        </p>
      )}

      <p className="mt-1.5 text-xs text-muted">
        Counts a finished visit in that time, or one they&apos;re booked in for.
        No-shows and cancellations don&apos;t count.
      </p>
    </div>
  );
}

/**
 * "Edit list": which services the By service list shows.
 *
 * 🔴 EVERY SERVICE, ANY TIME, IN ONE PLACE. The list a message is aimed from
 * shows one time window; tidying it window by window would mean doing the job
 * three times. So this always loads the whole list.
 *
 * 🔴 ROWS DO NOT MOVE WHEN TAPPED. A row that vanished on tap would put the
 * next one under the same thumb, and the second tap of a double tap would hide
 * a service nobody chose. A tapped row stays where it is, dimmed and marked
 * Hidden, and nothing is stored until Save - Cancel leaves the list as it was.
 *
 * 🔴 IT SAYS WHAT HIDING IS NOT. "Remove" next to a service reads like deleting
 * it. The line at the top says the menu, the booking page and client history
 * do not change, in those words, before anything is tapped.
 */
function ServiceListEditor({
  onCancel,
  onSaved,
}: {
  onCancel: () => void;
  /** Called with the line to show under the list once the change is stored. */
  onSaved: (note: string) => void;
}) {
  const [options, setOptions] = useState<ServiceOption[] | null>(null);
  const [failure, setFailure] = useState<LoadFailure | null>(null);
  const [attempt, setAttempt] = useState(0);
  // The keys that will be hidden once saved. Starts as what is hidden now.
  const [staged, setStaged] = useState<Set<string>>(new Set());
  const [q, setQ] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 🔴 A REF, NOT `saving`: two taps in one frame would send the change twice.
  const savingRef = useRef(false);

  useEffect(() => {
    let live = true;
    setOptions(null);
    setFailure(null);
    void loadAction(() => broadcastServiceOptionsAction(null)).then((r) => {
      if (!live) return;
      if (r.ok && r.value.ok) {
        const list = r.value.options ?? [];
        // Most clients first, the order the list itself uses, and fixed for as
        // long as this is open.
        const sorted = list.map((o, i) => ({ o, i })).sort((a, b) => b.o.clients - a.o.clients || a.i - b.i).map((x) => x.o);
        setOptions(sorted);
        setStaged(new Set(sorted.filter((o) => o.hidden).map((o) => o.key)));
      } else setFailure(r.ok ? "failed" : r.failure);
    });
    return () => {
      live = false;
    };
  }, [attempt]);

  const all = options ?? [];
  const needle = q.trim().toLowerCase();
  const matches = needle ? all.filter((o) => o.label.toLowerCase().includes(needle)) : all;
  const toHide = all.filter((o) => !o.hidden && staged.has(o.key)).map((o) => o.key);
  const toShow = all.filter((o) => o.hidden && !staged.has(o.key)).map((o) => o.key);
  const changed = toHide.length + toShow.length > 0;
  const hiddenNow = all.filter((o) => staged.has(o.key)).length;
  const showingNow = all.length - hiddenNow;

  function toggle(key: string) {
    setError(null);
    setStaged((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  /** Hide or show every row currently listed (all of them, or the search's). */
  function setAll(hide: boolean) {
    setError(null);
    setStaged((prev) => {
      const next = new Set(prev);
      for (const o of matches) {
        if (hide) next.add(o.key);
        else next.delete(o.key);
      }
      return next;
    });
  }

  function save() {
    if (savingRef.current || !changed) return;
    savingRef.current = true;
    setSaving(true);
    setError(null);
    void (async () => {
      try {
        const r = await loadAction(() => changeHiddenServicesAction({ hide: toHide, show: toShow }));
        if (r.ok && r.value.ok) {
          const parts = [
            toHide.length > 0 ? `${toHide.length} hidden` : "",
            toShow.length > 0 ? `${toShow.length} put back` : "",
          ].filter(Boolean);
          onSaved(`Saved: ${parts.join(", ")}. Your menu and booking page didn't change.`);
          return;
        }
        // 🔴 NOTHING WAS STORED, and the picks are still on screen to try again.
        setError(
          r.ok
            ? (r.value.message ?? "Couldn't save that, so nothing changed. Try again.")
            : r.failure === "stale"
              ? "This page is out of date, so nothing was saved. Reload it and try again."
              : "Couldn't save that, so nothing changed. Check your connection and try again.",
        );
      } finally {
        savingRef.current = false;
        setSaving(false);
      }
    })();
  }

  return (
    <div role="group" aria-label="Edit the service list">
      <p className="text-sm font-medium text-offwhite">Choose which services show in this list</p>
      <p className="mt-1 text-xs text-muted">
        Untick the ones you don&apos;t want to see here. This only tidies this list: your menu,
        your booking page and your clients&apos; history don&apos;t change, and you can bring one
        back any time.
      </p>

      {failure ? (
        <LoadFailed className="mt-3" what="your services" failure={failure} onRetry={() => setAttempt((n) => n + 1)} />
      ) : options === null ? (
        <p className="mt-3 text-xs text-muted">Loading your services…</p>
      ) : (
        <>
          {all.length > SERVICES_SHOWN && (
            <input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={`Search ${all.length} services`}
              aria-label="Search services to hide or show"
              className={cn(field, "mt-3")}
            />
          )}
          {matches.length > 1 && (
            <div className="mt-1 flex flex-wrap gap-x-5">
              <button
                type="button"
                onClick={() => setAll(true)}
                disabled={saving}
                className="flex min-h-[44px] items-center text-xs font-medium text-gold underline-offset-4 hover:underline disabled:opacity-50"
              >
                {needle ? `Hide these ${matches.length}` : `Hide all ${matches.length}`}
              </button>
              <button
                type="button"
                onClick={() => setAll(false)}
                disabled={saving}
                className="flex min-h-[44px] items-center text-xs font-medium text-gold underline-offset-4 hover:underline disabled:opacity-50"
              >
                {needle ? `Show these ${matches.length}` : `Show all ${matches.length}`}
              </button>
            </div>
          )}

          <div className="mt-1 flex flex-col gap-1" role="group" aria-label="Services to show or hide">
            {matches.length === 0 ? (
              <span className="text-xs text-muted">No service matches “{q.trim()}”.</span>
            ) : (
              matches.map((o) => {
                const isHidden = staged.has(o.key);
                return (
                  <button
                    key={o.key}
                    type="button"
                    onClick={() => toggle(o.key)}
                    disabled={saving}
                    // Pressed = it shows in the list.
                    aria-pressed={!isHidden}
                    aria-label={`${o.label}${o.source === "synced" ? " (from Acuity)" : ""} · ${o.clients} · ${
                      isHidden ? "hidden" : "showing"
                    }`}
                    className={cn(
                      "flex min-h-[44px] w-full items-center gap-3 rounded-lg border px-3 py-2 text-left transition-colors",
                      isHidden ? "border-subtle" : "border-subtle hover:border-strong",
                    )}
                  >
                    <span
                      aria-hidden
                      className={cn(
                        "flex h-5 w-5 shrink-0 items-center justify-center rounded-md border text-[11px] font-bold",
                        isHidden ? "border-subtle-strong text-transparent" : "border-primary bg-primary text-on-primary",
                      )}
                    >
                      ✓
                    </span>
                    <span className={cn("min-w-0 flex-1", isHidden && "opacity-60")}>
                      <span className={cn("line-clamp-2 text-sm text-offwhite", isHidden && "line-through")}>
                        {o.label}
                      </span>
                      {o.source === "synced" && <span className="block text-[11px] text-muted">From Acuity</span>}
                    </span>
                    {isHidden && (
                      <span className="shrink-0 rounded-md border border-subtle px-1.5 py-0.5 text-[11px] text-muted">
                        Hidden
                      </span>
                    )}
                    <span className={cn("shrink-0 text-xs tabular-nums text-muted", isHidden && "opacity-60")}>
                      {o.clients}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </>
      )}

      {/* The outcome lives next to the buttons, where the thumb already is.
          🔴 THE BAR STAYS ON SCREEN. Seventy rows put a Save at the bottom of
          the list several screens down. On a phone it floats just above the
          tab bar (which is about 3.5rem tall plus the safe area; 5rem left a
          strip of half-covered row showing under the bar), so Save is always
          one tap away and "not saved yet" is always in view. */}
      <div
        data-testid="service-list-bar"
        className="sticky bottom-[calc(4rem+var(--cb-safe-bottom))] z-10 mt-3 rounded-2xl border border-subtle bg-charcoal px-3 py-3 shadow-ambient-lg sm:bottom-2"
      >
        {options !== null && (
          <p className="text-xs text-muted" data-testid="service-list-tally">
            {showingNow} showing · {hiddenNow} hidden
            {changed ? " · not saved yet" : ""}
          </p>
        )}
        {error && (
          <p role="alert" className="mt-1 text-sm text-danger-soft">
            {error}
          </p>
        )}
        <div className="mt-2 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={save}
            disabled={!changed || saving}
            className="min-h-[44px] rounded-xl bg-primary px-5 text-sm font-semibold text-on-primary disabled:opacity-50"
          >
            {saving ? "Saving…" : "Save"}
          </button>
          <button
            type="button"
            onClick={onCancel}
            disabled={saving}
            className="min-h-[44px] rounded-xl border border-subtle px-5 text-sm font-medium text-offwhite transition-colors hover:bg-offwhite/5 disabled:opacity-50"
          >
            {changed ? "Cancel" : "Done"}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * What has been sent, and what is going out right now.
 *
 * 🔴 THIS IS THE ANSWER TO "DID IT WORK?". Without it, a barber presses send,
 * sees a toast, and has no way to tell a blast that is draining from one that
 * stopped - so he presses send again. The status words are the ones the server
 * actually uses, including PARTIAL, because rounding "380 sent, 32 refused" up
 * to "Sent" is how a shop never learns that some of its list did not hear from
 * it.
 *
 * 🔴 AND TO "WHICH ONE WAS THAT?". Every row shows the words and when it went
 * out. Tap a row for the whole message, who was left out, and the two things
 * that can be done with it.
 */
function BroadcastHistory({
  rows,
  failure = null,
  onRetry,
  vocab,
  busy = false,
  onEdit,
  onRemove,
  onWrite,
}: {
  rows: BroadcastRow[];
  /** The last read failed: said here, never shown as "nothing sent". */
  failure?: LoadFailure | null;
  onRetry?: () => void;
  vocab: string;
  busy?: boolean;
  /** Load it back into the composer to change and send again. */
  onEdit?: (b: BroadcastRow) => void;
  /** Take it off this list (and out of clients' in-app bell). Already confirmed. */
  onRemove?: (b: BroadcastRow) => void;
  /** Nothing sent yet: the way back to writing one. */
  onWrite?: () => void;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [askRemove, setAskRemove] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [showAll, setShowAll] = useState(false);
  const needle = q.trim().toLowerCase();
  const matches = needle
    ? rows.filter((b) =>
        [b.subject ?? "", b.body, ...(b.audienceServiceLabels ?? [])].join(" ").toLowerCase().includes(needle),
      )
    : rows;
  const shown = needle || showAll ? matches : matches.slice(0, HISTORY_SHOWN);

  return (
    <div className="mt-5">
      {failure && (
        <LoadFailed
          className="mb-3"
          what="your recent messages"
          failure={failure}
          onRetry={() => onRetry?.()}
        />
      )}
      {rows.length === 0 && !failure && (
        <div className="rounded-xl border border-subtle px-4 py-6 text-center">
          <p className="text-sm text-offwhite">Nothing sent yet.</p>
          <p className="mt-1 text-xs text-muted">Every message you send is kept here, with who got it.</p>
          {onWrite && (
            <button
              type="button"
              onClick={onWrite}
              className="mt-4 min-h-[44px] rounded-xl bg-primary px-5 text-sm font-semibold text-on-primary"
            >
              Write a message
            </button>
          )}
        </div>
      )}
      {rows.length > HISTORY_SHOWN && (
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search what you sent"
          aria-label="Search sent messages"
          className={cn(field, "mb-3")}
        />
      )}
      {needle !== "" && matches.length === 0 && (
        <p className="text-sm text-muted">Nothing you sent matches “{q.trim()}”.</p>
      )}
      <ul className="flex flex-col gap-2">
        {shown.map((b) => {
          const open = openId === b.id;
          const title = b.subject || b.body;
          const when = whenLabel(b.sentAt ?? b.queuedAt ?? b.createdAt);
          const settled = !IN_FLIGHT.has(b.status);
          return (
            <li key={b.id} className={cn("rounded-xl border", open ? "border-subtle-strong" : "border-subtle")}>
              <button
                type="button"
                onClick={() => {
                  setOpenId(open ? null : b.id);
                  setAskRemove(null);
                }}
                aria-expanded={open}
                className="flex w-full flex-col gap-1 px-3.5 py-3 text-left"
              >
                <span className="flex items-start justify-between gap-3">
                  <span className="min-w-0 truncate text-sm font-medium text-offwhite">{title}</span>
                  <span className={cn("shrink-0 text-xs font-medium", toneFor(b.status))}>
                    {LABEL[b.status] ?? b.status}
                  </span>
                </span>
                {/* The words themselves: the title alone is often just the shop's name. */}
                {!open && b.subject && b.body && (
                  <span className="line-clamp-2 text-sm text-muted">{b.body}</span>
                )}
                <span className="text-xs text-muted">
                  {when && `${when} · `}
                  {b.channel === "email" ? "Email" : "App notification"} ·{" "}
                  {/* Who it was aimed at, so "Gold members · 42 sent" still says
                      a year later that the rest of the book never got it. */}
                  {(b.audienceTiers?.length ?? 0) > 0 && `${describeTierAudience(b.audienceTiers)} · `}
                  {(b.audienceServiceLabels?.length ?? 0) > 0 &&
                    `Had ${listNames(b.audienceServiceLabels!)} · `}
                  {describe(b, vocab)}
                </span>
              </button>
              {open && (
                <div className="border-t border-subtle px-3.5 py-3">
                  <p className="whitespace-pre-wrap break-words text-sm text-offwhite">{b.body}</p>
                  {settled && b.skippedCount > 0 && (
                    <p className="mt-2 text-xs text-muted">{leftOut(b, vocab)}</p>
                  )}
                  {/* Only once it has finished: a message still going out is not
                      something to rework or pull from the list. */}
                  {settled && (onEdit || onRemove) && askRemove !== b.id && (
                    <div className="mt-3 flex flex-wrap gap-2">
                      {onEdit && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => onEdit(b)}
                          className="min-h-[44px] rounded-lg border border-subtle px-4 text-xs font-medium text-gold transition-colors hover:bg-gold/10 disabled:opacity-50"
                        >
                          Edit &amp; resend
                        </button>
                      )}
                      {onRemove && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setAskRemove(b.id)}
                          className="min-h-[44px] rounded-lg border border-danger-soft/40 px-4 text-xs font-medium text-danger-soft transition-colors hover:bg-danger-soft/10 disabled:opacity-50"
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  )}
                  {/* 🔴 SAY WHAT REMOVE CAN'T DO. It leaves the list and the
                      in-app bell; a notification or email that already reached
                      a phone stays there. */}
                  {askRemove === b.id && onRemove && (
                    <div role="alertdialog" aria-label="Remove this message?" className="mt-3">
                      <p className="text-xs leading-relaxed text-offwhite">
                        Remove this from your list? It also leaves your {vocab}&apos; ChairBack app. A
                        notification or email that already arrived can&apos;t be taken back.
                      </p>
                      <div className="mt-2 flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            setAskRemove(null);
                            onRemove(b);
                          }}
                          className="min-h-[44px] rounded-lg border border-danger-soft/60 px-4 text-xs font-semibold text-danger-soft transition-colors hover:bg-danger-soft/10 disabled:opacity-50"
                        >
                          Yes, remove it
                        </button>
                        <button
                          type="button"
                          onClick={() => setAskRemove(null)}
                          className="min-h-[44px] rounded-lg border border-subtle px-4 text-xs font-medium text-offwhite transition-colors hover:bg-offwhite/5"
                        >
                          Keep it
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {!needle && matches.length > HISTORY_SHOWN && (
        <button
          type="button"
          onClick={() => setShowAll((v) => !v)}
          className="mt-2 flex min-h-[44px] items-center text-xs font-medium text-gold underline-offset-4 hover:underline"
        >
          {showAll ? "Show fewer" : `Show all ${matches.length}`}
        </button>
      )}
    </div>
  );
}

const LABEL: Record<string, string> = {
  QUEUED: "Queued",
  SENDING: "Going out",
  SENT: "Sent",
  PARTIAL: "Partly sent",
  FAILED: "Didn't send",
};

function toneFor(status: string): string {
  if (status === "FAILED") return "text-danger-soft";
  if (status === "PARTIAL") return "text-gold";
  if (status === "SENT") return "text-emerald-soft";
  return "text-muted";
}

/** "Nov 27, 5:12 PM" in the barber's own time; the year only once it isn't this one. */
function whenLabel(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const thisYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    ...(thisYear ? {} : { year: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  });
}

/**
 * One honest sentence per row - counts, not adjectives.
 *
 * The number left out is not on the row: for a message aimed at one service it
 * is nearly the whole book, and "16 sent, 2357 skipped" read as a failure. It
 * is said in full when the row is opened (`leftOut`).
 */
function describe(b: BroadcastRow, vocab: string): string {
  if (b.status === "QUEUED") return `queued for ${b.recipientCount} ${vocab}`;
  if (b.status === "SENDING") {
    return `${b.sentCount} of ${b.recipientCount} sent${b.failedCount > 0 ? `, ${b.failedCount} failed` : ""}`;
  }
  const parts = [`${b.sentCount} sent`];
  if (b.failedCount > 0) parts.push(`${b.failedCount} failed`);
  return parts.join(", ");
}

/** Who a finished message did not go to, and the usual reasons, in words. */
function leftOut(b: BroadcastRow, vocab: string): string {
  const aimed = (b.audienceTiers?.length ?? 0) > 0 || (b.audienceServiceLabels?.length ?? 0) > 0;
  const why =
    b.channel === "email"
      ? "they have no email address, unsubscribed, or haven't said yes to your marketing emails"
      : "they haven't installed the app";
  return `${b.skippedCount.toLocaleString("en-US")} other ${vocab} didn't get it, mostly because ${why}${
    aimed ? ", or they weren't in the group you picked" : ""
  }.`;
}
