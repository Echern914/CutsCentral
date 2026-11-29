import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ShopPageData } from "@/app/s/[slug]/page";
import type { ShopPageSettings } from "./page";

const save = vi.hoisted(() => vi.fn(async (_input: unknown) => ({ ok: true })));
// The live preview is the public page component; what matters here is the
// DATA it is handed, so the mock keeps the last payload and renders nothing.
const preview = vi.hoisted(() => ({ last: null as ShopPageData | null }));
vi.mock("./actions", () => ({ savePageAction: save }));
vi.mock("@/components/ui/Toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("./LivePreview", () => ({
  LivePreview: ({ data }: { data: ShopPageData }) => {
    preview.last = data;
    return null;
  },
}));

const { PageEditor } = await import("./PageEditor");

/**
 * "Gotta figure out how to add my address but not have it on Google."
 *
 * The switch sits with the address fields, says who still gets the street,
 * and saves as one field - the editor diff-saves, so turning privacy on must
 * not re-send (or clobber) the address itself.
 */

function settings(over: Partial<ShopPageSettings> = {}): ShopPageSettings {
  return {
    name: "Home Studio",
    slug: "home-studio",
    industry: "barber",
    serviceNoun: null,
    publicPageEnabled: true,
    theme: "classic",
    bio: null,
    logoUrl: null,
    accentColor: null,
    heroImageUrl: null,
    instagramHandle: null,
    googleReviewUrl: null,
    hoursText: null,
    addressStreet: "123 Main St",
    addressCity: "Wilmington",
    addressRegion: "DE",
    addressPostal: "19801",
    addressPrivate: false,
    gallery: [],
    fontKey: null,
    layoutStyle: null,
    sectionOrder: [],
    rewardsWelcome: null,
    rewardsSections: [],
    takesRequests: false,
    waitlistEnabled: false,
    notifyPhone: null,
    bookingUrl: null,
    bookingMode: "native",
    punchesPerVisit: 1,
    ...over,
  };
}

const privacySwitch = () =>
  screen.getByRole("switch", { name: "Keep my street address private" });

beforeEach(() => {
  save.mockClear();
  preview.last = null;
});

/**
 * "Instead of it saying ChairBack in the url ... it should say the domain that
 * they purchased." The page link an owner copies from here is that domain,
 * once it works. Open stays on getchairback.com: it is the owner's own
 * preview, and they are signed in there and nowhere else.
 */
describe("the page link the owner hands out", () => {
  const writeText = vi.fn(async (_text: string) => undefined);
  beforeEach(() => {
    writeText.mockClear();
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  });
  const openLink = () => screen.getByRole("link", { name: "Open" });

  it("no domain: the getchairback.com link is shown and copied", () => {
    render(<PageEditor settings={settings()} appBase="https://app.test" />);
    expect(screen.getByTestId("public-link").textContent).toBe("https://app.test/s/home-studio");
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(writeText).toHaveBeenCalledWith("https://app.test/s/home-studio");
    expect(openLink().getAttribute("href")).toBe("https://app.test/s/home-studio?from=dashboard");
  });

  it("🔴 a working domain of the shop's own is the link shown and copied", () => {
    render(<PageEditor settings={settings({ shareDomain: "homestudio.example" })} appBase="https://app.test" />);
    expect(screen.getByTestId("public-link").textContent).toBe("https://homestudio.example");
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(writeText).toHaveBeenCalledWith("https://homestudio.example");
  });

  it("🔴 a long link cannot widen the screen: the column it sits in is allowed to shrink", () => {
    // The link is one unbroken line. On a phone a long one pushed every card
    // on this screen past the right edge, and the page scrolled sideways.
    render(<PageEditor settings={settings({ slug: "a-very-long-shop-handle-indeed" })} appBase="https://app.test" />);
    expect(screen.getByTestId("page-controls").className).toMatch(/\bmin-w-0\b/);
    expect(screen.getByTestId("public-link").className).toMatch(/\btruncate\b/);
    expect(screen.getByTestId("public-link").parentElement!.className).toMatch(/\bmin-w-0\b/);
  });

  it("🔴 Open still previews on getchairback.com, where the owner is signed in", () => {
    render(<PageEditor settings={settings({ shareDomain: "homestudio.example" })} appBase="https://app.test" />);
    expect(openLink().getAttribute("href")).toBe("https://app.test/s/home-studio?from=dashboard");
  });
});

