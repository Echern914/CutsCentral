import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { KioskClient, tidyFirstName, walkInStateOf } from "./KioskClient";
import {
  kioskAppointmentCheckInAction,
  kioskChallengeAction,
  kioskResolveAction,
  type KioskShopData,
} from "./actions";

vi.mock("@/lib/nativeReady", () => ({ useSignalNativeReady: () => {} }));
vi.mock("./actions", () => ({
  kioskResolveAction: vi.fn(),
  kioskDeskWaitsAction: vi.fn(),
  kioskEstimateAction: vi.fn(),
  kioskChallengeAction: vi.fn(),
  kioskVerifyAction: vi.fn(),
  kioskCheckInAction: vi.fn(),
  kioskAppointmentCheckInAction: vi.fn(),
}));

/**
 * THE TABLET'S FIRST SCREEN, AND "I HAVE AN APPOINTMENT".
 *
 * Two kinds of people walk up. Someone who booked ahead says they are here
 * with a first name and four digits - no texted code, so it works with texting
 * off. Someone walking in needs the texted code; when that can't happen the
 * FIRST screen says so. Before this, a shop with texting off let a walk-in
 * type their whole number and then told them walk-ins were "paused".
 */

const base: KioskShopData = {
  shop: { name: "Fade Lab", logoUrl: null, accentColor: null, timezone: "America/New_York" },
  acceptingNow: true,
  setupComplete: true,
  textCheckIn: true,
  appointmentCheckIn: true,
  services: [{ id: "s1", name: "Fade", description: null, durationMin: 30, price: 40, color: null }],
  staff: [{ id: "b1", name: "Dre", imageUrl: null }],
  offerings: [{ serviceId: "s1", staffId: "b1" }],
  consent: { text: "Text me my place in line.", version: "v1" },
};

const resolveMock = vi.mocked(kioskResolveAction);
const findMock = vi.mocked(kioskAppointmentCheckInAction);
const challengeMock = vi.mocked(kioskChallengeAction);

const ok = <T,>(data: T) => ({ ok: true, status: 200, data, error: undefined });
const found = ok({
  ok: true as const,
  found: true,
  with: "Dre",
  // 2:30 in the afternoon, New York time.
  startsAt: "2026-06-10T18:30:00.000Z",
  timezone: "America/New_York",
  more: 0,
});

const shopIs = (over: Partial<KioskShopData>) =>
  resolveMock.mockResolvedValue(ok({ ...base, ...over }) as never);

beforeEach(() => {
  vi.clearAllMocks();
  window.location.hash = "#k=test-kiosk-token-abcdefgh";
  localStorage.clear();
  sessionStorage.clear();
  shopIs({});
  findMock.mockResolvedValue(found as never);
  challengeMock.mockResolvedValue(ok({ ok: true as const }) as never);
});

afterEach(() => {
  window.location.hash = "";
});

const apptButton = () => screen.findByRole("button", { name: /i have an appointment/i });

async function typeAndSubmit(name = "Marcus", digits = "0142") {
  fireEvent.click(await apptButton());
  fireEvent.change(screen.getByLabelText(/first name/i), { target: { value: name } });
  fireEvent.change(screen.getByLabelText(/last 4 digits/i), { target: { value: digits } });
  fireEvent.click(screen.getByRole("button", { name: /check me in/i }));
}

