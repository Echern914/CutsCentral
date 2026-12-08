"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { cn } from "@/lib/cn";
import { MoneyField } from "@/components/ui/UnitField";
import { parsePrice } from "@/lib/serviceFields";
import { zonedDateKey } from "@chairback/config/time";
import { collapseRuns, expandRange, MAX_RANGE_DAYS } from "@/lib/dateRanges";
import { saveHolidayAction } from "./actions";
import type { ServiceRow } from "./page";
import { ToolShell } from "./SpecialDatesList";
import { holidayGroups, holidayRuns, type HolidayGroup } from "./specialDateRows";

type Toast = (msg: string, kind?: "success" | "error") => void;

/**
 * Holiday pricing, from the SHOP's point of view.
 *
 * The per-service editor has always been able to do this (a named date beats
 * every other pricing layer — see engines/pricing.ts), but it asks the question
 * backwards: open Skin Fade, expand a panel, add Christmas Eve; then open Beard
 * Trim and do it again. A barber does not think "for each service, set
 * Christmas Eve" — he thinks "Christmas Eve everything is dearer". Nothing
 * showed him which dates were already priced either, so a holiday set on two of
 * five services looked exactly like one set on all five.
 *
 * This is the same storage read the other way round: every date any service
 * prices, grouped, with its services underneath — plus one control that prices
 * a date across several services at once.
 *
 * NO NEW MODEL. Each save still writes `dateOverrides` on the services it
 * names, so the pricing engine, the public menu and the booking flow never need
 * to know this screen exists. The one addition is a NAME per date
 * (Shop.holidayNames - Drick: "need to be able to edit the holiday and name
 * it"), and every save - add, edit, remove - is ONE server transaction
 * (PUT /api/booking/holidays), so an edit can never leave half the services on
 * the old date and half on the new.
 */

/**
 * The SHOP's date. Not the UTC date: in a US evening that is already tomorrow,
 * so today could not be picked and today's holiday showed as passed.
 */
