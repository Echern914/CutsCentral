import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DEMO } from "@chairback/config/demo";
import { DASHBOARD_TOUR_STEPS, DEMO_TOUR_STEPS } from "@chairback/config/demoTour";

const push = vi.hoisted(() => vi.fn());
const replace = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, replace }) }));
vi.mock("@/lib/useIsNativeApp", () => ({ useIsNativeApp: () => false }));

const { DemoTour } = await import("./DemoTour");
const { readTourStep, writeTourStep } = await import("./state");
const { TOURS, pathForTourRoute } = await import("./tourPaths");

/**
 * The guided tours, as a visitor from the landing page walks them: tapping
 * Next must always move forward, on to the last step, and the last button must
 * lead somewhere a visitor can use.
 *
 * Both tours were stuck in loops in production (2026-12-02): the client tour
 * fell from step 11 back to step 6, the dashboard tour bounced between 4 and 5.
 */
const stepOf = (id: string, steps = DEMO_TOUR_STEPS) => steps.findIndex((s) => s.id === id) + 1;

function visit(address: string) {
  window.history.replaceState(null, "", address);
}

/** Tap a button in the bubble and let the step change land. */
function tap(name: string | RegExp) {
  act(() => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
}

beforeEach(() => {
  cleanup();
  push.mockReset();
  replace.mockReset();
  window.sessionStorage.clear();
  visit("/");
  // jsdom has no layout: scrolling to an anchor is a no-op here.
  Element.prototype.scrollIntoView = () => {};
});

describe("a ?tour=N link", () => {
  it("starts the tour on its step", () => {
    visit(`/book/${DEMO.SHOP_SLUG}?tour=6`);
    render(<DemoTour route="book" />);
    expect(readTourStep("client")).toBe(6);
    expect(screen.getByRole("dialog")).toHaveAccessibleName(/step 6 of/);
  });

  it("is not read again when the page mounts the tour a second time", () => {
    // The booking page swaps to its confirmation screen, which renders its
    // own <DemoTour>, with the address still saying ?tour=6.
    const confirmation = stepOf("book-confirmation");
    expect(confirmation).toBeGreaterThan(6);
    visit(`/book/${DEMO.SHOP_SLUG}?tour=6`);
    const first = render(<DemoTour route="book" />);
    act(() => writeTourStep("client", confirmation));
    first.unmount();
    render(<DemoTour route="book" />);
    expect(readTourStep("client")).toBe(confirmation);
    expect(screen.getByRole("dialog")).toHaveAccessibleName(new RegExp(`step ${confirmation} of`));
  });

  it("restarts a tour that was ended, from the same link", () => {
    visit(`/s/${DEMO.SHOP_SLUG}?tour=1`);
    const first = render(<DemoTour route="shop" />);
    tap("End tour");
    expect(readTourStep("client")).toBeNull();
    first.unmount();
    render(<DemoTour route="shop" />);
    expect(readTourStep("client")).toBe(1);
  });
});

describe("Next", () => {
  it("moves within a page without navigating", () => {
    visit(`/s/${DEMO.SHOP_SLUG}?tour=1`);
    render(<DemoTour route="shop" />);
    tap("Next");
    expect(readTourStep("client")).toBe(2);
    expect(push).not.toHaveBeenCalled();
  });

  it("to another page navigates and leaves this page's step alone until it arrives", () => {
    // Writing the step first made this page snap back to its own first step
    // while the navigation was pending - the dashboard tour's 4 <-> 5 loop.
    const lastAgenda = DASHBOARD_TOUR_STEPS.map((s) => s.route).lastIndexOf("agenda") + 1;
    const next = DASHBOARD_TOUR_STEPS[lastAgenda]!;
    expect(next.route).not.toBe("agenda");
    visit(`/dashboard/booking?tour=${lastAgenda}`);
    render(<DemoTour tour="dashboard" route="agenda" />);
    tap("Next");
    expect(push).toHaveBeenCalledWith(`${TOURS.dashboard.pathFor(next.route)}?tour=${lastAgenda + 1}`);
    expect(readTourStep("dashboard")).toBe(lastAgenda);
    expect(screen.getByRole("dialog")).toHaveAccessibleName(new RegExp(`step ${lastAgenda} of`));
  });

  it("the page it lands on takes the step from the link", () => {
    const lastAgenda = DASHBOARD_TOUR_STEPS.map((s) => s.route).lastIndexOf("agenda") + 1;
    window.sessionStorage.setItem(TOURS.dashboard.storageKey, String(lastAgenda));
    visit(`/dashboard/clients?tour=${lastAgenda + 1}`);
    render(<DemoTour tour="dashboard" route={DASHBOARD_TOUR_STEPS[lastAgenda]!.route} />);
    expect(readTourStep("dashboard")).toBe(lastAgenda + 1);
  });
});

describe("where the client tour goes", () => {
  it("the punch-card steps live on the rewards view, not the shop page", () => {
    expect(pathForTourRoute("rewards")).toBe(`/r/${DEMO.MAGIC_TOKEN}/rewards`);
  });

  it("a visitor's last button leads to sign-up, never the sign-in page", () => {
    const last = DEMO_TOUR_STEPS.length;
    visit(`/r/${DEMO.MAGIC_TOKEN}/rewards?tour=${last}`);
    render(<DemoTour route="rewards" prospect />);
    tap(/Start free/);
    expect(push).toHaveBeenCalledWith("/signup");
    expect(readTourStep("client")).toBeNull();
  });

  it("a signed-in owner's last button goes back to their dashboard", () => {
    const last = DEMO_TOUR_STEPS.length;
    visit(`/r/${DEMO.MAGIC_TOKEN}/rewards?tour=${last}`);
    render(<DemoTour route="rewards" />);
    tap("Finish");
    expect(push).toHaveBeenCalledWith("/dashboard");
  });
});

describe("the bubble", () => {
  it("wears the dark theme's inks on every page", () => {
    visit(`/s/${DEMO.SHOP_SLUG}?tour=1`);
    render(<DemoTour route="shop" />);
    expect(screen.getByRole("dialog").closest('[data-theme="dark"]')).not.toBeNull();
  });
});