describe("a booked client checks in", () => {
  it("name + four digits -> who they are with, and when, in the shop's own time", async () => {
    render(<KioskClient />);
    await typeAndSubmit("  Marcus ", "0142");
    expect(await screen.findByText(/you're checked in, Marcus\./i)).toBeTruthy();
    const line = screen.getByText(/^With/).textContent ?? "";
    expect(line).toContain("Dre");
    expect(line).toContain("2:30 PM");
    expect(findMock).toHaveBeenCalledWith({
      token: "test-kiosk-token-abcdefgh",
      firstName: "Marcus",
      last4: "0142",
    });
    // No texted code was involved at any point.
    expect(challengeMock).not.toHaveBeenCalled();
  });

  it("🔴 greets a name typed in lower case with its capital - the tablet keyboard often gives none", async () => {
    render(<KioskClient />);
    await typeAndSubmit("marcus", "0142");
    expect(await screen.findByText(/You're checked in, Marcus\./)).toBeTruthy();
    // What was asked is still what they typed.
    expect(findMock).toHaveBeenCalledWith(expect.objectContaining({ firstName: "marcus" }));
  });

  it("tidyFirstName: capitals for all-lower or ALL-CAPS, a name's own mix left alone", () => {
    expect(tidyFirstName("marcus")).toBe("Marcus");
    expect(tidyFirstName("  MARCUS  ")).toBe("Marcus");
    expect(tidyFirstName("mary ann")).toBe("Mary Ann");
    expect(tidyFirstName("o'neil")).toBe("O'Neil");
    expect(tidyFirstName("jean-luc")).toBe("Jean-Luc");
    expect(tidyFirstName("josé")).toBe("José");
    expect(tidyFirstName("DeShawn")).toBe("DeShawn");
    expect(tidyFirstName("   ")).toBe("");
  });

  it("says so when their other bookings today were checked in with it", async () => {
    findMock.mockResolvedValue(ok({ ...found.data, more: 1 }) as never);
    render(<KioskClient />);
    await typeAndSubmit();
    expect(await screen.findByText(/your other booking today is checked in too/i)).toBeTruthy();
  });

  it("🔴 Done wipes the name and the digits for the next person", async () => {
    render(<KioskClient />);
    await typeAndSubmit();
    fireEvent.click(await screen.findByRole("button", { name: /^done$/i }));
    fireEvent.click(await apptButton());
    expect((screen.getByLabelText(/first name/i) as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText(/last 4 digits/i) as HTMLInputElement).value).toBe("");
    expect(screen.queryByText(/Dre/)).toBeNull();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it("the digits box takes four digits and nothing else, and neither box autofills", async () => {
    render(<KioskClient />);
    fireEvent.click(await apptButton());
    const digits = screen.getByLabelText(/last 4 digits/i) as HTMLInputElement;
    fireEvent.change(digits, { target: { value: "a1-4 2x99" } });
    expect(digits.value).toBe("1429");
    expect(digits.getAttribute("autocomplete")).toBe("off");
    expect(screen.getByLabelText(/first name/i).getAttribute("autocomplete")).toBe("off");
    // Three digits is not enough to ask.
    fireEvent.change(digits, { target: { value: "142" } });
    fireEvent.change(screen.getByLabelText(/first name/i), { target: { value: "Marcus" } });
    expect((screen.getByRole("button", { name: /check me in/i }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("🔴 a double tap asks once", async () => {
    let answer: (v: unknown) => void = () => {};
    findMock.mockImplementationOnce(() => new Promise((r) => (answer = r)) as never);
    render(<KioskClient />);
    fireEvent.click(await apptButton());
    fireEvent.change(screen.getByLabelText(/first name/i), { target: { value: "Marcus" } });
    fireEvent.change(screen.getByLabelText(/last 4 digits/i), { target: { value: "0142" } });
    const go = screen.getByRole("button", { name: /check me in/i });
    // 🔴 All three inside ONE act, so React cannot re-render between them. With
    // a click per act the button is already disabled by the second tap and the
    // test passes with the guard deleted - a real double tap lands before the
    // re-render, which is the whole reason the guard is a ref.
    act(() => {
      go.click();
      go.click();
      go.click();
    });
    answer(found);
    await screen.findByText(/you're checked in/i);
    expect(findMock).toHaveBeenCalledTimes(1);
  });

  it("the success screen clears itself for the next person", async () => {
    vi.useFakeTimers();
    try {
      render(<KioskClient />);
      await act(async () => {
        await vi.runOnlyPendingTimersAsync();
      });
      fireEvent.click(screen.getByRole("button", { name: /i have an appointment/i }));
      fireEvent.change(screen.getByLabelText(/first name/i), { target: { value: "Marcus" } });
      fireEvent.change(screen.getByLabelText(/last 4 digits/i), { target: { value: "0142" } });
      fireEvent.click(screen.getByRole("button", { name: /check me in/i }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
      expect(screen.getByText(/you're checked in/i)).toBeTruthy();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(13_000);
      });
      expect(screen.queryByText(/you're checked in/i)).toBeNull();
      expect(screen.getByRole("button", { name: /i have an appointment/i })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a miss", () => {
  it("🔴 is one line that does not say which half was wrong, and shows nobody's booking", async () => {
    findMock.mockResolvedValue(ok({ ok: true as const, found: false }) as never);
    render(<KioskClient />);
    await typeAndSubmit();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/couldn't find a booking for today with that name and number/i);
    expect(alert.textContent).toMatch(/front desk/i);
    expect(screen.queryByText(/you're checked in/i)).toBeNull();
    // Still on the form, so a typo can be fixed.
    expect((screen.getByLabelText(/first name/i) as HTMLInputElement).value).toBe("Marcus");
  });

  it("too many tries sends them to the front desk", async () => {
    findMock.mockResolvedValue({ ok: false, status: 429, data: null, error: "rate_limited" } as never);
    render(<KioskClient />);
    await typeAndSubmit();
    expect((await screen.findByRole("alert")).textContent).toMatch(/too many tries/i);
    expect(screen.queryByText(/you're checked in/i)).toBeNull();
  });

  it("an API failure never fakes a check-in", async () => {
    findMock.mockResolvedValue({ ok: false, status: 500, data: null, error: "boom" } as never);
    render(<KioskClient />);
    await typeAndSubmit();
    expect(await screen.findByText(/couldn't reach the shop's system/i)).toBeTruthy();
    expect(screen.queryByText(/you're checked in/i)).toBeNull();
  });
});

describe("what a walk-in is told on the FIRST screen", () => {
  it("texting on: both doors are open, and walking in still starts with the phone", async () => {
    render(<KioskClient />);
    await apptButton();
    fireEvent.click(screen.getByRole("button", { name: /i'm walking in/i }));
    expect(await screen.findByLabelText(/mobile number/i)).toBeTruthy();
  });

  it("🔴 texting off: no walk-in button to fail later - the front desk, said up front", async () => {
    shopIs({ textCheckIn: false });
    render(<KioskClient />);
    await apptButton();
    expect(screen.queryByRole("button", { name: /walking in/i })).toBeNull();
    expect(screen.getByText(/please see the front desk to join the line/i)).toBeTruthy();
    // Nothing on this screen asks for a phone number.
    expect(screen.queryByLabelText(/mobile number/i)).toBeNull();
  });

  it("walk-ins paused: booked clients can still check in", async () => {
    shopIs({ acceptingNow: false });
    render(<KioskClient />);
    await apptButton();
    expect(screen.getByText(/walk-ins are paused right now/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /walking in/i })).toBeNull();
    await typeAndSubmit();
    expect(await screen.findByText(/you're checked in/i)).toBeTruthy();
  });

  it("not set up for walk-ins: says what is missing, in staff's words", async () => {
    shopIs({ setupComplete: false, services: [] });
    render(<KioskClient />);
    await apptButton();
    expect(screen.getByText(/walk-ins aren't set up here yet/i)).toBeTruthy();
    expect(screen.getByText(/this shop has no services set up yet/i)).toBeTruthy();
  });

  it("an older API that cannot check a booking in: the screen it always had", async () => {
    const { appointmentCheckIn: _a, textCheckIn: _t, ...older } = base;
    resolveMock.mockResolvedValue(ok(older) as never);
    render(<KioskClient />);
    expect(await screen.findByRole("button", { name: /^check in$/i })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /i have an appointment/i })).toBeNull();
  });

  it("walkInStateOf: not set up wins over paused, paused over texting off", () => {
    expect(walkInStateOf(base)).toBe("open");
    expect(walkInStateOf({ ...base, textCheckIn: false })).toBe("no_text");
    expect(walkInStateOf({ ...base, textCheckIn: false, acceptingNow: false })).toBe("paused");
    expect(walkInStateOf({ ...base, acceptingNow: false, setupComplete: false })).toBe("not_ready");
    // An older API says nothing about texting: assume it works, as before.
    const { textCheckIn: _t, ...silent } = base;
    expect(walkInStateOf(silent)).toBe("open");
  });
});

describe("a tablet left open re-reads the shop when someone walks up", () => {
  it("a tap refreshes who is in and whether walk-ins are on", async () => {
    render(<KioskClient />);
    await apptButton();
    expect(resolveMock).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: /i'm walking in/i }));
    await waitFor(() => expect(resolveMock).toHaveBeenCalledTimes(2));
  });

  it("🔴 texting went off since the screen loaded: the walk-in is told now, not after typing a number", async () => {
    render(<KioskClient />);
    await apptButton();
    shopIs({ textCheckIn: false });
    fireEvent.click(screen.getByRole("button", { name: /i'm walking in/i }));
    expect(await screen.findByText(/please see the front desk to join the line/i)).toBeTruthy();
    expect(screen.queryByLabelText(/mobile number/i)).toBeNull();
  });

  it("a refresh that fails leaves the person who just tapped where they are", async () => {
    render(<KioskClient />);
    await apptButton();
    resolveMock.mockResolvedValue({ ok: false, status: 500, data: null, error: "boom" } as never);
    fireEvent.click(screen.getByRole("button", { name: /i have an appointment/i }));
    await waitFor(() => expect(resolveMock).toHaveBeenCalledTimes(2));
    expect(screen.getByLabelText(/last 4 digits/i)).toBeTruthy();
    expect(screen.queryByText(/couldn't reach the shop's system/i)).toBeNull();
  });

  it("pausing walk-ins mid-way does not throw a booked client off the form", async () => {
    render(<KioskClient />);
    await apptButton();
    shopIs({ acceptingNow: false });
    fireEvent.click(screen.getByRole("button", { name: /i have an appointment/i }));
    await waitFor(() => expect(resolveMock).toHaveBeenCalledTimes(2));
    expect(screen.getByLabelText(/last 4 digits/i)).toBeTruthy();
  });
});
