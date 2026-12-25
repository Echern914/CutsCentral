import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import type { BookShopData } from "./page";
import { dayPriceLabel, timePriceLabel } from "./dayPrice";

/**
 * THE ROW'S PRICE MATCHES THE TIMES UNDER IT. A barber made a whole Friday
 * special at $100; the service's row still read "$60" over five buttons
 * reading "Special day · $100". "It should match, to eliminate confusion."
 */

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn(), refresh: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/book/sample-studio",
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("./actions", () => ({
  bookAction: vi.fn(),
  bookingStatusAction: vi.fn(),
  cardSavedAction: vi.fn(),
  getDayBundlesAction: vi.fn(),
  getMergedSlotsAction: vi.fn(),
  getOpenDaysAction: vi.fn(),
  getUpgradesAction: vi.fn(),
  joinWaitlistAction: vi.fn(),
  resumeCheckoutAction: vi.fn(),
  requestSavedCardCodeAction: vi.fn(),
  verifySavedCardCodeAction: vi.fn(),
}));

vi.mock("./PaymentStep", () => ({
  PaymentStep: () => <p>stub card form</p>,
}));

const special = (price: number) => ({ targeted: { price } });

describe("dayPriceLabel", () => {
  it("🔴 every time is a special: the special's price, not the menu's", () => {
    expect(dayPriceLabel({ price: 60, slots: [special(100), special(100)] })).toBe("$100");
  });

  it("🔴 a special beside ordinary times: both ends of the range", () => {
    expect(dayPriceLabel({ price: 60, slots: [{}, special(100)] })).toBe("$60-$100");
    // A discount special goes first: lowest to highest, not menu to special.
    expect(dayPriceLabel({ price: 60, slots: [{}, special(40)] })).toBe("$40-$60");
  });

  it("a time-of-day price counts too, alone or in a range", () => {
    expect(dayPriceLabel({ price: 45, slots: [{ price: 65 }] })).toBe("$65");
    expect(dayPriceLabel({ price: 45, slots: [{}, { price: 65 }] })).toBe("$45-$65");
  });

  it("ordinary times: the day's price, once", () => {
    expect(dayPriceLabel({ price: 60, slots: [{}, {}] })).toBe("$60");
    expect(dayPriceLabel({ price: 22.5, slots: [{}] })).toBe("$22.50");
  });

  it("no times this day: the menu price, as before", () => {
    expect(dayPriceLabel({ price: 60, slots: [] })).toBe("$60");
    expect(dayPriceLabel({ price: null, slots: [] })).toBeNull();
  });

  it("🔴 a time priced in the shop is never given a figure", () => {
    expect(dayPriceLabel({ price: null, slots: [{}, special(100)] })).toBeNull();
    expect(dayPriceLabel({ price: 60, slots: [{}, { price: null }] })).toBe("$60");
    // Unpriced service, but every time today is a priced special.
    expect(dayPriceLabel({ price: null, slots: [special(100)] })).toBe("$100");
  });
});

describe("timePriceLabel", () => {
  it("one price all day: ordinary times stay bare, the row says it", () => {
    expect(timePriceLabel({ price: 60, slots: [{}, {}] }, {})).toBeNull();
  });

  it("🔴 the row is a range: every ordinary time says its own price", () => {
    // "$40-$100" names both specials and not the $60 most times cost.
    const day = { price: 60, slots: [special(40), {}, special(100)] };
    expect(dayPriceLabel(day)).toBe("$40-$100");
    expect(timePriceLabel(day, {})).toBe("$60");
    // A special prints its own label and price already.
    expect(timePriceLabel(day, special(40))).toBeNull();
  });

  it("a time-of-day price shows whatever the row says, and an unpriced time never gets one", () => {
    expect(timePriceLabel({ price: 45, slots: [{ price: 65 }] }, { price: 65 })).toBe("$65");
    expect(timePriceLabel({ price: 45, slots: [{}, { price: null }] }, { price: null })).toBeNull();
    expect(timePriceLabel({ price: null, slots: [{}, special(100)] }, {})).toBeNull();
  });
});

const { BookingClient } = await import("./BookingClient");
const actions = await import("./actions");

