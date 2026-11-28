import { describe, expect, it } from "vitest";
import { dayTotals } from "./dayTotals";
import type { AgendaRow } from "./page";

const DAY = "2026-08-26";

function at(hhmm: string, mins: number, over: Partial<AgendaRow> = {}): AgendaRow {
  const start = `${DAY}T${hhmm}:00.000Z`;
  return {
    id: `${hhmm}-${over.source ?? "appointment"}-${mins}`,
    source: "appointment",
    start,
    end: new Date(Date.parse(start) + mins * 60_000).toISOString(),
    clientName: "Sam Reed",
    serviceName: "Skin Fade",
    serviceColor: null,
    price: 40,
    status: "upcoming",
    ...over,
  };
}

const block = (hhmm: string, mins: number, over: Partial<AgendaRow> = {}) =>
  at(hhmm, mins, { source: "block", status: "blocked", price: null, ...over });

describe("dayTotals — money", () => {
  it("counts upcoming and completed, and splits done from to-come", () => {
    const t = dayTotals([
      at("13:00", 30, { price: 40, status: "completed" }),
      at("14:00", 30, { price: 60, status: "upcoming" }),
    ], Date.parse(`${DAY}T13:45:00.000Z`));
    expect(t.revenue).toBe(100);
    expect(t.doneRevenue).toBe(40);
    expect(t.toComeRevenue).toBe(60);
  });

  // The sweep now waits a day after the end before completing a booking (so a
  // no-show can still be marked): an ended one is still "upcoming" until then.
  it("🔴 a booking whose end has passed is done money, even before it is marked done", () => {
    const rows = [
      at("13:00", 30, { price: 40, status: "upcoming" }),
      at("14:00", 30, { price: 60, status: "upcoming" }),
    ];
    const t = dayTotals(rows, Date.parse(`${DAY}T14:10:00.000Z`));
    expect(t.revenue).toBe(100);
    expect(t.doneRevenue).toBe(40);
    expect(t.toComeRevenue).toBe(60);
    // Still in the chair at 14:10: to come until its end.
    expect(dayTotals(rows, Date.parse(`${DAY}T14:30:00.000Z`)).doneRevenue).toBe(100);
  });

  it("never counts canceled, and keeps pending out of the headline", () => {
    const t = dayTotals([
      at("13:00", 30, { price: 40, status: "canceled" }),
      at("14:00", 30, { price: 25, status: "pending" }),
    ]);
    expect(t.revenue).toBe(0);
    expect(t.pendingRevenue).toBe(25);
    // A cancellation is off the schedule; a request hasn't been accepted yet.
    expect(t.count).toBe(1);
  });

  it("earns nothing from a no-show but counts it", () => {
    const t = dayTotals([at("13:00", 30, { price: 40, status: "no_show" })]);
    expect(t.revenue).toBe(0);
    expect(t.noShowCount).toBe(1);
  });

  it("flags counted bookings with no price", () => {
    const t = dayTotals([at("13:00", 30, { price: null, status: "upcoming" })]);
    expect(t.unpricedCount).toBe(1);
    expect(t.revenue).toBe(0);
  });
});

describe("dayTotals — blocked minutes count the CHAIR, not the rows", () => {
  it("counts four identical blocks once", () => {
    // Drick's real day: Acuity held four identical 7:15-11:15 PM blocks and the
    // footer reported 16h off for a day with four hours taken. The chair can't
    // be blocked twice.
    const four = Array.from({ length: 4 }, (_, i) =>
      block("23:15", 240, { id: `dupe-${i}` }),
    );
    expect(dayTotals(four).blockedMin).toBe(240);
  });

  it("merges partially overlapping blocks", () => {
    const t = dayTotals([block("13:00", 120), block("14:00", 120)]);
    expect(t.blockedMin).toBe(180); // 1pm-4pm, not 4h
  });

  it("merges blocks that merely touch", () => {
    const t = dayTotals([block("13:00", 60), block("14:00", 60)]);
    expect(t.blockedMin).toBe(120);
  });

  it("still adds genuinely separate blocks", () => {
    const t = dayTotals([block("13:00", 60), block("17:00", 30)]);
    expect(t.blockedMin).toBe(90);
  });

  it("ignores a block with no end or a non-positive span", () => {
    const t = dayTotals([
      block("13:00", 60, { end: null }),
      block("15:00", 0),
      block("17:00", 30),
    ]);
    expect(t.blockedMin).toBe(30);
  });

  it("keeps blocks out of the booking count and the money", () => {
    const t = dayTotals([block("13:00", 60), at("15:00", 30, { price: 40 })]);
    expect(t.count).toBe(1);
    expect(t.revenue).toBe(40);
  });
});

describe("dayTotals — empty", () => {
  it("is all zeroes for a day with nothing on it", () => {
    const t = dayTotals([]);
    expect(t).toEqual({
      revenue: 0,
      doneRevenue: 0,
      toComeRevenue: 0,
      pendingRevenue: 0,
      unpricedCount: 0,
      noShowCount: 0,
      tips: 0,
      blockedMin: 0,
      count: 0,
    });
  });
});

// Drick, 2026-11-28: "tips dont get added to the daily total".
describe("dayTotals — tips", () => {
  it("🔴 adds the day's tips, and keeps them out of revenue", () => {
    const t = dayTotals([
      at("13:00", 30, { price: 40, status: "completed", tip: 8 }),
      at("14:00", 30, { price: 60, status: "upcoming", tip: 12.5 }),
      at("15:00", 30, { price: 50, status: "upcoming" }),
    ]);
    expect(t.tips).toBe(20.5);
    expect(t.revenue).toBe(150);
  });

  // Insights adds a tip whatever became of the booking (readVisitTips has no
  // status filter): the money arrived. The day must quote the same figure.
  it("counts a tip on a no-show or a cancelled booking, as Insights does", () => {
    const t = dayTotals([
      at("13:00", 30, { status: "no_show", tip: 5 }),
      at("14:00", 30, { status: "canceled", tip: 3 }),
    ]);
    expect(t.tips).toBe(8);
    expect(t.revenue).toBe(0);
  });

  it("a block never carries a tip into the total", () => {
    const t = dayTotals([block("13:00", 60, { tip: 99 })]);
    expect(t.tips).toBe(0);
  });
});