function todayKey(timezone?: string): string {
  return zonedDateKey(new Date(), timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
}

/** "2026-12-24" -> "Thu, Dec 24, 2026". Noon avoids a DST off-by-one. */
function prettyDate(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  if (!y || !m || !d) return date;
  return new Date(y, m - 1, d, 12).toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

/** The holiday's one price, when every service shares it (else null). */
function runPrice(group: HolidayGroup): number | null {
  const prices = [...new Set(group.entries.map((e) => e.price))];
  return prices.length === 1 ? prices[0]! : null;
}

export function HolidayPricing({
  services,
  names = {},
  timezone,
  toast,
  specialDays = {},
  onOpenLiveView,
  embedded = false,
  request = null,
}: {
  /** Inside a row that already says "Holiday pricing": no card, no title. */
  embedded?: boolean;
  /**
   * Asked for from outside (the Special dates list): open the form to add,
   * or open it on the saved stretch holding `edit[0]`. `n` changes with each
   * ask, so asking twice for the same thing opens it twice.
   */
  request?: { n: number; edit?: string[] } | null;
  services: ServiceRow[];
  /** The shop's names for its dates ({"2026-11-26": "Thanksgiving"}). */
  names?: Record<string, string>;
  /** The shop's IANA zone, which decides what "today" is. */
  timezone?: string;
  toast: Toast;
  /** Dates already run as a special day: how many openings, how many booked. */
  specialDays?: Record<string, { openings: number; booked: number }>;
  /**
   * Open the LIVE VIEW (LiveDayView.tsx) on these dates: the day drawn per
   * chair, where the barber picks the times and the price of each opening
   * (Drick: "This should show the 'open live view' so I can select specific
   * prices and TIMES available for that day").
   */
  onOpenLiveView?: (dates: string[], name?: string, price?: number | null) => void;
}) {
  // No refresh callback: saveHolidayAction revalidates /dashboard/booking, so
  // the server re-renders and hands this component fresh `services` - the same
  // way every other card on this tab stays current.
  const [pending, start] = useTransition();
  const [adding, setAdding] = useState(false);
  // SEVERAL dates share one price rule (Drick: "we still need multiple date
  // selection"; Eric: "it should be from a day to a day ... december 25-31").
  // The picker is a from/to pair - leave "to" blank for a single day - and
  // "+ Add" stages the whole INCLUSIVE stretch into `dates`; save prices
  // EVERY staged date on every picked service. Contiguous stretches render
  // and remove as ONE chip (collapseRuns), so a priced week reads as a week.
  const [date, setDate] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [dates, setDates] = useState<string[]>([]);
  // The "same price for every checked service" box. Typing in it sets every
  // checked service's own box to the same number.
  const [price, setPrice] = useState("");
  const [name, setName] = useState("");
  // The checked services, each with its OWN price those days (Eric: "if i
  // want to change multiple prices it would be easier to tap the service and
  // edit the price"). A service is checked exactly when it has a key here.
  const [prices, setPrices] = useState<Record<string, string>>({});
  const picked = useMemo(() => new Set(Object.keys(prices)), [prices]);
  // The saved stretch being edited (its dates), or null when adding. Save
  // takes these dates off every service and writes the form's in one go.
  const [editing, setEditing] = useState<string[] | null>(null);

  const active = useMemo(() => services.filter((s) => s.active), [services]);

  // Every priced date across every service, soonest first. Built from the same
  // dateOverrides the per-service editor writes, so the two cannot disagree.
  const groups = useMemo<HolidayGroup[]>(() => holidayGroups(services), [services]);

  // Saved dates collapse the same way the staged chips do: contiguous days
  // priced IDENTICALLY (same services at the same prices) render as one
  // "Dec 25 – 31" row, and Remove clears the whole stretch. Days that differ
  // stay separate rows - collapsing them would hide a real difference. The
  // Special dates list is built from the same runs (specialDateRows.ts), so
  // a row there and a row here are always the same stretch.
  const displayGroups = useMemo(() => holidayRuns(groups, names), [groups, names]);

  const today = todayKey(timezone);
  // The form's dates when they are exactly ONE day still ahead.
  const formDates = adding ? allDates() : null;
  const singleDate = formDates && formDates.length === 1 && formDates[0]! >= today ? formDates[0]! : null;

  /** Check a service (at the shared price, when one is set) or uncheck it. */
  function toggle(id: string) {
    setPrices((cur) => {
      const next = { ...cur };
      if (id in next) delete next[id];
      else next[id] = price;
      return next;
    });
  }

  /** The shared box: every checked service takes the same number. */
  function setEvery(value: string) {
    setPrice(value);
    setPrices((cur) => Object.fromEntries(Object.keys(cur).map((id) => [id, value])));
  }

  function reset() {
    setAdding(false);
    setEditing(null);
    setDate("");
    setDateTo("");
    setDates([]);
    setPrice("");
    setName("");
    setPrices({});
  }

  /** Bring the form into view: on a phone it opens below the list, off screen. */
  function showForm() {
    setTimeout(() => {
      document.getElementById("holiday-form")?.scrollIntoView?.({ block: "start" });
    }, 0);
  }

  /** Open the form on a saved stretch: its dates, each service's price, and its name. */
  function beginEdit(run: { dates: string[]; group: HolidayGroup }) {
    // Only services still on the menu: the server refuses to price a service
    // that is turned off, and offering one made the whole save fail with
    // "Couldn't save the holiday".
    const activeIds = new Set(active.map((s) => s.id));
    const entries = run.group.entries.filter((e) => activeIds.has(e.serviceId));
    const shared = [...new Set(entries.map((e) => e.price))];
    setEditing(run.dates);
    setAdding(true);
    setDate("");
    setDateTo("");
    setDates(run.dates);
    // Each service keeps its own price, so a holiday priced differently per
    // service (Cut $60, Beard $30) opens as it is instead of with a blank box
    // that refused to save until every service was flattened to one number.
    setPrices(Object.fromEntries(entries.map((e) => [e.serviceId, String(e.price)])));
    setPrice(shared.length === 1 ? String(shared[0]) : "");
    setName(names[run.dates[0]!] ?? "");
  }

  // The Special dates list asked for this tool: to add, or to change one of
  // its stretches. Keyed on the ask's number alone - the lists it reads are
  // new objects on every render, and re-running on those would reopen a form
  // the barber had just closed.
  const asked = request?.n;
  useEffect(() => {
    if (!request) return;
    const run = request.edit ? displayGroups.find((g) => g.dates.includes(request.edit![0]!)) : undefined;
    reset();
    if (run) beginEdit(run);
    else setAdding(true);
    // The form sits under this tool's own list, so on a phone it opened
    // below the screen. A tick later than the row's own move, so this wins.
    showForm();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked]);

  /**
   * What the from/to pair currently describes: one day, an inclusive range,
   * or null when the pair is invalid (backwards, or absurdly long) - the
   * caller says WHY with a toast rather than silently pricing something else.
   */
  function pickerDates(): string[] | null {
    if (!date) return [];
    if (!dateTo) return [date];
    return expandRange(date, dateTo);
  }

  /** The staged chips plus whatever the picker currently holds. */
  function allDates(): string[] | null {
    const fromPicker = pickerDates();
    if (fromPicker === null) return null;
    return [...new Set([...dates, ...fromPicker])].sort();
  }

  function stageDate() {
    const fromPicker = pickerDates();
    if (fromPicker === null) {
      toast(
        `That range doesn't work — "to" must be on or after the first date, within ${MAX_RANGE_DAYS} days`,
        "error",
      );
      return;
    }
    if (fromPicker.length === 0) return;
    setDates((cur) => [...new Set([...cur, ...fromPicker])].sort());
    setDate("");
    setDateTo("");
  }

  function save() {
    const chosen = allDates();
    if (chosen === null) {
      toast(
        `That range doesn't work — "to" must be on or after the first date, within ${MAX_RANGE_DAYS} days`,
        "error",
      );
      return;
    }
    if (chosen.length === 0) {
      toast("Pick a date", "error");
      return;
    }
    if (picked.size === 0) {
      toast("Choose at least one service", "error");
      return;
    }
    // Same parser as every other price box in the app, so "$75" pasted off a
    // price list works here too and a negative is refused with the same words.
    const values: Record<string, number> = {};
    for (const s of active) {
      if (!(s.id in prices)) continue;
      const parsed = parsePrice(prices[s.id]!);
      if (!parsed.ok) {
        toast(`${s.name}: ${parsed.error}`, "error");
        return;
      }
      if (parsed.value === null) {
        // Blank is "inherit" on an override field, but a holiday IS the
        // override - there is nothing to inherit, so it has to be a number.
        toast(`Set a price for ${s.name} those days`, "error");
        return;
      }
      values[s.id] = parsed.value;
    }
    const distinct = [...new Set(Object.values(values))];
    start(async () => {
      // ONE call, one transaction: the old dates (when editing) come off every
      // service, the chosen dates go on the picked ones, and the name is set -
      // or none of it happens. One shared price goes in the original shape;
      // only a save that really differs per service sends `prices`.
      const r = await saveHolidayAction({
        removeDates: editing ?? [],
        dates: chosen,
        ...(distinct.length === 1
          ? { price: distinct[0]!, serviceIds: Object.keys(values) }
          : { prices: values }),
        name: name.trim(),
      });
      if (r.ok) {
        const what = name.trim() || (chosen.length === 1 ? prettyDate(chosen[0]!) : `${chosen.length} dates`);
        toast(
          `${what} ${editing ? "updated" : `priced on ${picked.size} service${picked.size === 1 ? "" : "s"}`}`,
          "success",
        );
        reset();
      } else {
        toast(
          r.error === "too_many_dates"
            ? "A service can hold 120 holiday dates at most - remove some passed ones first"
            : "Couldn't save the holiday - nothing was changed",
          "error",
        );
      }
    });
  }

  /** Remove a whole displayed stretch: every date of the run, every service. */
  function clearDates(datesToClear: string[], label: string) {
    if (!window.confirm(`Remove the holiday on ${label}? Those days go back to normal prices.`)) return;
    start(async () => {
      const r = await saveHolidayAction({ removeDates: datesToClear });
      if (r.ok) {
        toast("Holiday removed", "success");
        if (editing && editing.some((d) => datesToClear.includes(d))) reset();
      } else toast("Couldn't remove it - nothing was changed", "error");
    });
  }

  return (
    <ToolShell
      embedded={embedded}
      title="Holiday pricing"
      subtitle="Charge a different price on a named date. A holiday beats every other price rule you've set."
    >

      {groups.length === 0 ? (
        <p className="mt-3 text-sm text-muted">
          Nothing priced yet. Christmas Eve, the day before prom, the Saturday of
          a holiday weekend — set the date once here and pick which services it
          applies to.
        </p>
      ) : (
        <ul className="mt-3 divide-y divide-subtle overflow-hidden rounded-xl border border-subtle">
          {displayGroups.map((run) => {
            const past = run.to < today;
            const label =
              run.from === run.to
                ? prettyDate(run.from)
                : `${prettyDate(run.from)} – ${prettyDate(run.to)}`;
            const holidayName = names[run.from];
            // The days of the stretch not already behind the shop - the live
            // view steps through them.
            const ahead = run.dates.filter((d) => d >= today);
            const special = ahead.reduce<{ openings: number; booked: number } | null>((acc, d) => {
              const s = specialDays[d];
              if (!s) return acc;
              return { openings: (acc?.openings ?? 0) + s.openings, booked: (acc?.booked ?? 0) + s.booked };
            }, null);
            return (
              <li
                key={run.from}
                className={cn(
                  "flex flex-wrap items-start justify-between gap-x-4 gap-y-1 px-3 py-2.5",
                  past && "opacity-50",
                )}
              >
                <div className="min-w-0">
                  <p className="text-sm font-medium text-offwhite">
                    {holidayName ? (
                      <>
                        {holidayName}
                        <span className="ml-2 text-xs font-normal text-muted">{label}</span>
                      </>
                    ) : (
                      label
                    )}
                    {past && (
                      <span className="ml-2 text-[11px] font-normal text-muted">
                        passed
                      </span>
                    )}
                  </p>
                  <p className="text-xs text-muted">
                    {run.group.entries
                      .map((e) => `${e.serviceName} $${e.price.toFixed(0)}`)
                      .join(" · ")}
                  </p>
                  {special && (
                    <p className="text-xs text-gold">
                      Special day: {special.openings} opening{special.openings === 1 ? "" : "s"}
                      {special.booked > 0 ? ` · ${special.booked} booked` : ""}
                    </p>
                  )}
                </div>
                <span className="flex shrink-0 flex-wrap gap-1">
                  {onOpenLiveView && !past && (
                    <button
                      type="button"
                      onClick={() => onOpenLiveView(ahead, holidayName, runPrice(run.group))}
                      className="min-h-[44px] rounded px-1.5 text-xs font-medium text-gold transition-colors hover:underline"
                      aria-label={`Open live view of ${holidayName ?? label}`}
                    >
                      Open live view
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      beginEdit(run);
                      showForm();
                    }}
                    disabled={pending}
                    className="min-h-[44px] rounded px-2 text-xs font-medium text-gold transition-colors hover:underline disabled:opacity-50"
                    aria-label={`Edit holiday on ${label}`}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => clearDates(run.dates, holidayName ?? label)}
                    disabled={pending}
                    className="min-h-[44px] rounded px-2 text-xs text-muted transition-colors hover:text-danger-soft disabled:opacity-50"
                    aria-label={`Remove holiday pricing on ${label}`}
                  >
                    Remove
                  </button>
                </span>
              </li>
            );
          })}
        </ul>
      )}

      {!adding ? (
        <button
          type="button"
          onClick={() => {
            reset();
            setAdding(true);
          }}
          disabled={active.length === 0}
          className="mt-4 rounded-lg bg-gold/15 px-3 py-1.5 text-xs font-medium text-gold transition-colors hover:bg-gold/25 disabled:opacity-50"
        >
          + Add a holiday
        </button>
      ) : (
        <div id="holiday-form" className="mt-4 scroll-mt-24 rounded-xl border border-gold/40 bg-gold/5 p-3">
          {editing && (
            <p className="mb-2 text-xs font-medium text-gold">
              Editing {names[editing[0]!] ?? prettyDate(editing[0]!)} - saving replaces it
            </p>
          )}
          <label className="mb-3 flex flex-col gap-1 text-[11px] text-muted">
            Name (optional)
            <input
              type="text"
              value={name}
              maxLength={40}
              onChange={(e) => setName(e.target.value)}
              placeholder="Thanksgiving"
              className="w-full max-w-xs rounded-lg border border-subtle bg-charcoal-700 px-2 py-1.5 text-xs text-offwhite"
            />
          </label>
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1 text-[11px] text-muted">
              Dates (leave “to” blank for one day)
              <span className="flex flex-wrap items-center gap-1.5">
                <input
                  type="date"
                  min={today}
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  aria-label="First day"
                  className="rounded-lg border border-subtle bg-charcoal-700 px-2 py-1.5 text-xs text-offwhite"
                />
                <span className="px-0.5 text-muted">–</span>
                <input
                  type="date"
                  min={date || today}
                  value={dateTo}
                  onChange={(e) => setDateTo(e.target.value)}
                  aria-label="Last day (optional)"
                  className="rounded-lg border border-subtle bg-charcoal-700 px-2 py-1.5 text-xs text-offwhite"
                />
                {/* Staging is optional: Save prices the picker's dates too, so
                    the one-shot flow is still pick → save, no extra tap. */}
                <button
                  type="button"
                  onClick={stageDate}
                  disabled={!date}
                  className="rounded-lg border border-subtle px-2 py-1.5 text-xs text-muted transition-colors hover:border-gold/50 hover:text-gold disabled:opacity-40"
                >
                  + Add dates
                </button>
              </span>
            </label>
          </div>
          {dates.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {/* Contiguous days render as ONE chip - a staged Dec 25-31 is a
                  week, not seven pills - and ✕ removes the whole stretch. */}
              {collapseRuns(dates).map((run) => {
                const runDays = expandRange(run.from, run.to) ?? [run.from];
                const text =
                  run.from === run.to
                    ? prettyDate(run.from)
                    : `${prettyDate(run.from)} – ${prettyDate(run.to)}`;
                return (
                  <span
                    key={run.from}
                    className="inline-flex items-center gap-1 rounded-md border border-gold/40 bg-gold/10 px-2 py-0.5 text-[11px] text-gold"
                  >
                    {text}
                    <button
                      type="button"
                      onClick={() =>
                        setDates((cur) => cur.filter((x) => !runDays.includes(x)))
                      }
                      className="rounded px-0.5 text-muted transition-colors hover:text-danger-soft"
                      aria-label={`Remove ${text}`}
                    >
                      ✕
                    </button>
                  </span>
                );
              })}
            </div>
          )}

          <div className="mt-3 flex flex-wrap items-end justify-between gap-2">
            <p className="text-[11px] text-muted">Tap a service to add it, then set its price those days</p>
            {/* One tap for the common "the whole day is dearer" case. */}
            <button
              type="button"
              onClick={() =>
                setPrices((cur) =>
                  Object.keys(cur).length === active.length
                    ? {}
                    : Object.fromEntries(active.map((s) => [s.id, cur[s.id] ?? price])),
                )
              }
              className="min-h-[44px] text-[11px] text-muted underline transition-colors hover:text-gold"
            >
              {picked.size === active.length ? "Clear all" : "Select every service"}
            </button>
          </div>
          <ul className="mt-1 divide-y divide-subtle overflow-hidden rounded-xl border border-subtle bg-charcoal-800/40">
            {active.map((s) => {
              const on = picked.has(s.id);
              return (
                <li key={s.id} className="flex min-h-[52px] items-center gap-2 px-2.5 py-1.5">
                  <button
                    type="button"
                    onClick={() => toggle(s.id)}
                    aria-pressed={on}
                    className="flex min-h-[44px] min-w-0 flex-1 items-center gap-2.5 text-left"
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        "flex h-5 w-5 shrink-0 items-center justify-center rounded border text-[11px]",
                        on ? "border-gold bg-gold/20 text-gold" : "border-subtle",
                      )}
                    >
                      {on ? "✓" : ""}
                    </span>
                    <span className="min-w-0">
                      <span className={cn("block truncate text-sm", on ? "text-offwhite" : "text-muted")}>
                        {s.name}
                      </span>
                      {s.price !== null && (
                        <span className="block text-[11px] text-muted">
                          Usually ${Number(s.price).toFixed(0)}
                        </span>
                      )}
                    </span>
                  </button>
                  {on && (
                    <MoneyField
                      label={`${s.name} price those days`}
                      srOnlyLabel
                      value={prices[s.id] ?? ""}
                      onChange={(v) => setPrices((cur) => ({ ...cur, [s.id]: v }))}
                      placeholder={s.price !== null ? String(Number(s.price).toFixed(0)) : "75"}
                      className="w-28 shrink-0"
                      inputClassName="rounded-lg py-1.5 text-sm"
                    />
                  )}
                </li>
              );
            })}
          </ul>
          {picked.size > 1 && (
            <div className="mt-2 flex items-end gap-2">
              <MoneyField
                label="Same price for every checked service"
                value={price}
                onChange={setEvery}
                placeholder="75"
                className="w-32"
                inputClassName="rounded-lg py-1.5 text-xs"
              />
            </div>
          )}

          <div className="mt-3 flex gap-2">
            <button
              type="button"
              onClick={save}
              disabled={pending}
              className="rounded-lg bg-gold/20 px-3 py-1.5 text-xs font-semibold text-gold transition-colors hover:bg-gold/30 disabled:opacity-50"
            >
              {pending ? "Saving…" : editing ? "Save changes" : "Save holiday"}
            </button>
            <button
              type="button"
              onClick={reset}
              className="rounded px-2 py-1.5 text-xs text-muted transition-colors hover:text-offwhite"
            >
              Cancel
            </button>
          </div>
          {/* One date picked: its live view is a tap away, to set the times
              and the price of each opening that day - not just one price. */}
          {onOpenLiveView && singleDate && (
            <button
              type="button"
              onClick={() => {
                // The one price the checked services share, if they do.
                const typed = [...new Set(Object.values(prices))];
                const p = parsePrice(typed.length === 1 ? typed[0]! : price);
                onOpenLiveView([singleDate], name.trim() || undefined, p.ok ? p.value : null);
              }}
              className="mt-3 min-h-[44px] rounded-lg border border-gold/40 px-3 text-xs font-medium text-gold transition-colors hover:bg-gold/10"
            >
              Open live view
              <span className="ml-1 font-normal text-muted">- pick the times and the price of each opening that day</span>
            </button>
          )}
        </div>
      )}
    </ToolShell>
  );
}