const DAY = new Date(Date.now() + 4 * 86_400_000).toISOString().slice(0, 10);
const at = (h: number) => `${DAY}T${h}:00:00.000Z`;

const data = {
  shop: {
    name: "Sample Studio",
    slug: "sample-studio",
    timezone: "UTC",
    logoUrl: null,
    accentColor: null,
    instagramHandle: null,
    bookingLeadHours: 1,
    bookingMaxDays: 60,
    payDirect: null,
    payment: null,
  },
  staff: [{ id: "stf_1", name: "Sam", bio: null, imageUrl: null }],
  services: [
    {
      id: "svc_1",
      name: "Standard visit",
      description: null,
      imageUrl: null,
      color: null,
      durationMin: 30,
      price: 60,
      priceOverrides: {},
      priceRange: { min: 60, max: 60 },
      durationOverrides: {},
      durationRange: { min: 30, max: 30 },
      timeOverrides: [],
      serviceGroupId: null,
      groupSortOrder: 0,
    },
  ],
  groups: [],
  openWeekdays: [0, 1, 2, 3, 4, 5, 6],
  offerings: [{ serviceId: "svc_1", staffId: "stf_1" }],
  targetedSlots: [],
  addOns: [],
  questions: [],
} as unknown as BookShopData;

describe("the service row on the booking page", () => {
  beforeEach(() => {
    vi.mocked(actions.getUpgradesAction).mockResolvedValue(null as never);
    vi.mocked(actions.getOpenDaysAction).mockResolvedValue({
      ok: true,
      data: {
        timezone: "UTC",
        scanDays: 60,
        openDays: [DAY],
        soonest: { date: DAY, startsAt: at(15), serviceId: "svc_1", staffIds: ["stf_1"] },
      },
    } as never);
    vi.mocked(actions.getDayBundlesAction).mockResolvedValue({
      ok: true,
      data: {
        timezone: "UTC",
        date: DAY,
        bundles: [],
        ungrouped: [
          {
            id: "svc_1",
            name: "Standard visit",
            description: null,
            imageUrl: null,
            color: null,
            durationMin: 30,
            price: 60,
            slots: [15, 16].map((h) => ({
              startsAt: at(h),
              staffIds: ["stf_1"],
              targeted: { id: `tsl_${h}`, price: 100, label: "Special day" },
            })),
          },
        ],
      },
    } as never);
  });

  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  it("🔴 a day of $100 specials reads $100 in the row, and $60 nowhere", async () => {
    const { container } = render(<BookingClient data={data} />);
    // Read together: the page loads the day more than once on open, and the
    // rows step aside for "Checking the day's openings" in between.
    await waitFor(
      () => {
        expect(container.querySelector('[data-qa="day-row-price"]')?.textContent).toBe("$100");
        expect(container.textContent).toContain("Special day · $100");
        expect(container.textContent).not.toContain("$60");
      },
      { timeout: 3000 },
    );
  });

  it("🔴 a $40 and a $100 special around ordinary times: the ordinary ones say $60", async () => {
    const day = (await vi.mocked(actions.getDayBundlesAction)({} as never)) as unknown as {
      data: { ungrouped: { slots: unknown[] }[] };
    };
    day.data.ungrouped[0]!.slots = [
      { startsAt: at(15), staffIds: ["stf_1"], targeted: { id: "tsl_a", price: 40, label: "Early bird" } },
      { startsAt: at(16), staffIds: ["stf_1"] },
      { startsAt: at(20), staffIds: ["stf_1"], targeted: { id: "tsl_b", price: 100, label: "After hours" } },
    ];
    vi.mocked(actions.getDayBundlesAction).mockResolvedValue(day as never);
    const { container } = render(<BookingClient data={data} />);
    await waitFor(
      () => {
        expect(container.querySelector('[data-qa="day-row-price"]')?.textContent).toBe("$40-$100");
        const ordinary = [...container.querySelectorAll("button")].find((b) => b.textContent?.startsWith("4:00"));
        expect(ordinary?.textContent).toContain("$60");
      },
      { timeout: 3000 },
    );
  });
});
