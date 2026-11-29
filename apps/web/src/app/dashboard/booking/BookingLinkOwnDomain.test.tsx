import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NEUTRAL_VOCABULARY } from "@chairback/config/businessTypes";
import type { BookingShop, ConnectStatus } from "./page";

/**
 * "Instead of it saying ChairBack in the url for their booking it should say
 * the domain that they purchased."
 *
 * Calendar, Settings is where an owner copies the booking link and makes the
 * QR code. With a working domain of the shop's own, all three (the link on
 * show, Copy, the QR code) use it.
 *
 * 🔴 What must NOT move: tapping the link opens the owner's own preview, and
 * that stays on getchairback.com. The owner is signed in there and nowhere
 * else, so a preview on the shop's domain would lose the "back to dashboard"
 * bar and look signed out.
 */

const a = vi.hoisted(() => ({ copyText: vi.fn(), getShopQrAction: vi.fn() }));
vi.mock("@/lib/contactUri", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/contactUri")>()),
  copyText: a.copyText,
}));
vi.mock("./qrActions", () => ({ getShopQrAction: a.getShopQrAction }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/dashboard/booking",
}));
vi.mock("@/components/VocabProvider", () => ({
  useVocab: () => NEUTRAL_VOCABULARY,
  cap: (w: string) => w.charAt(0).toUpperCase() + w.slice(1),
}));
vi.mock("@/components/ui/Toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
// It loads the conflict count from the server the moment the screen mounts.
vi.mock("./conflictActions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./conflictActions")>()),
  listConflictsAction: vi.fn(async () => ({ ok: false as const })),
}));

const { BookingManager } = await import("./BookingManager");

const SHOP = {
  name: "Sharp Line",
  slug: "sharp-line",
  bookingMode: "native",
  bookingUrl: null,
  bookingLeadHours: 2,
  bookingLeadMinutes: 120,
  bookingMaxDays: 60,
  bookingBufferMin: 0,
  rescheduleCutoffHours: 24,
  cancelCutoffHours: 24,
  customerCanReschedule: true,
  customerCanCancel: true,
  waitlistEnabled: true,
  slotOpenedTextsEnabled: false,
  requireBookingApproval: false,
  approveNewClients: false,
  bookingGroupsFirst: false,
  pushReminder24hEnabled: true,
  pushReminder2hEnabled: false,
  walkInEnabled: false,
  walkInAcceptingNow: false,
  rewardsEnabled: false,
} as unknown as BookingShop;
const CONNECT: ConnectStatus = {
  acuityConnected: false,
  acuityNeedsReconnect: false,
  acuityAvailable: false,
  squareConnected: false,
  squareAvailable: false,
  squareSync: null,
};
const APP = "https://getchairback.com";

function settingsTab(shop: Partial<BookingShop>) {
  render(
    <BookingManager
      shop={{ ...SHOP, ...shop } as BookingShop}
      initialTab="Settings"
      appBase={APP}
      apiBase=""
      connect={CONNECT}
      initialStaff={[]}
      initialServices={[]}
      initialServiceGroups={[]}
      initialAddOns={[]}
      initialQuestions={[]}
      initialAgenda={{} as never}
      initialWaitlist={[]}
    />,
  );
}

beforeEach(() => {
  a.copyText.mockReset().mockResolvedValue(true);
  a.getShopQrAction.mockReset().mockResolvedValue({ ok: false });
});

describe("the booking link an owner hands out", () => {
  it("🔴 a shop with its own working domain: the link shown, Copy and the QR code all use it", async () => {
    settingsTab({ shareDomain: "sharplinestudio.com" });
    expect(screen.getByRole("link", { name: "sharplinestudio.com/book" })).toBeTruthy();
    expect(screen.queryByText(/getchairback\.com\/book\/sharp-line/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Copy your booking link" }));
    expect(a.copyText).toHaveBeenCalledWith("https://sharplinestudio.com/book");
    await screen.findByRole("status");

    fireEvent.click(screen.getByRole("button", { name: "Show my QR code" }));
    await waitFor(() => expect(a.getShopQrAction).toHaveBeenCalledWith("https://sharplinestudio.com/book"));
  });

  it("🔴 tapping the link still opens the owner's preview on getchairback.com", () => {
    settingsTab({ shareDomain: "sharplinestudio.com" });
    expect(screen.getByRole("link", { name: "sharplinestudio.com/book" }).getAttribute("href")).toBe(
      `${APP}/book/sharp-line?from=dashboard`,
    );
  });

  it("a shop with no domain keeps its getchairback.com link everywhere", async () => {
    settingsTab({ shareDomain: null });
    expect(
      screen.getByRole("link", { name: "getchairback.com/book/sharp-line" }).getAttribute("href"),
    ).toBe(`${APP}/book/sharp-line?from=dashboard`);

    fireEvent.click(screen.getByRole("button", { name: "Copy your booking link" }));
    expect(a.copyText).toHaveBeenCalledWith(`${APP}/book/sharp-line`);
    await screen.findByRole("status");

    fireEvent.click(screen.getByRole("button", { name: "Show my QR code" }));
    await waitFor(() => expect(a.getShopQrAction).toHaveBeenCalledWith(`${APP}/book/sharp-line`));
  });

  it("an older API that sends no shareDomain at all changes nothing", () => {
    settingsTab({});
    expect(screen.getByRole("link", { name: "getchairback.com/book/sharp-line" })).toBeTruthy();
  });
});
