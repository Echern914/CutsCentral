import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { BroadcastCard } from "./BroadcastCard";
import {
  broadcastServiceOptionsAction,
  listBroadcastsAction,
  previewBroadcastAction,
  removeBroadcastAction,
  sendBroadcastAction,
} from "./broadcastActions";

vi.mock("./broadcastActions", () => ({
  listBroadcastsAction: vi.fn(async () => ({ ok: true, broadcasts: [] })),
  previewBroadcastAction: vi.fn(async () => ({
    ok: true,
    preview: {
      reachable: 3,
      considered: 3,
      emailsRemaining: null,
      limits: { subject: 60, body: 300 },
      skipped: [],
      blocker: null,
      channels: {
        push: { reachable: 3, skipped: [], unavailable: false },
        email: { reachable: 1, skipped: [], unavailable: false },
      },
      tierCounts: { GOLD: 2, SILVER: 0, BRONZE: 1 },
    },
  })),
  sendBroadcastAction: vi.fn(async () => ({ ok: true, recipients: 3 })),
  removeBroadcastAction: vi.fn(async () => ({ ok: true })),
  broadcastServiceOptionsAction: vi.fn(async () => ({
    ok: true,
    options: [
      { key: "id:svc1", label: "Fade", source: "menu", clients: 4 },
      { key: "name:braids", label: "Braids", source: "synced", clients: 1 },
    ],
  })),
}));
vi.mock("@/components/ui/Toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
const reload = vi.hoisted(() => vi.fn());
vi.mock("@/lib/reloadPage", () => ({ reloadPage: reload }));
// Every vocabulary word this card reads is a plain string; echo the key.
vi.mock("@/components/VocabProvider", () => ({
  useVocab: () => new Proxy({}, { get: (_t, key) => String(key) }),
}));

/** What was sent lives behind the Sent tab ("Sent", or "Sent · 3"). */
async function openSent() {
  fireEvent.click(await screen.findByRole("button", { name: /^Sent( · \d+)?$/ }));
}

/** A sent row is closed until tapped; its buttons and full text are inside. */
async function openRow(title: string) {
  const row = (await screen.findByText(title)).closest("button")!;
  fireEvent.click(row);
  return row.closest("li")!;
}

const sentRow = {
  channel: "push",
  audienceTiers: [],
  subject: "Gold week",
  body: "Free lineups",
  status: "SENT",
  recipientCount: 42,
  sentCount: 42,
  failedCount: 0,
  skippedCount: 0,
  pendingCount: 0,
  queuedAt: null,
  sentAt: null,
  createdAt: "2026-09-01T16:00:00Z",
};

/**
 * A tier is part of rewards. With rewards off the compose card offers only
 * "Everyone" and says why - the API refuses a tier audience either way, but a
 * barber should never be offered a button that can only be refused.
 */
describe("BroadcastCard audience", () => {
  it("offers Gold, Silver and Bronze while rewards are on", () => {
    render(<BroadcastCard rewardsEnabled />);
    expect(screen.getByText(/or just one rewards tier/i)).toBeTruthy();

    expect(screen.getByRole("button", { name: "Everyone" })).toBeTruthy();
    expect(screen.getByText("Or by rewards tier:")).toBeTruthy();
    for (const tier of ["Gold", "Silver", "Bronze"]) {
      expect(screen.getByRole("button", { name: new RegExp(`^${tier}`) })).toBeTruthy();
    }
    expect(screen.queryByText(/needs rewards turned on/i)).toBeNull();
  });

  it("says how many clients are in each tier, so an empty one is obvious", async () => {
    render(<BroadcastCard rewardsEnabled />);
    expect(await screen.findByRole("button", { name: "Gold · 2" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Silver · 0" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Bronze · 1" })).toBeTruthy();
  });

  it("counts the group on both channels", async () => {
    render(<BroadcastCard rewardsEnabled />);
    expect(await screen.findByText(/will get this notification/)).toBeTruthy();
    expect(screen.getByText("As an email: 1 of 3.")).toBeTruthy();
  });

  it("offers only Everyone while rewards are off, and says why", () => {
    render(<BroadcastCard rewardsEnabled={false} />);
    // No talk of loyalty groups a rewards-off shop doesn't have.
    expect(screen.queryByText(/loyalty group/i)).toBeNull();

    expect(screen.getByRole("button", { name: "Everyone" })).toBeTruthy();
    for (const tier of ["Gold", "Silver", "Bronze"]) {
      expect(screen.queryByRole("button", { name: new RegExp(`^${tier}`) })).toBeNull();
    }
    expect(screen.getByText(/needs rewards turned on/i)).toBeTruthy();
  });
});

/**
 * "Messaging clients isn't easily accessible": the page opens ready to write.
 * The message boxes come before the audience, so a long service list can never
 * push them down the screen again.
 */
describe("BroadcastCard opens ready to write", () => {
  it("🔴 the message boxes are there without a tap, and come before Who gets it", () => {
    render(<BroadcastCard rewardsEnabled />);
    const title = screen.getByLabelText("Notification title");
    const body = screen.getByLabelText("Message");
    const everyone = screen.getByRole("button", { name: "Everyone" });
    expect(screen.queryByRole("button", { name: "Write a message" })).toBeNull();
    // DOCUMENT_POSITION_FOLLOWING: the audience comes after the words.
    expect(title.compareDocumentPosition(everyone) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(body.compareDocumentPosition(everyone) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("the Sent tab says how many are in it", async () => {
    vi.mocked(listBroadcastsAction).mockResolvedValueOnce({
      ok: true,
      broadcasts: [
        { ...sentRow, id: "b1" },
        { ...sentRow, id: "b2" },
      ] as never,
    });
    render(<BroadcastCard rewardsEnabled />);
    expect(await screen.findByRole("button", { name: "Sent · 2" })).toBeTruthy();
  });

  it("with nothing sent, the Sent tab says so and leads back to writing", async () => {
    render(<BroadcastCard rewardsEnabled />);
    await openSent();
    expect(screen.getByText("Nothing sent yet.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Write a message" }));
    expect(screen.getByLabelText("Message")).toBeTruthy();
  });
});

describe("BroadcastCard history", () => {
  it("says which tiers a sent message was aimed at", async () => {
    vi.mocked(listBroadcastsAction).mockResolvedValueOnce({
      ok: true,
      broadcasts: [
        { ...sentRow, id: "b1", audienceTiers: ["SILVER", "GOLD"] },
        { ...sentRow, id: "b2", subject: "Everyone", audienceTiers: [] },
      ] as never,
    });
    render(<BroadcastCard rewardsEnabled />);
    await openSent();

    expect(await screen.findByText(/Gold and Silver members · 42 sent/)).toBeTruthy();
    // An everyone-message names no group.
    expect(screen.getAllByText(/members/)).toHaveLength(1);
  });

  /**
   * "It could be a little easier to navigate through past messages": every row
   * used to read as the title alone, and a shop that titles each one with its
   * own name saw the same line five times.
   */
  it("🔴 each row shows its words and when it went out, so two with one title differ", async () => {
    vi.mocked(listBroadcastsAction).mockResolvedValueOnce({
      ok: true,
      broadcasts: [
        { ...sentRow, id: "b1", subject: "Shop", body: "Last slot tomorrow", sentAt: "2026-09-26T16:00:00Z" },
        { ...sentRow, id: "b2", subject: "Shop", body: "Closed on Monday", sentAt: "2026-09-12T16:00:00Z" },
      ] as never,
    });
    render(<BroadcastCard rewardsEnabled />);
    await openSent();
    expect(await screen.findByText("Last slot tomorrow")).toBeTruthy();
    expect(screen.getByText("Closed on Monday")).toBeTruthy();
    expect(screen.getByText(/Sep 26/)).toBeTruthy();
    expect(screen.getByText(/Sep 12/)).toBeTruthy();
  });

  it("the row keeps the left-out number off the line, and says it in words once opened", async () => {
    vi.mocked(listBroadcastsAction).mockResolvedValueOnce({
      ok: true,
      broadcasts: [
        {
          ...sentRow,
          id: "b1",
          sentCount: 16,
          skippedCount: 2357,
          audienceServiceKeys: ["id:svc1"],
          audienceServiceLabels: ["Fade"],
        },
      ] as never,
    });
    render(<BroadcastCard rewardsEnabled />);
    await openSent();
    expect(await screen.findByText(/Had Fade · 16 sent/)).toBeTruthy();
    expect(screen.queryByText(/skipped/)).toBeNull();
    const li = await openRow("Gold week");
    expect(
      within(li).getByText(/2,357 other clientNounPlural didn't get it.*weren't in the group you picked/),
    ).toBeTruthy();
  });

  it("past the first few, the rest wait behind Show all and a search finds one", async () => {
    vi.mocked(listBroadcastsAction).mockResolvedValueOnce({
      ok: true,
      broadcasts: Array.from({ length: 8 }, (_, i) => ({
        ...sentRow,
        id: `b${i}`,
        subject: `Message ${i}`,
        body: i === 7 ? "Retwist special" : `Body ${i}`,
      })) as never,
    });
    render(<BroadcastCard rewardsEnabled />);
    await openSent();
    expect(await screen.findByText("Message 0")).toBeTruthy();
    expect(screen.queryByText("Message 7")).toBeNull();
    fireEvent.change(screen.getByLabelText("Search sent messages"), { target: { value: "retwist" } });
    expect(screen.getByText("Message 7")).toBeTruthy();
    expect(screen.queryByText("Message 0")).toBeNull();
    fireEvent.change(screen.getByLabelText("Search sent messages"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Show all 8" }));
    expect(screen.getByText("Message 7")).toBeTruthy();
    expect(screen.getByText("Message 0")).toBeTruthy();
  });
});

/**
 * "Edit to resend, or remove so it's not stuck there": a finished message can
 * be loaded back into the composer, or taken off the list. One still going out
 * offers neither.
 */
describe("BroadcastCard: Edit & resend, and Remove", () => {
  const sent = {
    id: "b9",
    channel: "push",
    audienceTiers: ["BRONZE"],
    subject: "Whats up!",
    body: "Two chairs open Friday",
    status: "SENT",
    recipientCount: 1,
    sentCount: 1,
    failedCount: 0,
    skippedCount: 0,
    pendingCount: 0,
    queuedAt: null,
    sentAt: null,
    createdAt: "2026-09-26T16:00:00Z",
  };

  it("Edit & resend opens the composer with that message, ready to change", async () => {
    vi.mocked(listBroadcastsAction).mockResolvedValueOnce({ ok: true, broadcasts: [sent] as never });
    vi.mocked(sendBroadcastAction).mockClear();
    render(<BroadcastCard rewardsEnabled />);
    await openSent();
    await openRow("Whats up!");
    fireEvent.click(screen.getByRole("button", { name: "Edit & resend" }));
    expect(screen.getByDisplayValue("Whats up!")).toBeTruthy();
    expect(screen.getByDisplayValue("Two chairs open Friday")).toBeTruthy();
    // Still the barber's call: nothing is sent by editing.
    expect(vi.mocked(sendBroadcastAction)).not.toHaveBeenCalled();
  });

  it("Remove asks first, then takes it off the list", async () => {
    vi.mocked(listBroadcastsAction).mockResolvedValueOnce({ ok: true, broadcasts: [sent] as never });
    vi.mocked(removeBroadcastAction).mockClear();
    render(<BroadcastCard rewardsEnabled />);
    await openSent();
    await openRow("Whats up!");
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(screen.getByText(/can't be taken back/)).toBeTruthy();
    // Asking is not removing.
    expect(vi.mocked(removeBroadcastAction)).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Yes, remove it" }));
    await waitFor(() => expect(vi.mocked(removeBroadcastAction)).toHaveBeenCalledWith("b9"));
    await waitFor(() => expect(screen.queryByText("Whats up!")).toBeNull());
  });

  it("Keep it removes nothing", async () => {
    vi.mocked(listBroadcastsAction).mockResolvedValueOnce({ ok: true, broadcasts: [sent] as never });
    vi.mocked(removeBroadcastAction).mockClear();
    render(<BroadcastCard rewardsEnabled />);
    await openSent();
    await openRow("Whats up!");
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
    expect(vi.mocked(removeBroadcastAction)).not.toHaveBeenCalled();
    expect(screen.getByText("Whats up!")).toBeTruthy();
    expect(screen.queryByText(/can't be taken back/)).toBeNull();
  });

  it("a message still going out offers neither", async () => {
    vi.mocked(listBroadcastsAction).mockResolvedValueOnce({
      ok: true,
      broadcasts: [{ ...sent, status: "SENDING", pendingCount: 1, sentCount: 0 }] as never,
    });
    render(<BroadcastCard rewardsEnabled />);
    await openSent();
    await openRow("Whats up!");
    expect(screen.queryByRole("button", { name: "Edit & resend" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
  });
});

/**
 * "Email or notify" on a promo lands here: the composer opens already written
 * out from the promo and aimed at the tiers picked there, ready to edit.
 */
describe("BroadcastCard from a promo", () => {
  const draft = { subject: "Gold week", body: "20% off. Show code GOLD20.", tiers: ["GOLD" as const] };

  it("opens written out and aimed", () => {
    render(<BroadcastCard rewardsEnabled draft={draft} />);
    expect((screen.getByLabelText("Notification title") as HTMLInputElement).value).toBe("Gold week");
    expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe("20% off. Show code GOLD20.");
    expect(screen.getByRole("button", { name: /^Gold/ }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Everyone" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("drops the tiers when rewards are off", () => {
    render(<BroadcastCard rewardsEnabled={false} draft={draft} />);
    expect(screen.getByRole("button", { name: "Everyone" }).getAttribute("aria-pressed")).toBe("true");
  });
});

describe("BroadcastCard email permission", () => {
  /** What the API really answers when nobody has a recorded yes (#515). */
  const nobodySaidYes = {
    reachable: 0,
    considered: 12,
    emailsRemaining: 500,
    limits: { subject: 120, body: 4000 },
    skipped: [{ reason: "not_permitted", count: 12, label: "Hasn't agreed to your marketing emails yet" }],
    blocker: { kind: "no_recipients", message: "Nobody in this group can be reached on that channel yet." },
    channels: {
      push: {
        reachable: 5,
        skipped: [{ reason: "no_app", count: 7, label: "Hasn't installed the app" }],
        unavailable: false,
      },
      email: {
        reachable: 0,
        skipped: [{ reason: "not_permitted", count: 12, label: "Hasn't agreed to your marketing emails yet" }],
        unavailable: false,
      },
    },
    tierCounts: { GOLD: 0, SILVER: 0, BRONZE: 0 },
  };

  async function withPreview(preview: unknown, run: () => Promise<void>) {
    const original = vi.mocked(previewBroadcastAction).getMockImplementation();
    vi.mocked(previewBroadcastAction).mockImplementation((async () => ({ ok: true, preview })) as never);
    try {
      await run();
    } finally {
      vi.mocked(previewBroadcastAction).mockImplementation(original!);
    }
  }

  it("🔴 at zero it still shows the count, the reason, and the channel that does reach them", async () => {
    await withPreview(nobodySaidYes, async () => {
      render(<BroadcastCard rewardsEnabled />);
      fireEvent.click(screen.getByRole("button", { name: /^Email/ }));
      expect(await screen.findByText(/has said yes to your marketing emails yet/)).toBeTruthy();
      expect(screen.getByText(/that reaches 5 of them/)).toBeTruthy();
      // The breakdown and both numbers are on screen, not hidden by the refusal.
      expect(screen.getByText(/12 · Hasn't agreed to your marketing emails yet/)).toBeTruthy();
      expect(screen.getByText(/will get this email/).textContent).toMatch(/^0 of 12/);
      expect(screen.getByText("As an app notification: 5 of 12.")).toBeTruthy();
      // Nothing to send to, so nothing to press.
      expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
    });
  });

  it("never gives a count for email the shop can't send yet", async () => {
    const noAddress = {
      ...nobodySaidYes,
      reachable: 4,
      skipped: [],
      blocker: { kind: "no_postal_address", message: "Add your shop's street address first." },
      channels: {
        push: nobodySaidYes.channels.push,
        email: { reachable: 4, skipped: [], unavailable: true },
      },
    };
    await withPreview(noAddress, async () => {
      render(<BroadcastCard rewardsEnabled />);
      fireEvent.click(screen.getByRole("button", { name: /^Email/ }));
      expect(await screen.findByText("This email can't be sent from your shop yet.")).toBeTruthy();
      expect(screen.getByText("Add your shop's street address first.")).toBeTruthy();
      expect(screen.queryByText(/will get this email/)).toBeNull();
    });
  });
});

/**
 * "Send it to everyone who had a fade": the By service picker. Each service
 * says how many had it; nothing picked sends nothing; the pick and the window
 * are what the preview and the send are asked about.
 */
describe("BroadcastCard by service", () => {
  it("lists services with their counts, and a synced name says where it came from", async () => {
    render(<BroadcastCard rewardsEnabled />);
    fireEvent.click(screen.getByRole("button", { name: "By service" }));
    expect(await screen.findByRole("button", { name: "Fade · 4" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Braids (from Acuity) · 1" })).toBeTruthy();
    expect(vi.mocked(broadcastServiceOptionsAction)).toHaveBeenLastCalledWith(365);
  });

  it("🔴 with nothing picked it counts nobody and cannot send", async () => {
    vi.mocked(previewBroadcastAction).mockClear();
    render(<BroadcastCard rewardsEnabled />);
    fireEvent.change(screen.getByLabelText("Notification title"), { target: { value: "Fade week" } });
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Book a fade" } });
    await waitFor(() => expect(vi.mocked(previewBroadcastAction)).toHaveBeenCalled());
    vi.mocked(previewBroadcastAction).mockClear();
    fireEvent.click(screen.getByRole("button", { name: "By service" }));
    expect(await screen.findByText(/Pick at least one service/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
    // Never asked about an empty pick - the API would refuse it anyway.
    expect(vi.mocked(previewBroadcastAction)).not.toHaveBeenCalled();
  });

  it("asks the preview about the pick and the window, and sends them", async () => {
    vi.mocked(previewBroadcastAction).mockClear();
    vi.mocked(sendBroadcastAction).mockClear();
    render(<BroadcastCard rewardsEnabled />);
    fireEvent.click(screen.getByRole("button", { name: "By service" }));
    fireEvent.click(await screen.findByRole("button", { name: "Fade · 4" }));
    await waitFor(() =>
      expect(vi.mocked(previewBroadcastAction)).toHaveBeenLastCalledWith({
        channel: "push",
        tiers: [],
        services: { keys: ["id:svc1"], sinceDays: 365 },
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Last 90 days" }));
    await waitFor(() => expect(vi.mocked(broadcastServiceOptionsAction)).toHaveBeenLastCalledWith(90));
    fireEvent.click(await screen.findByRole("button", { name: /^Gold/ }));
    await waitFor(() =>
      expect(vi.mocked(previewBroadcastAction)).toHaveBeenLastCalledWith({
        channel: "push",
        tiers: ["GOLD"],
        services: { keys: ["id:svc1"], sinceDays: 90 },
      }),
    );

    fireEvent.change(screen.getByLabelText("Notification title"), { target: { value: "Fade week" } });
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Book a fade" } });
    const sendButton = screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
    await waitFor(() => expect(sendButton.disabled).toBe(false));
    await screen.findByRole("button", { name: "Fade · 4" });
    fireEvent.click(sendButton);
    // 🔴 Send ASKS. Nothing has gone anywhere yet.
    expect(screen.getByText(/who had Fade\? This can't be undone\./)).toBeTruthy();
    expect(vi.mocked(sendBroadcastAction)).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Yes, send it" }));
    await waitFor(() =>
      expect(vi.mocked(sendBroadcastAction)).toHaveBeenLastCalledWith({
        channel: "push",
        tiers: ["GOLD"],
        services: { keys: ["id:svc1"], sinceDays: 90 },
        subject: "Fade week",
        body: "Book a fade",
      }),
    );
  });

  it("Everyone clears the service pick", async () => {
    render(<BroadcastCard rewardsEnabled />);
    fireEvent.click(screen.getByRole("button", { name: "By service" }));
    fireEvent.click(await screen.findByRole("button", { name: "Fade · 4" }));
    fireEvent.click(screen.getByRole("button", { name: "Everyone" }));
    expect(screen.getByRole("button", { name: "Everyone" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("button", { name: "Fade · 4" })).toBeNull();
  });

  it("history says which services a message was for", async () => {
    vi.mocked(listBroadcastsAction).mockResolvedValueOnce({
      ok: true,
      broadcasts: [
        {
          ...sentRow,
          id: "b1",
          audienceServiceKeys: ["id:svc1", "name:braids"],
          audienceServiceLabels: ["Fade", "Braids"],
          audienceSinceDays: 90,
          subject: "Fade week",
          body: "Book a fade",
          recipientCount: 5,
          sentCount: 5,
        },
      ] as never,
    });
    render(<BroadcastCard rewardsEnabled />);
    await openSent();
    expect(await screen.findByText(/Had Fade and Braids · 5 sent/)).toBeTruthy();
  });
});

/**
 * A shop that moved from another booking system can carry seventy service
 * names. Listed in full they were several screens of chips above the message
 * box. Now: the first few, a search, and the rest behind Show all.
 */
describe("BroadcastCard by service, with a long list", () => {
  const many = Array.from({ length: 10 }, (_, i) => ({
    key: `name:s${i}`,
    label: i === 9 ? "Retwist + Cut" : `Service ${i}`,
    source: "synced" as const,
    clients: 20 - i,
  }));

  async function withMany(run: () => Promise<void>) {
    const original = vi.mocked(broadcastServiceOptionsAction).getMockImplementation();
    vi.mocked(broadcastServiceOptionsAction).mockImplementation((async () => ({ ok: true, options: many })) as never);
    try {
      await run();
    } finally {
      vi.mocked(broadcastServiceOptionsAction).mockImplementation(original!);
    }
  }

  it("🔴 shows the first six, and Show all brings the rest", async () => {
    await withMany(async () => {
      render(<BroadcastCard rewardsEnabled />);
      fireEvent.click(screen.getByRole("button", { name: "By service" }));
      expect(await screen.findByRole("button", { name: "Service 0 (from Acuity) · 20" })).toBeTruthy();
      expect(within(screen.getByRole("group", { name: "Services" })).getAllByRole("button")).toHaveLength(6);
      expect(screen.queryByRole("button", { name: /^Retwist/ })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Show all 10 services" }));
      expect(within(screen.getByRole("group", { name: "Services" })).getAllByRole("button")).toHaveLength(10);
      expect(screen.getByRole("button", { name: /^Retwist/ })).toBeTruthy();
    });
  });

  it("🔴 the six on show are the ones most clients had, not whatever came first", async () => {
    // The API lists the menu first, so a menu item nobody has booked yet would
    // otherwise take a place ahead of an old service 40 clients had.
    const original = vi.mocked(broadcastServiceOptionsAction).getMockImplementation();
    vi.mocked(broadcastServiceOptionsAction).mockImplementation((async () => ({
      ok: true,
      options: [
        { key: "id:new", label: "Brand new service", source: "menu" as const, clients: 0 },
        ...many.slice(0, 8),
        { key: "name:big", label: "Old favourite", source: "synced" as const, clients: 40 },
      ],
    })) as never);
    try {
      render(<BroadcastCard rewardsEnabled />);
      fireEvent.click(screen.getByRole("button", { name: "By service" }));
      await screen.findByRole("button", { name: "Old favourite (from Acuity) · 40" });
      const listed = within(screen.getByRole("group", { name: "Services" })).getAllByRole("button");
      expect(listed).toHaveLength(6);
      expect(listed[0]!.getAttribute("aria-label")).toBe("Old favourite (from Acuity) · 40");
      expect(screen.queryByRole("button", { name: /^Brand new service/ })).toBeNull();
    } finally {
      vi.mocked(broadcastServiceOptionsAction).mockImplementation(original!);
    }
  });

  it("a search finds one past the fold", async () => {
    await withMany(async () => {
      render(<BroadcastCard rewardsEnabled />);
      fireEvent.click(screen.getByRole("button", { name: "By service" }));
      await screen.findByRole("button", { name: "Service 0 (from Acuity) · 20" });
      fireEvent.change(screen.getByLabelText("Search services"), { target: { value: "retw" } });
      const listed = within(screen.getByRole("group", { name: "Services" })).getAllByRole("button");
      expect(listed).toHaveLength(1);
      expect(listed[0]!.getAttribute("aria-label")).toBe("Retwist + Cut (from Acuity) · 11");
    });
  });

  it("🔴 a picked service is never folded away or searched out of sight", async () => {
    await withMany(async () => {
      render(<BroadcastCard rewardsEnabled />);
      fireEvent.click(screen.getByRole("button", { name: "By service" }));
      await screen.findByRole("button", { name: "Service 0 (from Acuity) · 20" });
      fireEvent.click(screen.getByRole("button", { name: "Show all 10 services" }));
      fireEvent.click(screen.getByRole("button", { name: /^Retwist/ }));
      fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
      // Folded again: the six, plus the pick.
      expect(screen.getByRole("button", { name: /^Retwist/ }).getAttribute("aria-pressed")).toBe("true");
      expect(within(screen.getByRole("group", { name: "Services" })).getAllByRole("button")).toHaveLength(7);
      fireEvent.change(screen.getByLabelText("Search services"), { target: { value: "Service 3" } });
      expect(screen.getByRole("button", { name: /^Retwist/ })).toBeTruthy();
    });
  });

  it("a short list has no search and no fold", async () => {
    render(<BroadcastCard rewardsEnabled />);
    fireEvent.click(screen.getByRole("button", { name: "By service" }));
    await screen.findByRole("button", { name: "Fade · 4" });
    expect(screen.queryByLabelText("Search services")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Show all/ })).toBeNull();
  });
});

/**
 * Send asks in the page now, not in a native box. A native confirm blocked a
 * second tap by itself; the page's own question does not, so the send carries
 * its own guard.
 */
describe("BroadcastCard send", () => {
  async function readyToSend() {
    render(<BroadcastCard rewardsEnabled />);
    fireEvent.change(screen.getByLabelText("Notification title"), { target: { value: "Friday" } });
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Two chairs open" } });
    const sendButton = screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
    await waitFor(() => expect(sendButton.disabled).toBe(false));
    return sendButton;
  }

  it("asks with the real number and the channel, and Not yet sends nothing", async () => {
    vi.mocked(sendBroadcastAction).mockClear();
    fireEvent.click(await readyToSend());
    expect(
      screen.getByText("Send an app notification to all 3 of your clientNounPlural? This can't be undone."),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Not yet" }));
    expect(vi.mocked(sendBroadcastAction)).not.toHaveBeenCalled();
    // Back to the one Send button, with the words still in the box.
    expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
    expect(screen.getByDisplayValue("Two chairs open")).toBeTruthy();
  });

  it("🔴 two taps on Yes, send it queue the message once", async () => {
    vi.mocked(sendBroadcastAction).mockClear();
    fireEvent.click(await readyToSend());
    const yes = screen.getByRole("button", { name: "Yes, send it" });
    fireEvent.click(yes);
    fireEvent.click(yes);
    await waitFor(() => expect(vi.mocked(sendBroadcastAction)).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByLabelText("Message")).toBeNull());
    expect(vi.mocked(sendBroadcastAction)).toHaveBeenCalledTimes(1);
  });

  it("once queued, it opens Sent, where the progress is", async () => {
    vi.mocked(listBroadcastsAction)
      .mockResolvedValueOnce({ ok: true, broadcasts: [] })
      .mockResolvedValueOnce({
        ok: true,
        broadcasts: [{ ...sentRow, id: "b1", subject: "Friday", body: "Two chairs open", status: "QUEUED", recipientCount: 3, sentCount: 0 }] as never,
      });
    fireEvent.click(await readyToSend());
    fireEvent.click(screen.getByRole("button", { name: "Yes, send it" }));
    expect(await screen.findByText(/queued for 3 clientNounPlural/)).toBeTruthy();
    expect(screen.getByText("Queued")).toBeTruthy();
  });
});

/**
 * A read that fails must say so. Each of these used to show as an answer:
 * no Recent messages at all, "0 of 0 will get this", "No services yet."
 */
describe("BroadcastCard when a read fails", () => {
  it("🔴 Sent says it couldn't load, never 'Nothing sent yet', and Try again reads again", async () => {
    vi.mocked(listBroadcastsAction).mockResolvedValueOnce({ ok: false, error: "failed" });
    render(<BroadcastCard rewardsEnabled />);
    await openSent();
    expect(await screen.findByText(/Couldn.t load your recent messages\./)).toBeTruthy();
    expect(screen.queryByText("Nothing sent yet.")).toBeNull();
    vi.mocked(listBroadcastsAction).mockResolvedValueOnce({
      ok: true,
      broadcasts: [{ ...sentRow, id: "b1", recipientCount: 4, sentCount: 4 }] as never,
    });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Gold week")).toBeTruthy();
    expect(screen.queryByText(/Couldn.t load your recent messages/)).toBeNull();
  });

  it("a page left open across a deploy offers Reload for Sent", async () => {
    // Next 14.2 resolves a call to a server action the new build lacks with
    // undefined (lib/loadAction.ts).
    vi.mocked(listBroadcastsAction).mockResolvedValueOnce(undefined as never);
    reload.mockClear();
    render(<BroadcastCard rewardsEnabled />);
    await openSent();
    fireEvent.click(await screen.findByRole("button", { name: "Reload" }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("🔴 a failed count is not '0 of 0 will get this'", async () => {
    vi.mocked(previewBroadcastAction).mockResolvedValueOnce({ ok: false, error: "failed" });
    render(<BroadcastCard rewardsEnabled />);
    expect(await screen.findByText(/Couldn.t load how many clientNounPlural get this\./)).toBeTruthy();
    expect(screen.queryByText(/will get this/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText(/will get this notification/)).toBeTruthy();
  });

  it("🔴 a failed service list is not 'No services yet.'", async () => {
    vi.mocked(broadcastServiceOptionsAction).mockResolvedValueOnce({ ok: false });
    render(<BroadcastCard rewardsEnabled />);
    fireEvent.click(screen.getByRole("button", { name: "By service" }));
    expect(await screen.findByText(/Couldn.t load your services\./)).toBeTruthy();
    expect(screen.queryByText("No services yet.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: "Fade · 4" })).toBeTruthy();
  });
});
