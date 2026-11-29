import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ToastProvider } from "@/components/ui/Toast";
import { DomainCard } from "./DomainCard";
import type { DomainStatus } from "./domainActions";

vi.mock("./domainActions", () => ({
  connectDomainAction: vi.fn(),
  verifyDomainAction: vi.fn(),
  removeDomainAction: vi.fn(),
}));

/**
 * The instructions ARE the feature here. Three of three owners who connected a
 * domain in production never finished DNS; the card they saw showed two
 * records and the word "waiting". These pin what the new one says.
 */

const records = [
  { type: "A", name: "@", value: "76.76.21.21" },
  { type: "CNAME", name: "www", value: "cname.vercel-dns.com" },
  // On @, as the API now hands it back - beside the A record.
  { type: "TXT", name: "@", value: "chairback-verify=tok123" },
];

function status(over: Partial<DomainStatus> = {}): DomainStatus {
  return {
    available: true,
    domain: null,
    verifiedAt: null,
    records: [],
    dns: null,
    vercel: null,
    ...over,
  };
}

const mount = (s: DomainStatus) =>
  render(
    <ToastProvider>
      <DomainCard initial={s} />
    </ToastProvider>,
  );

describe("before connecting", () => {
  it("warns that connecting replaces whatever site is on the domain", () => {
    mount(status());
    expect(screen.getByText(/replaces that site/i)).toBeTruthy();
    expect(screen.getByText(/Email on the domain is not affected/i)).toBeTruthy();
  });
});

