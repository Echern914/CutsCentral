"use client";

import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import { Card, CardHeader } from "@/components/ui/Card";
import { FormError } from "@/components/ui/FormError";
import { useToast } from "@/components/ui/Toast";
import {
  connectDomainAction,
  removeDomainAction,
  verifyDomainAction,
  type DnsRecordStatus,
  type DnsTxtStatus,
  type DomainStatus,
} from "./domainActions";
import {
  BUY_PLACES,
  EVERYWHERE,
  REGISTRAR_GUIDES,
  guideById,
  hostFor,
  relativeRecordName,
  suggestedDomain,
  type RegistrarId,
} from "./registrarGuides";

const field =
  "min-h-[44px] w-full rounded-xl border border-subtle-strong bg-charcoal-800 px-3 py-2 text-sm text-offwhite placeholder:text-muted outline-none focus:border-gold/50";

/** How often the card checks the records by itself while it waits, and for how long. */
export const AUTO_CHECK_MS = 30_000;
export const AUTO_CHECK_TRIES = 20;
/** Where the company the owner picked is remembered, so a return visit opens on it. */
const PICKED_KEY = "cb:domain-registrar";

/**
 * "Use your own domain", as FOUR NUMBERED STEPS on the card itself:
 *
 *   1. Get a domain (a search at GoDaddy, Namecheap or Porkbun, already
 *      filled in with the shop's name) - skipped by anyone who owns one;
 *   2. Type it here and Connect;
 *   3. Pick the company it was bought from, and add three records there -
 *      written the way THAT company's form wants them, each with a Copy button;
 *   4. The card checks by itself every 30 seconds and says Connected.
 *
 * 🔴 THE COPY IS THE PRODUCT HERE. Three of three owners who connected a domain
 * in production never finished DNS. The company-by-company guide used to sit
 * in a pop-up behind a small "Step-by-step" button, the table showed one
 * generic way of writing the names, and the owner had to come back and tap
 * "check again" (Eric, 2026-12-14: "guide them through the step by step
 * process and how to do it very fast and easily"). Now the guide IS the card.
 *
 * Every row still says what OUR lookup last saw for it - the difference
 * between "waiting" and "your A record points at the wrong place" - and the
 * card still says up front that connecting REPLACES whatever website is on
 * that domain today, because that is the surprise that costs a support email.
 */