describe("keeping the street address private", () => {
  it("is off for a public address, and says who still gets the street", () => {
    render(<PageEditor settings={settings()} appBase="https://app.test" />);
    expect(privacySwitch()).toHaveAttribute("aria-checked", "false");
    expect(
      screen.getByText(/Clients still get the full address in their booking confirmation/),
    ).toBeInTheDocument();
    // The old label promised Google the whole address, unconditionally.
    expect(screen.queryByText(/helps you show up on Google\)/)).toBeNull();
    expect(preview.last?.addressStreet).toBe("123 Main St");
  });

  it("🔴 on: saves the flag alone, and the preview loses the street and ZIP", async () => {
    render(<PageEditor settings={settings()} appBase="https://app.test" />);
    fireEvent.click(privacySwitch());
    expect(privacySwitch()).toHaveAttribute("aria-checked", "true");
    expect(preview.last).toMatchObject({
      addressStreet: null,
      addressCity: "Wilmington",
      addressRegion: "DE",
      addressPostal: null,
    });

    fireEvent.click(screen.getByRole("button", { name: "Save page" }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    // Diff-save: exactly the one field that changed - the stored address is
    // untouched, which is what makes this visibility and not deletion.
    expect(save.mock.calls[0]![0]).toEqual({ addressPrivate: true });
  });

  it("reads a saved private address back as on", () => {
    render(<PageEditor settings={settings({ addressPrivate: true })} appBase="https://app.test" />);
    expect(privacySwitch()).toHaveAttribute("aria-checked", "true");
    // The owner still sees - and can edit - the street being kept private.
    expect(screen.getByDisplayValue("123 Main St")).toBeInTheDocument();
    expect(preview.last?.addressStreet).toBeNull();
  });

  it("an API that predates the flag reads as off, with nothing to save", () => {
    render(
      <PageEditor settings={settings({ addressPrivate: undefined })} appBase="https://app.test" />,
    );
    expect(privacySwitch()).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("button", { name: "Save page" })).toBeDisabled();
  });
});

/**
 * Every shop's page is Studio (ShopPageClient), so there is no design to pick;
 * a shop that had picked one opens with nothing to save. A photo can still say
 * what it shows and who did it.
 */
