import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { FeatureSearch } from "./FeatureSearch";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
  usePathname: () => "/dashboard",
}));
vi.mock("@/lib/useIsNativeApp", () => ({ useIsNativeApp: () => false }));

/**
 * The Ctrl-K palette, as a person uses it: open it, type, read the first row.
 *
 * featureSearch.test.ts (config) proves the MATCHER ranks the right entry
 * first for the words people type. This proves the palette shows that
 * answer, says where it lives, leads with what this person opened last, and
 * - the one that matters most - never leaves them at a dead end.
 */

// Drick, 2026-11-28: "Assistant is also gone?" On a phone this button was a
// bare magnifying glass. It now carries the word, phones only (sm:hidden).
describe("the top bar button on a phone", () => {
  it("🔴 says Ask beside the icon, and keeps its accessible name", () => {
    render(<FeatureSearch role="OWNER" rewardsEnabled affiliateProgramEnabled />);
    const button = screen.getByRole("button", { name: "Search or ask (Ctrl+K)" });
    const label = within(button).getByTestId("ask-label");
    expect(label.textContent).toBe("Ask");
    expect(label.className).toContain("sm:hidden");
  });
});

function openPalette(role: "OWNER" | "MANAGER" = "OWNER") {
  render(<FeatureSearch role={role} rewardsEnabled affiliateProgramEnabled />);
  fireEvent.click(screen.getByRole("button", { name: "Search or ask (Ctrl+K)" }));
  return screen.getByRole("combobox", { name: "Search or ask" });
}

const firstOption = () => screen.getAllByRole("option")[0]!;

beforeEach(() => {
  push.mockReset();
  localStorage.clear();
});

describe("FeatureSearch", () => {
  it("finds a feature by the word people type and says which shelf it is on", () => {
    const input = openPalette();
    fireEvent.change(input, { target: { value: "tip" } });
    const row = firstOption();
    expect(within(row).getByText("Tips")).toBeTruthy();
    expect(within(row).getByText("Get paid")).toBeTruthy();
  });

  it("🔴 'affiliate' leads with Affiliates, not the entry that merely listed the word", () => {
    const input = openPalette();
    fireEvent.change(input, { target: { value: "affiliate" } });
    expect(within(firstOption()).getByText("Affiliates")).toBeTruthy();
  });

  it("the verb wrapper does not veto the noun: 'change tier' finds the tiers", () => {
    const input = openPalette();
    fireEvent.change(input, { target: { value: "change tier" } });
    expect(within(firstOption()).getByText("Loyalty status tiers")).toBeTruthy();
  });

  it("🔴 a query nothing matches is handed to the assistant, not dead-ended", () => {
    const input = openPalette();
    fireEvent.change(input, { target: { value: "zzzzqqq" } });
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    const ask = screen.getByRole("button", { name: /Ask the assistant about/ });
    fireEvent.click(ask);
    expect(push).toHaveBeenCalledWith("/dashboard/assistant?q=zzzzqqq");
  });

  it("words that DO match features can still be asked as a question", () => {
    // "Search or ask": a query like "deposits" finds the feature AND may be
    // a how-do-I, so the ask is offered under the matches too.
    const input = openPalette();
    fireEvent.change(input, { target: { value: "deposits" } });
    expect(screen.queryAllByRole("option").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Ask “deposits”" }));
    // No panel mounted here, so the full Assistant page takes the question.
    expect(push).toHaveBeenCalledWith("/dashboard/assistant?q=deposits");
  });

  it("🔴 with the Assistant panel on the page, the ask opens it right there", async () => {
    const { HelpBubble } = await import("@/components/help/HelpBubble");
    render(<HelpBubble />);
    const input = openPalette();
    fireEvent.change(input, { target: { value: "deposits" } });
    fireEvent.click(screen.getByRole("button", { name: "Ask “deposits”" }));
    // Answered in place: no navigation, the palette closed, the panel open
    // with the question already asked.
    expect(push).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: "Search or ask" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "Assistant" })).toBeTruthy();
    expect(screen.getByText("deposits")).toBeTruthy();
  });

  it("'help' reaches Contact support - unlisted in More, but typeable here", () => {
    const input = openPalette();
    fireEvent.change(input, { target: { value: "support" } });
    expect(within(firstOption()).getByText("Contact support")).toBeTruthy();
  });

  it("leads with what this person opened last, and remembers a new pick", () => {
    localStorage.setItem("cb.recentFeatures", JSON.stringify(["insights", "affiliates"]));
    const input = openPalette();
    const [first, second] = screen.getAllByRole("option");
    expect(within(first!).getByText("Insights & trends")).toBeTruthy();
    expect(within(first!).getByText("Recent")).toBeTruthy();
    expect(within(second!).getByText("Affiliates")).toBeTruthy();

    fireEvent.change(input, { target: { value: "tip" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(push).toHaveBeenCalledWith("/dashboard/payments#tips");
    expect(JSON.parse(localStorage.getItem("cb.recentFeatures")!)).toEqual([
      "tips",
      "insights",
      "affiliates",
    ]);
  });

  it("a recent this seat can no longer open simply drops out", () => {
    // billing is owner-only; the manager who inherits this browser must not
    // be handed a link that 403s.
    localStorage.setItem("cb.recentFeatures", JSON.stringify(["billing", "insights"]));
    openPalette("MANAGER");
    const first = firstOption();
    expect(within(first).getByText("Insights & trends")).toBeTruthy();
    expect(screen.queryByText("Plan & billing")).toBeNull();
  });

  it("survives storage being denied", () => {
    const spy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    try {
      const input = openPalette();
      fireEvent.change(input, { target: { value: "tip" } });
      expect(within(firstOption()).getByText("Tips")).toBeTruthy();
    } finally {
      spy.mockRestore();
    }
  });
});