describe("connected, not yet verified", () => {
  it("shows all three records and, before any check, says so", () => {
    mount(status({ domain: "example.com", records }));
    const txtRow = screen.getByText("TXT").closest("tr")!;
    const [, name, value] = within(txtRow).getAllByRole("cell");
    expect(name!.textContent).toBe("@");
    expect(value!.textContent).toBe("chairback-verify=tok123");
    expect(screen.getAllByText("Not checked yet")).toHaveLength(3);
    expect(screen.getByText("Not connected yet")).toBeTruthy();
  });

  it("tells the owner to delete a parking record on @ - and to keep the email TXT records there", () => {
    mount(status({ domain: "example.com", records }));
    expect(screen.getByText(/Two A records on @ and the wrong one wins/i)).toBeTruthy();
    // The TXT now lives on @ too, so "clear out @" must not reach their SPF.
    expect(screen.getByText(/Leave any other TXT records on @ where they are/i)).toBeTruthy();
  });

  it("🔴 never names the old _chairback host, and never calls a full name 'fine'", () => {
    const { container } = mount(status({ domain: "example.com", records }));
    expect(container.textContent).not.toMatch(/_chairback/);
    expect(container.textContent).not.toMatch(/both are fine/i);
    expect(screen.getByText(/Type only what's in the Name column/i)).toBeTruthy();
  });

  it("names what each record currently points at, per row", () => {
    mount(
      status({
        domain: "example.com",
        records,
        dns: {
          apex: { status: "points_elsewhere", found: "203.0.113.9" },
          www: { status: "points_here", found: "cname.vercel-dns.com" },
          txt: { status: "missing" },
          checkedAt: new Date().toISOString(),
        },
      }),
    );
    // The A record: the thing the old card could never say.
    expect(screen.getByText("203.0.113.9")).toBeTruthy();
    expect(screen.getByText(/change it to the value shown/i)).toBeTruthy();
    // The CNAME is right.
    expect(screen.getAllByText("✓ Found")).toHaveLength(1);
    // The TXT is not there.
    expect(screen.getByText("Not there yet")).toBeTruthy();
  });

  it("distinguishes 'wrong token' from 'missing' on the TXT row", () => {
    mount(
      status({
        domain: "example.com",
        records,
        dns: {
          apex: { status: "points_here", found: "76.76.21.21" },
          www: { status: "points_here", found: "cname.vercel-dns.com" },
          txt: { status: "wrong" },
          checkedAt: new Date().toISOString(),
        },
      }),
    );
    expect(screen.getByText(/Has a different value/i)).toBeTruthy();
  });

  it("says 'could not check' rather than 'missing' when the lookup errored", () => {
    mount(
      status({
        domain: "example.com",
        records,
        dns: {
          apex: { status: "error", found: null },
          www: { status: "error", found: null },
          txt: { status: "error" },
          checkedAt: new Date().toISOString(),
        },
      }),
    );
    expect(screen.getAllByText(/Couldn't check just now/i)).toHaveLength(3);
    expect(screen.queryByText("Not there yet")).toBeNull();
  });

  it("is Connected only on verifiedAt, never on Vercel's green alone", () => {
    mount(
      status({
        domain: "example.com",
        records,
        vercel: { verified: true, misconfigured: false, verification: [] },
      }),
    );
    expect(screen.getByText("Not connected yet")).toBeTruthy();
    expect(screen.queryByText("Connected")).toBeNull();
  });
});

describe("verified", () => {
  it("says it is working, www included, over https", () => {
    mount(status({ domain: "example.com", records, verifiedAt: new Date().toISOString() }));
    expect(screen.getByText("Connected")).toBeTruthy();
    expect(screen.getByText(/with or without www/i)).toBeTruthy();
    expect(screen.queryByText("TXT")).toBeNull(); // nothing left to set
  });

  it("says what the domain now does: the booking link, Share and the QR code use it", () => {
    mount(status({ domain: "example.com", records, verifiedAt: new Date().toISOString() }));
    const note = screen.getByTestId("domain-links-note").textContent ?? "";
    expect(note).toContain("example.com/book");
    expect(note).toMatch(/booking link, the Share button and\s+your QR code/);
    // And what stays put, so nobody thinks their reminders are broken.
    expect(note).toMatch(/Texts and emails we send still link to getchairback\.com/);
  });

  it("🔴 promises none of that for a domain that is not proven yet", () => {
    mount(status({ domain: "example.com", records }));
    expect(screen.queryByTestId("domain-links-note")).toBeNull();
  });

  it("offers no step-by-step guide - there is nothing left to do", () => {
    mount(status({ domain: "example.com", records, verifiedAt: new Date().toISOString() }));
    expect(screen.queryByRole("button", { name: /Step-by-step/i })).toBeNull();
  });
});

/**
 * The step-by-step guide. What it must get right is the thing the owner
 * cannot check for themselves: what to type in THAT company's Name field.
 */
describe("step-by-step guide", () => {
  const openGuide = async () => {
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /Step-by-step/i }));
    return user;
  };
  /** The guide's own records table - the card has one too, so scope to the dialog. */
  const guideRow = (type: string) =>
    within(screen.getByRole("dialog")).getByText(type, { selector: "td" }).closest("tr")!;

  it("sits beside Connect before a domain is connected, and says the records come after", async () => {
    mount(status());
    const user = await openGuide();
    const dialog = screen.getByRole("dialog");
    // Nothing preselected: how to tell WHICH company comes first.
    expect(within(dialog).getByText(/usually where you bought it/i)).toBeTruthy();
    expect(within(dialog).queryByText(/What to enter at/i)).toBeNull();

    await user.click(within(dialog).getByRole("button", { name: "Namecheap" }));
    expect(within(dialog).getByText(/Advanced DNS tab/i)).toBeTruthy();
    expect(within(dialog).getByText(/appear here once you tap Connect/i)).toBeTruthy();
  });

  it("writes each record the way the chosen company wants it - Porkbun's root is BLANK", async () => {
    mount(status({ domain: "example.com", records }));
    const user = await openGuide();
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Porkbun" }));

    expect(within(guideRow("A")).getByText("leave blank")).toBeTruthy();
    expect(within(guideRow("TXT")).getByText("leave blank")).toBeTruthy();
    expect(within(guideRow("CNAME")).getByText("www")).toBeTruthy();
    // The shop's own token, ready to copy.
    expect(within(guideRow("TXT")).getByText("chairback-verify=tok123")).toBeTruthy();
    // Porkbun calls the field Host.
    expect(within(screen.getByRole("dialog")).getByRole("columnheader", { name: "Host" })).toBeTruthy();
  });

  it("GoDaddy writes the root as @ and warns about forwarding", async () => {
    mount(status({ domain: "example.com", records }));
    const user = await openGuide();
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "GoDaddy" }));
    expect(within(guideRow("TXT")).getByText("@")).toBeTruthy();
    expect(within(screen.getByRole("dialog")).getByText(/Forwarding turned on/i)).toBeTruthy();
  });

  it("🔴 Cloudflare marks the A and the CNAME DNS only - and not the TXT", async () => {
    mount(status({ domain: "example.com", records }));
    const user = await openGuide();
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cloudflare" }));
    expect(within(guideRow("A")).getByText(/DNS only/)).toBeTruthy();
    expect(within(guideRow("CNAME")).getByText(/DNS only/)).toBeTruthy();
    expect(within(guideRow("TXT")).queryByText(/DNS only/)).toBeNull();
  });

  it("🔴 Vercel's own challenge row is shown RELATIVE in both tables - never doubled by the registrar", async () => {
    mount(
      status({
        domain: "example.com",
        records,
        vercel: {
          verified: false,
          misconfigured: true,
          verification: [{ type: "TXT", domain: "_vercel.example.com", value: "vc-domain-verify=x1" }],
        },
      }),
    );
    // The card's own table.
    expect(screen.getByText("_vercel")).toBeTruthy();
    expect(screen.queryByText("_vercel.example.com")).toBeNull();
    // And the guide's.
    const user = await openGuide();
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Namecheap" }));
    expect(within(screen.getByRole("dialog")).getByText("_vercel")).toBeTruthy();
  });
});