describe("the page layout", () => {
  it("🔴 there is no design picker, and a shop that had picked one has nothing to save", () => {
    render(<PageEditor settings={settings({ pageDesign: "grid" })} appBase="https://app.test" />);
    expect(screen.queryByRole("group", { name: "Page design" })).toBeNull();
    expect(screen.queryByText("Page design")).toBeNull();
    expect(screen.getByRole("button", { name: "Save page" })).toBeDisabled();
  });

  it("🔴 the new look is every shop's page until the barber picks Original", async () => {
    render(<PageEditor settings={settings()} appBase="https://app.test" />);
    const look = screen.getByRole("radiogroup", { name: "Page look" });
    expect(within(look).getByRole("radio", { name: "New" })).toHaveAttribute("aria-checked", "true");
    expect(preview.last?.originalLayout).toBe(false);
    // The services switch belongs to the new look.
    expect(screen.getByText("Services")).toBeInTheDocument();

    fireEvent.click(within(look).getByRole("radio", { name: "Original" }));
    expect(within(look).getByRole("radio", { name: "Original" })).toHaveAttribute("aria-checked", "true");
    expect(preview.last?.originalLayout).toBe(true);
    expect(screen.queryByText("Services")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Save page" }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0]![0]).toEqual({ pageOriginalLayout: true });
  });

  it("reads a saved Original look back, and switching to New saves just that", async () => {
    render(<PageEditor settings={settings({ pageOriginalLayout: true })} appBase="https://app.test" />);
    const look = screen.getByRole("radiogroup", { name: "Page look" });
    expect(within(look).getByRole("radio", { name: "Original" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(within(look).getByRole("radio", { name: "New" }));
    fireEvent.click(screen.getByRole("button", { name: "Save page" }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0]![0]).toEqual({ pageOriginalLayout: false });
  });

  it("🔴 Directions is off until switched on, and saves alone", async () => {
    render(<PageEditor settings={settings()} appBase="https://app.test" />);
    const directions = screen.getByRole("switch", { name: "Directions button on my page" });
    expect(directions).toHaveAttribute("aria-checked", "false");
    expect(preview.last?.showDirections).toBe(false);
    fireEvent.click(directions);
    expect(preview.last?.showDirections).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Save page" }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0]![0]).toEqual({ pageShowsDirections: true });
  });

  it("🔴 a photo's tags save with it; the preview keeps only tags a client could book", async () => {
    const menu = {
      services: [
        { id: "svc-cut", name: "Haircut", description: null, imageUrl: null, durationMin: 30, price: 35, active: true, visibility: "public" },
        { id: "svc-private", name: "Private", description: null, imageUrl: null, durationMin: 60, price: 90, active: true, visibility: "hidden" },
      ],
      staff: [
        { id: "st-a", name: "Marcus", imageUrl: null, active: true },
        { id: "st-b", name: "Dre", imageUrl: null, active: true },
      ],
    };
    render(
      <PageEditor
        settings={settings({ gallery: [{ url: "https://img.test/1.jpg", addedAt: "2026-09-01T00:00:00.000Z" }] })}
        menu={menu}
        appBase="https://app.test"
      />,
    );
    fireEvent.change(screen.getByRole("combobox", { name: "Service in photo 1" }), { target: { value: "svc-cut" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Who did photo 1" }), { target: { value: "st-b" } });
    expect(preview.last?.gallery[0]).toMatchObject({ serviceId: "svc-cut", staffId: "st-b" });
    expect(preview.last?.services?.map((s) => s.id)).toEqual(["svc-cut"]);

    // A hidden service can be tagged - it's still the shop's - but the page
    // won't offer to book it, and the preview shows exactly that.
    expect(screen.getByRole("option", { name: "Private (hidden)" })).toBeInTheDocument();
    fireEvent.change(screen.getByRole("combobox", { name: "Service in photo 1" }), { target: { value: "svc-private" } });
    expect(preview.last?.gallery[0]?.serviceId).toBeUndefined();

    fireEvent.click(screen.getByRole("button", { name: "Save page" }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    // The date is the server's to keep; the editor never sends one.
    expect(save.mock.calls[0]![0]).toEqual({
      gallery: [{ url: "https://img.test/1.jpg", serviceId: "svc-private", staffId: "st-b" }],
    });
  });
});

/**
 * "We need a place where you can also switch your shop's name that is shown
 * on the page." The name sat only in the Overview's Settings card; it now
 * leads the page editor, previews as you type, and saves as its one field -
 * never the slug, so links already in Instagram bios keep working.
 */
describe("the shop name", () => {
  const nameField = () => screen.getByRole("textbox", { name: "Shop name" });
  const saveButton = () => screen.getByRole("button", { name: "Save page" });

  it("shows the current name and the link that will not change", () => {
    render(<PageEditor settings={settings()} appBase="https://app.test" />);
    expect(nameField()).toHaveValue("Home Studio");
    // The hint is the field's description, and names the real link.
    const hint = document.getElementById(nameField().getAttribute("aria-describedby")!)!;
    expect(hint).toHaveTextContent(
      "Shown at the top of your booking page and shop page. Your link (https://app.test/s/home-studio) stays the same.",
    );
  });

  it("🔴 the preview takes the typed name at once", () => {
    render(<PageEditor settings={settings()} appBase="https://app.test" />);
    expect(preview.last?.name).toBe("Home Studio");
    fireEvent.change(nameField(), { target: { value: "Fades by Mikey" } });
    expect(preview.last?.name).toBe("Fades by Mikey");
    // The link in the preview is the saved one - a rename does not move it.
    expect(preview.last?.slug).toBe("home-studio");
  });

  it("🔴 saves the name alone, trimmed - no slug, nothing else", async () => {
    render(<PageEditor settings={settings()} appBase="https://app.test" />);
    fireEvent.change(nameField(), { target: { value: "  Fades by Mikey  " } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0]![0]).toEqual({ name: "Fades by Mikey" });
  });

  it("refuses an empty name before it saves", () => {
    render(<PageEditor settings={settings()} appBase="https://app.test" />);
    fireEvent.change(nameField(), { target: { value: "   " } });
    expect(screen.getByRole("alert")).toHaveTextContent("Your shop needs a name.");
    expect(nameField()).toHaveAttribute("aria-invalid", "true");
    expect(saveButton()).toBeDisabled();
  });

  it("refuses a name over 120 characters before it saves", () => {
    render(<PageEditor settings={settings()} appBase="https://app.test" />);
    fireEvent.change(nameField(), { target: { value: "x".repeat(121) } });
    expect(screen.getByRole("alert")).toHaveTextContent("Keep the shop name under 120 characters.");
    expect(saveButton()).toBeDisabled();
    fireEvent.change(nameField(), { target: { value: "x".repeat(120) } });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(saveButton()).toBeEnabled();
  });

  it("shows the API's refusal under the field", async () => {
    save.mockResolvedValueOnce({ ok: false, fieldErrors: { name: "Your shop needs a name." } } as never);
    render(<PageEditor settings={settings()} appBase="https://app.test" />);
    fireEvent.change(nameField(), { target: { value: "New Name" } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(screen.getByText("Your shop needs a name.")).toBeInTheDocument());
    // Inline, not repeated as "name: ..." in the save bar.
    expect(screen.queryByText(/^name:/)).toBeNull();
  });

  it("🔴 a seat that can't rename sees the name read-only, with who to ask", () => {
    render(<PageEditor settings={settings()} appBase="https://app.test" canEditName={false} />);
    expect(screen.queryByRole("textbox", { name: "Shop name" })).toBeNull();
    expect(screen.getByText("Home Studio")).toBeInTheDocument();
    expect(screen.getByText("Ask the shop owner to change it.")).toBeInTheDocument();
  });
});

/**
 * A page sat Hidden because its switch only changed the form, and "Save page"
 * was at the very bottom of a long editor. The switch now saves itself, and
 * the save bar stays on screen whenever there is something to save.
 */
describe("the Live switch and the save bar", () => {
  const liveSwitch = () => screen.getByRole("switch", { name: /Your page is (live|hidden)/ });
  const saveBar = () => screen.getByTestId("page-save-bar");

  it("🔴 flipping it saves the flag alone, and leaves nothing unsaved", async () => {
    render(<PageEditor settings={settings({ publicPageEnabled: false })} appBase="https://app.test" />);
    expect(liveSwitch()).toHaveAttribute("aria-checked", "false");
    fireEvent.click(liveSwitch());
    await waitFor(() => expect(liveSwitch()).toHaveAttribute("aria-checked", "true"));
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith({ publicPageEnabled: true });
    expect(screen.queryByText("Unsaved changes")).toBeNull();
    expect(screen.getByRole("button", { name: "Save page" })).toBeDisabled();
  });

  it("🔴 a later Save page does not re-send the flag the switch already saved", async () => {
    render(<PageEditor settings={settings({ publicPageEnabled: false })} appBase="https://app.test" />);
    fireEvent.click(liveSwitch());
    await waitFor(() => expect(liveSwitch()).toHaveAttribute("aria-checked", "true"));
    fireEvent.change(screen.getByRole("textbox", { name: "Shop name" }), { target: { value: "New Name" } });
    fireEvent.click(screen.getByRole("button", { name: "Save page" }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(save).toHaveBeenLastCalledWith({ name: "New Name" });
  });

  it("🔴 the save bar is pinned to the bottom of the screen only while there are changes", () => {
    render(<PageEditor settings={settings()} appBase="https://app.test" />);
    expect(saveBar().className).not.toMatch(/\bsticky\b/);
    fireEvent.change(screen.getByRole("textbox", { name: "Shop name" }), { target: { value: "New Name" } });
    expect(saveBar().className).toMatch(/\bsticky\b/);
    expect(saveBar().className).toMatch(/\bbottom-0\b/);
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
  });
});