export function DomainCard({ initial, suggestion = null }: { initial: DomainStatus; suggestion?: string | null }) {
  const { toast } = useToast();
  const [status, setStatus] = useState<DomainStatus>(initial);
  const [input, setInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [picked, setPicked] = useState<RegistrarId | null>(null);
  const [autoChecking, setAutoChecking] = useState(false);

  const connected = Boolean(status.domain);
  // Live = ownership proven and pointing here. Only verifiedAt says that now;
  // Vercel's own green means "DNS points at Vercel", which is not proof of
  // anything about WHO set it.
  const live = Boolean(status.verifiedAt);

  // The company picked last time, so a barber who comes back to finish opens
  // on the same instructions. Read after mount: the server render has none.
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(PICKED_KEY);
      if (saved && REGISTRAR_GUIDES.some((g) => g.id === saved)) setPicked(saved as RegistrarId);
    } catch {
      /* storage off: they pick again */
    }
  }, []);

  function pick(id: RegistrarId) {
    setPicked(id);
    try {
      window.localStorage.setItem(PICKED_KEY, id);
    } catch {
      /* not remembered, still shown */
    }
  }

  function run(
    action: () => Promise<{ ok: boolean; status?: DomainStatus; error?: string }>,
    successToast?: string,
  ) {
    setError(null);
    startTransition(async () => {
      const res = await action();
      if (res.ok && res.status) {
        setStatus(res.status);
        if (successToast) toast(successToast, "success");
      } else {
        setError(res.error ?? "Something went wrong. Try again.");
      }
    });
  }

  // Step 4 on its own: while the records are not all there, look again every
  // 30 seconds (for ten minutes, and only while the page is on screen), so
  // the barber can add them at the registrar and simply come back to
  // "Connected". Silent: a failed look is just the next one's job.
  const tries = useRef(0);
  useEffect(() => {
    if (!connected || live) {
      setAutoChecking(false);
      return;
    }
    tries.current = 0;
    setAutoChecking(true);
    let stopped = false;
    const timer = window.setInterval(async () => {
      if (stopped || document.visibilityState === "hidden") return;
      tries.current += 1;
      if (tries.current > AUTO_CHECK_TRIES) {
        window.clearInterval(timer);
        setAutoChecking(false);
        return;
      }
      try {
        const res = await verifyDomainAction();
        if (stopped || !res.ok || !res.status) return;
        setStatus(res.status);
        if (res.status.verifiedAt) toast(`${res.status.domain} is connected`, "success");
      } catch {
        /* the next look tries again */
      }
    }, AUTO_CHECK_MS);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
    // Restart only when the domain or its state changes, not on every status read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected, live, status.domain]);

  if (!status.available) {
    return (
      <Card className="overflow-hidden">
        <CardHeader title="Use your own domain" subtitle="Point a domain you own at your ChairBack page." />
        <p className="px-5 pb-5 text-sm text-muted">
          Domain connections aren&apos;t switched on for this account yet. Email{" "}
          <a className="text-gold underline underline-offset-2" href="mailto:support@getchairback.com">
            support@getchairback.com
          </a>{" "}
          with the domain you own and we&apos;ll set it up with you.
        </p>
      </Card>
    );
  }

  const guide = picked ? guideById(picked) : null;
  const allRecords = [
    ...status.records.map((r) => ({ ...r, challenge: false })),
    // Vercel's own ownership challenge - only demanded when the domain is
    // claimed by another Vercel account.
    ...(status.vercel?.verification ?? []).map((v) => ({ type: v.type, name: v.domain, value: v.value, challenge: true })),
  ];
  const idea = suggestedDomain(suggestion);

  return (
    <Card className="overflow-hidden">
      <CardHeader
        title="Use your own domain"
        subtitle={
          live
            ? "Your domain sends visitors straight to your ChairBack page."
            : "Your own web address, like drickcuttinup.com, opening your page. About 10 minutes, start to finish."
        }
      />
      <div className="flex flex-col gap-5 px-5 pb-5">
        {connected && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-offwhite">{status.domain}</span>
            <span
              className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                live ? "bg-emerald-soft/15 text-emerald-soft" : "bg-gold/15 text-gold"
              }`}
            >
              {live ? "Connected" : "Not connected yet"}
            </span>
          </div>
        )}

        {!live && (
          <>
            <Step n={1} title="Get a domain" done={connected}>
              {connected ? (
                <p className="text-sm text-muted">Done - you have one.</p>
              ) : (
                <>
                  <p className="text-sm text-muted">
                    Already own one? Skip to step 2. If not, a .com with your shop&apos;s name costs about
                    $10-20 a year. Search for one here, buy it, and come back - you don&apos;t need any of
                    the extras they offer (email, website builder, hosting).
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {BUY_PLACES.map((b) => (
                      <a
                        key={b.id}
                        href={b.search(idea ?? "")}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex min-h-[44px] items-center rounded-xl border border-subtle px-3 text-sm text-offwhite/90 transition-colors duration-150 ease-out hover:border-gold/50 hover:text-offwhite"
                      >
                        {idea ? `Find ${idea} on ${b.name}` : `Search on ${b.name}`}
                      </a>
                    ))}
                  </div>
                </>
              )}
            </Step>

            <Step n={2} title="Type it here and tap Connect" done={connected}>
              {connected ? (
                <p className="text-sm text-muted">Done - {status.domain}.</p>
              ) : (
                <>
                  <p className="rounded-xl border border-gold/30 bg-gold/5 px-3 py-2 text-sm text-offwhite/90">
                    If that domain already has a website on it, connecting it here{" "}
                    <span className="font-semibold">replaces that site</span> — visitors will see your
                    ChairBack page instead. Email on the domain is not affected.
                  </p>
                  <form
                    className="mt-2 flex flex-col gap-2 sm:flex-row"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (input.trim()) run(() => connectDomainAction(input), "Connected — now step 3");
                    }}
                  >
                    <input
                      value={input}
                      onChange={(e) => setInput(e.target.value)}
                      placeholder={idea ?? "yourshop.com"}
                      aria-label="Your domain"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      className={field}
                      maxLength={253}
                    />
                    <button
                      type="submit"
                      disabled={pending || !input.trim()}
                      className="min-h-[44px] shrink-0 rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-on-primary transition-opacity duration-150 ease-out disabled:opacity-40"
                    >
                      {pending ? "Connecting…" : "Connect"}
                    </button>
                  </form>
                </>
              )}
            </Step>

            <Step n={3} title="Add three records where you bought it" done={false} muted={!connected}>
              <p className="text-sm text-muted">Where did you buy your domain?</p>
              <div role="group" aria-label="Where you bought your domain" className="mt-2 flex flex-wrap gap-2">
                {REGISTRAR_GUIDES.map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    aria-pressed={picked === g.id}
                    onClick={() => pick(g.id)}
                    className={cn(
                      "min-h-[40px] rounded-xl border px-3 text-sm transition-colors duration-150 ease-out",
                      picked === g.id
                        ? "border-gold bg-gold/15 font-semibold text-offwhite"
                        : "border-subtle text-muted hover:text-offwhite",
                    )}
                  >
                    {g.name}
                  </button>
                ))}
              </div>
              <p className="mt-2 text-xs text-muted">
                Usually where you bought it - but if you built a website on Wix or Squarespace, or moved the
                domain to Cloudflare, pick that one.
              </p>

              {guide ? (
                <ol className="mt-3 list-decimal space-y-1.5 pl-5 text-sm text-offwhite/90">
                  {guide.steps.map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ol>
              ) : (
                <ol className="mt-3 list-decimal space-y-1 pl-5 text-sm text-muted">
                  <li>Open the DNS settings wherever you bought the domain.</li>
                  <li>
                    Add the three records below, exactly as shown. The TXT one is yours alone — it&apos;s how we
                    know the domain is really yours.
                  </li>
                  <li>
                    If there&apos;s already an A record or a &quot;parking&quot; record on{" "}
                    <span className="font-mono text-offwhite">@</span>, delete it. Two A records on @ and the wrong
                    one wins. Leave any other TXT records on @ where they are — those are usually your email.
                  </li>
                </ol>
              )}

              {!connected ? (
                <p className="mt-3 rounded-xl border border-subtle px-3 py-2 text-sm text-muted">
                  Your three records appear here once you tap Connect
                  {guide ? ` — written the way ${guide.name} wants them` : ""}.
                </p>
              ) : (
                <>
                  {/* Wide values scroll rather than wrap, so whoever copies one by
                      hand never grabs a line break - and each has a Copy button. */}
                  <div className="mt-3 overflow-x-auto rounded-xl border border-subtle">
                    <table className="w-full text-left text-sm">
                      <thead>
                        <tr className="border-b border-subtle text-[11px] uppercase tracking-wide text-muted">
                          <th className="px-3 py-2">Type</th>
                          <th className="px-3 py-2">{guide?.nameLabel ?? "Name"}</th>
                          <th className="px-3 py-2">Value</th>
                          <th className="px-3 py-2">
                            <span className="sr-only">Copy</span>
                          </th>
                          <th className="px-3 py-2">What we see</th>
                        </tr>
                      </thead>
                      <tbody className="font-mono text-xs">
                        {allRecords.map((r) => {
                          const host = guide ? hostFor(guide, r.name, status.domain) : relativeRecordName(r.name, status.domain);
                          return (
                            <tr key={`${r.type}-${r.name}-${r.value}`} className="border-b border-subtle last:border-0">
                              <td className="px-3 py-2 align-top">{r.type}</td>
                              <td className="px-3 py-2 align-top break-all">
                                {host === "" ? <span className="font-sans italic text-muted">leave blank</span> : host}
                              </td>
                              <td className="px-3 py-2 align-top break-all">
                                {r.value}
                                {guide?.pointerRowNote && (r.type === "A" || r.type === "CNAME") && (
                                  <span className="mt-1 block font-sans text-[11px] text-gold">{guide.pointerRowNote}</span>
                                )}
                              </td>
                              <td className="px-2 py-1 align-top font-sans">
                                <CopyButton value={r.value} label={`Copy the ${r.type} value`} />
                              </td>
                              <td className="px-3 py-2 align-top font-sans">
                                {r.challenge ? (
                                  <span className="text-muted">Also required</span>
                                ) : (
                                  <RecordSeen record={r} dns={status.dns} />
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  {/* 🔴 This used to say a full TXT name was "fine". It is not: a
                      registrar that appends the domain itself stores it twice
                      (`name.example.com.example.com`), and the owner - having
                      typed exactly what they were shown - cannot see why. */}
                  <p className="mt-2 text-xs text-muted">
                    @ means your domain itself — some registrars want that field left blank instead. Type only
                    what&apos;s in the Name column; your registrar adds the rest.
                  </p>
                </>
              )}

              {guide && (
                <section className="mt-3 rounded-xl border border-gold/30 bg-gold/5 px-3 py-2">
                  <h3 className="text-sm font-semibold text-offwhite">Watch out at {guide.name}</h3>
                  <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-offwhite/90">
                    {[...guide.watchOut, ...EVERYWHERE].map((w) => (
                      <li key={w}>{w}</li>
                    ))}
                  </ul>
                </section>
              )}
            </Step>

            <Step n={4} title="We check it for you" done={false} muted={!connected}>
              <p className="text-sm text-muted" aria-live="polite">
                {!connected
                  ? "Once your records are in, this card checks by itself and turns Connected - usually within a few minutes, at worst 48 hours."
                  : autoChecking
                    ? "Checking every 30 seconds while this page is open. Leave it open, or come back later and tap check again."
                    : "Tap check again once your records are in. Usually a few minutes, at worst 48 hours."}
                {status.dns ? ` Last checked ${new Date(status.dns.checkedAt).toLocaleTimeString()}.` : ""}
              </p>
            </Step>
          </>
        )}

        {live && (
          <>
            <p className="text-sm text-muted">
              Working. Visitors to {status.domain} — with or without www — land on your page over https, and Google
              shows your page&apos;s getchairback.com address in results.
            </p>
            <p className="text-sm text-muted" data-testid="domain-links-note">
              While your page is switched on, your booking link, the Share button and your QR code use{" "}
              <span className="text-offwhite">{status.domain}/book</span>. Texts and emails we send still link to
              getchairback.com, so they keep getting delivered.
            </p>
          </>
        )}

        {connected && (
          <div className="flex flex-wrap gap-2">
            {!live && (
              <button
                type="button"
                disabled={pending}
                onClick={() => run(() => verifyDomainAction())}
                className="min-h-[44px] rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-on-primary transition-opacity duration-150 ease-out disabled:opacity-40"
              >
                {pending ? "Checking…" : "I've added them — check again"}
              </button>
            )}
            <button
              type="button"
              disabled={pending}
              onClick={() => {
                if (
                  window.confirm(
                    `Disconnect ${status.domain}? It will stop pointing at your page. Remove the three records at your registrar afterwards too.`,
                  )
                ) {
                  run(() => removeDomainAction(), "Disconnected — now remove the three records at your registrar");
                }
              }}
              className="min-h-[44px] rounded-xl border border-subtle px-4 py-2 text-sm text-muted transition-colors duration-150 ease-out hover:bg-charcoal-700 hover:text-offwhite disabled:opacity-40"
            >
              Disconnect
            </button>
          </div>
        )}

        <FormError>{error}</FormError>
      </div>
    </Card>
  );
}

/** One numbered step: a number (a tick once done), a title, and its body. */
function Step({
  n,
  title,
  done,
  muted = false,
  children,
}: {
  n: number;
  title: string;
  done: boolean;
  /** Not reachable yet: drawn quieter, still readable ahead of time. */
  muted?: boolean;
  children: ReactNode;
}) {
  return (
    <section aria-label={`Step ${n}: ${title}`} className={cn("flex gap-3", muted && "opacity-70")}>
      <span
        aria-hidden="true"
        className={cn(
          "flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-xs font-semibold",
          done ? "border-emerald-soft/60 bg-emerald-soft/15 text-emerald-soft" : "border-gold/50 text-gold",
        )}
      >
        {done ? "✓" : n}
      </span>
      <div className="min-w-0 flex-1">
        <h3 className="text-sm font-semibold text-offwhite">
          <span className="sr-only">Step {n}: </span>
          {title}
        </h3>
        <div className="mt-1">{children}</div>
      </div>
    </section>
  );
}

/** Copies one record's value. Says "Copied" for two seconds; never throws. */
function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label={label}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          window.setTimeout(() => setCopied(false), 2000);
        } catch {
          /* clipboard blocked: the value is still on screen to select */
        }
      }}
      className="min-h-[36px] rounded-lg border border-subtle px-2.5 text-xs text-offwhite/90 transition-colors duration-150 ease-out hover:border-gold/50"
    >
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

/** One record's live diagnosis, in plain words. */
function RecordSeen({
  record,
  dns,
}: {
  record: { type: string; name: string; value: string };
  dns: DomainStatus["dns"];
}) {
  if (!dns) return <span className="text-muted">Not checked yet</span>;
  if (record.type === "TXT") return <TxtSeen status={dns.txt.status} />;
  const r = record.type === "A" ? dns.apex : dns.www;
  return <PointerSeen status={r.status} found={r.found} />;
}

function PointerSeen({ status, found }: { status: DnsRecordStatus; found: string | null }) {
  switch (status) {
    case "points_here":
      return <span className="text-emerald-soft">✓ Found</span>;
    case "points_elsewhere":
      return (
        <span className="text-gold">
          Points to <span className="font-mono">{found}</span> — change it to the value shown
        </span>
      );
    case "missing":
      return <span className="text-gold">Not there yet</span>;
    default:
      return <span className="text-muted">Couldn&apos;t check just now</span>;
  }
}

function TxtSeen({ status }: { status: DnsTxtStatus }) {
  switch (status) {
    case "found":
      return <span className="text-emerald-soft">✓ Found</span>;
    case "wrong":
      return <span className="text-gold">Has a different value — replace it with the one shown</span>;
    case "missing":
      return <span className="text-gold">Not there yet</span>;
    default:
      return <span className="text-muted">Couldn&apos;t check just now</span>;
  }
}
