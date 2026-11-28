import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

/**
 * "Messaging clients isn't easily accessible."
 *
 * The composer was a card under the client list, so a shop with two thousand
 * clients scrolled the whole book to reach it. It has its own page now, and the
 * way in is at the top of Clients.
 */

const apiGet = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", () => ({ apiGet }));
vi.mock("@/lib/me", () => ({ getMe: async () => ({ ok: true, data: { rewardsEnabled: true } }) }));
const redirect = vi.hoisted(() =>
  vi.fn((to: string) => {
    throw new Error(`REDIRECT ${to}`);
  }),
);
vi.mock("next/navigation", () => ({ redirect }));
vi.mock("@/components/tour/DemoTour", () => ({ DemoTour: () => null }));
vi.mock("./ClientsControls", () => ({ ClientsControls: () => <div data-testid="controls" /> }));
vi.mock("./ClientsList", () => ({ ClientsList: () => <div data-testid="client-list" /> }));
vi.mock("./SavedByCard", () => ({ SavedByCard: () => null }));
vi.mock("./JoinRequestsCard", () => ({ JoinRequestsCard: () => null }));
const card = vi.hoisted(() => vi.fn());
vi.mock("./BroadcastCard", () => ({
  BroadcastCard: (props: unknown) => {
    card(props);
    return <div data-testid="composer" />;
  },
}));

import ClientsPage from "./page";
import MessagesPage from "./messages/page";

function answer(path: string) {
  if (path.startsWith("/api/dashboard/clients/duplicates")) return { ok: true, data: { total: 285 } };
  if (path.startsWith("/api/dashboard/clients/service-options")) return { ok: true, data: { options: [] } };
  if (path.startsWith("/api/dashboard/clients")) {
    return { ok: true, data: { clients: [], total: 2389, page: 1, pageCount: 96 } };
  }
  if (path.startsWith("/api/dashboard/saved-by")) return { ok: true, data: { total: 0, people: [] } };
  if (path.startsWith("/api/promos")) {
    return {
      ok: true,
      data: {
        promotions: [
          { id: "p1", title: "Gold week", description: "For regulars", code: "GOLD20", discountType: "PERCENT", discountValue: 20 },
        ],
      },
    };
  }
  return { ok: false };
}

describe("Clients: the way to messaging", () => {
  it("🔴 Message is in the header, above the list, and goes to the Messages page", async () => {
    apiGet.mockImplementation(async (p: string) => answer(p));
    render(await ClientsPage({ searchParams: {} }));
    const link = screen.getByTestId("message-clients");
    expect(link.getAttribute("href")).toBe("/dashboard/clients/messages");
    expect(link.textContent).toContain("Message");
    expect(link.closest("header")).not.toBeNull();
    const list = screen.getByTestId("client-list");
    expect(link.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("the composer is no longer under the list", async () => {
    apiGet.mockImplementation(async (p: string) => answer(p));
    render(await ClientsPage({ searchParams: {} }));
    expect(screen.queryByTestId("composer")).toBeNull();
  });

  it("the header still carries the count and the duplicates link", async () => {
    apiGet.mockImplementation(async (p: string) => answer(p));
    render(await ClientsPage({ searchParams: {} }));
    expect(screen.getByText("2,389 clients")).toBeTruthy();
    expect(screen.getByRole("link", { name: "285 possible duplicates" }).getAttribute("href")).toBe(
      "/dashboard/clients/duplicates",
    );
  });

  it("a promo link from before the move lands on the Messages page, with its tiers", async () => {
    apiGet.mockImplementation(async (p: string) => answer(p));
    await expect(ClientsPage({ searchParams: { promo: "p1", tiers: "GOLD" } })).rejects.toThrow(
      "REDIRECT /dashboard/clients/messages?promo=p1&tiers=GOLD",
    );
  });
});

describe("Messages page", () => {
  it("shows the composer, blank", async () => {
    apiGet.mockImplementation(async (p: string) => answer(p));
    card.mockClear();
    render(await MessagesPage({ searchParams: {} }));
    expect(screen.getByTestId("composer")).toBeTruthy();
    expect(card.mock.calls[0]![0]).toMatchObject({ rewardsEnabled: true, draft: null });
    expect(screen.getByRole("link", { name: "← Clients" }).getAttribute("href")).toBe("/dashboard/clients");
  });

  it("a promo's Email or notify opens it written out and aimed", async () => {
    apiGet.mockImplementation(async (p: string) => answer(p));
    card.mockClear();
    render(await MessagesPage({ searchParams: { promo: "p1", tiers: "GOLD" } }));
    const props = card.mock.calls[0]![0] as { draft: { subject: string; body: string; tiers: string[] } };
    expect(props.draft.subject).toBe("Gold week");
    expect(props.draft.body).toContain("GOLD20");
    expect(props.draft.tiers).toEqual(["GOLD"]);
  });

  it("an unknown promo opens it blank rather than failing", async () => {
    apiGet.mockImplementation(async (p: string) => answer(p));
    card.mockClear();
    render(await MessagesPage({ searchParams: { promo: "nope" } }));
    expect(card.mock.calls[0]![0]).toMatchObject({ draft: null });
  });
});
