import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NEUTRAL_VOCABULARY } from "@chairback/config/businessTypes";
import type { AgendaResponse, AgendaRow, ServiceRow, StaffRow } from "./page";

/**
 * Drick, 2026-11-28, three of four:
 *   "Did the no show button change?? I don't see it anywhere" (8:54, a 9:00 booking)
 *   "Undo for cancelled appointment also disappeared"
 *   "tips dont get added to the daily total"
 *
 * No-show is held until the start on purpose (#641), so the card now says
 * when it opens instead of hiding the button. Undo used to last 10 seconds in
 * the card's own state; it now lasts nearly the server's 10 minutes. Tips sit
 * beside the day's total and never inside it.
 */

const restore = vi.hoisted(() => vi.fn());
vi.mock("@/components/VocabProvider", () => ({
  useVocab: () => NEUTRAL_VOCABULARY,
  cap: (w: string) => w.charAt(0).toUpperCase() + w.slice(1),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("./actions", () => ({
  getWaitlistAction: vi.fn(async () => ({ ok: false })),
  getAgendaAction: vi.fn(async () => ({ ok: false })),
  getDashSlotsAction: vi.fn(async () => ({ ok: true, slots: [] })),
  getDaySpecialsAction: vi.fn(async () => ({ ok: true, specials: [] })),
  searchClientsAction: vi.fn(async () => ({ ok: true, clients: [] })),
  createAppointmentAction: vi.fn(async () => ({ ok: true })),
  noShowAppointmentAction: vi.fn(async () => ({ ok: true })),
  restoreAppointmentAction: restore,
  dismissAppointmentAction: vi.fn(async () => ({ ok: true })),
}));

const { BookingCalendar } = await import("./BookingCalendar");
const { offerUndo, resetUndoOffers, UNDO_WINDOW_MS } = await import("./undoCancel");

const TZ = "America/New_York";
const shopTime = (hhmm: string) => new Date(`2026-11-28T${hhmm}:00-05:00`).toISOString();
const SAM: StaffRow = { id: "stf1", name: "Sam", bio: null, imageUrl: null, active: true, sortOrder: 0 };
const services = [{ id: "svc1", name: "Cut", durationMin: 40, price: 70, active: true }] as unknown as ServiceRow[];

function row(over: Partial<AgendaRow>): AgendaRow {
  return {
    id: "appt-a",
    source: "appointment",
    start: shopTime("09:00"),
    end: shopTime("09:40"),
    clientName: "Angie",
    serviceName: "Cut",
    serviceId: "svc1",
    staffId: "stf1",
    serviceColor: null,
    price: 70,
    status: "upcoming",
    ...over,
  } as AgendaRow;
}

const toast = vi.fn();
function renderDay(agenda: AgendaRow[]) {
  const initial: AgendaResponse = { agenda, source: "appointment", timezone: TZ, categories: [] };
  return render(
    <BookingCalendar
      initial={initial}
      initialWaitlist={[]}
      onOpenWaitlist={() => {}}
      isNative
      staff={[SAM]}
      services={services}
      toast={toast}
    />,
  );
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], shouldAdvanceTime: true });
  vi.setSystemTime(new Date(shopTime("08:54")));
  Element.prototype.scrollIntoView = vi.fn() as typeof Element.prototype.scrollIntoView;
  window.scrollTo = vi.fn() as typeof window.scrollTo;
  toast.mockReset();
  restore.mockReset();
  resetUndoOffers();
});
afterEach(() => vi.useRealTimers());

describe("No-show before the start", () => {
  it("🔴 says when it opens instead of vanishing, then opens at the start", async () => {
    renderDay([row({})]);
    fireEvent.click(await screen.findByRole("button", { name: "Expand appointment for Angie" }));
    expect(screen.getByTestId("card-no-show-later").textContent).toBe("No-show at 9:00 AM");
    expect(screen.queryByTestId("card-no-show")).toBeNull();

    // 9:00 arrives with no poll and no tap: the card flips on its own.
    await act(async () => {
      vi.advanceTimersByTime(6 * 60_000 + 1_000);
    });
    expect(screen.getByTestId("card-no-show")).toBeTruthy();
    expect(screen.queryByTestId("card-no-show-later")).toBeNull();
  });
});

describe("Undo on a cancelled booking", () => {
  const canceled = row({ status: "canceled" });

  it("🔴 lasts well past the old 10 seconds, and is gone after the window", async () => {
    offerUndo("appt-a");
    renderDay([canceled]);
    // Opened for it: Undo lives in the expanded card.
    expect(await screen.findByRole("button", { name: "Undo" })).toBeTruthy();

    await act(async () => {
      vi.advanceTimersByTime(5 * 60_000);
    });
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();

    await act(async () => {
      vi.advanceTimersByTime(UNDO_WINDOW_MS);
    });
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    expect(screen.getByRole("button", { name: "Remove" })).toBeTruthy();
  });

  it("survives the card being remounted (paging away and back)", async () => {
    offerUndo("appt-a");
    const first = renderDay([canceled]);
    expect(await screen.findByRole("button", { name: "Undo" })).toBeTruthy();
    first.unmount();
    renderDay([canceled]);
    expect(await screen.findByRole("button", { name: "Undo" })).toBeTruthy();
  });

  it("a cancel from another session (nothing offered) shows only Remove", async () => {
    renderDay([canceled]);
    fireEvent.click(await screen.findByRole("button", { name: "Expand appointment for Angie" }));
    expect(screen.getByRole("button", { name: "Remove" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("a restore stops the offer", async () => {
    restore.mockResolvedValue({ ok: true });
    offerUndo("appt-a");
    renderDay([canceled]);
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(restore).toHaveBeenCalledWith("appt-a"));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Undo" })).toBeNull());
  });
});

describe("Tips beside the day's total", () => {
  it("🔴 shows the day's tips and keeps them out of the total", async () => {
    renderDay([
      row({ id: "t1", tip: 15 }),
      row({ id: "t2", start: shopTime("10:00"), end: shopTime("10:40"), clientName: "Bo", tip: 10 }),
    ]);
    const tips = await screen.findAllByText(/\+ \$25 tips/);
    expect(tips.length).toBeGreaterThan(0);
    // The total is the two prices, not prices plus tips.
    expect(screen.getAllByText("$140").length).toBeGreaterThan(0);
    expect(screen.queryByText("$165")).toBeNull();
  });

  it("no tips: no tips line", async () => {
    renderDay([row({})]);
    await screen.findByRole("button", { name: "Expand appointment for Angie" });
    expect(screen.queryByText(/tips/)).toBeNull();
  });
});
