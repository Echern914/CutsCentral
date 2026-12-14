import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ToastProvider } from "@/components/ui/Toast";
import { AUTO_CHECK_MS, AUTO_CHECK_TRIES, DomainCard } from "./DomainCard";
import { verifyDomainAction, type DomainStatus } from "./domainActions";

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

  it("shows no steps once connected - there is nothing left to do", () => {
    mount(status({ domain: "example.com", records, verifiedAt: new Date().toISOString() }));
    expect(screen.queryByRole("region", { name: /Step 3/i })).toBeNull();
    expect(screen.queryByRole("button", { name: "Namecheap" })).toBeNull();
  });
});

/**
 * The guide is the card now (Eric, 2026-12-14: "guide them through the step by
 * step process and how to do it very fast and easily"). What it must get
 * right is the thing the owner cannot check for themselves: what to type in
 * THAT company's Name field.
 */
describe("the four steps", () => {
  const pickCompany = async (name: string) => {
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name }));
    return user;
  };
  const row = (type: string) => screen.getByText(type, { selector: "td" }).closest("tr")!;

  beforeEach(() => window.localStorage.clear());

  it("step 1 searches for a domain built from the shop's handle, at three companies", () => {
    render(
      <ToastProvider>
        <DomainCard initial={status()} suggestion="drick-cuttinup" />
      </ToastProvider>,
    );
    const link = screen.getByRole("link", { name: "Find drickcuttinup.com on Namecheap" });
    expect(link.getAttribute("href")).toBe(
      "https://www.namecheap.com/domains/registration/results/?domain=drickcuttinup.com",
    );
    expect(link.getAttribute("target")).toBe("_blank");
    expect(screen.getByRole("link", { name: /on GoDaddy/ })).toBeTruthy();
    expect(screen.getByRole("link", { name: /on Porkbun/ })).toBeTruthy();
    // The Connect box suggests the same name.
    expect(screen.getByLabelText("Your domain").getAttribute("placeholder")).toBe("drickcuttinup.com");
  });

  it("every step is on the card, numbered, before a domain is connected", () => {
    mount(status());
    for (const n of [1, 2, 3, 4]) expect(screen.getByRole("region", { name: new RegExp(`^Step ${n}:`) })).toBeTruthy();
    expect(screen.getByText(/usually where you bought it/i)).toBeTruthy();
  });

  it("picking a company before Connect shows its clicks, and says the records come after", async () => {
    mount(status());
    await pickCompany("Namecheap");
    expect(screen.getByText(/Advanced DNS tab/i)).toBeTruthy();
    expect(screen.getByText(/appear here once you tap Connect/i)).toBeTruthy();
  });

  it("writes each record the way the chosen company wants it - Porkbun's root is BLANK", async () => {
    mount(status({ domain: "example.com", records }));
    await pickCompany("Porkbun");
    expect(within(row("A")).getByText("leave blank")).toBeTruthy();
    expect(within(row("TXT")).getByText("leave blank")).toBeTruthy();
    expect(within(row("CNAME")).getByText("www")).toBeTruthy();
    expect(within(row("TXT")).getByText("chairback-verify=tok123")).toBeTruthy();
    // Porkbun calls the field Host.
    expect(screen.getByRole("columnheader", { name: "Host" })).toBeTruthy();
  });

  it("GoDaddy writes the root as @ and warns about forwarding", async () => {
    mount(status({ domain: "example.com", records }));
    await pickCompany("GoDaddy");
    expect(within(row("TXT")).getByText("@")).toBeTruthy();
    expect(screen.getByText(/Forwarding turned on/i)).toBeTruthy();
  });

  it("🔴 Cloudflare marks the A and the CNAME DNS only - and not the TXT", async () => {
    mount(status({ domain: "example.com", records }));
    await pickCompany("Cloudflare");
    expect(within(row("A")).getByText(/DNS only/)).toBeTruthy();
    expect(within(row("CNAME")).getByText(/DNS only/)).toBeTruthy();
    expect(within(row("TXT")).queryByText(/DNS only/)).toBeNull();
  });

  it("remembers the company picked, so a barber who comes back opens on it", async () => {
    const first = mount(status({ domain: "example.com", records }));
    await pickCompany("Namecheap");
    first.unmount();
    mount(status({ domain: "example.com", records }));
    expect(screen.getByRole("button", { name: "Namecheap" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText(/Advanced DNS tab/i)).toBeTruthy();
  });

  it("each value has its own Copy button, and it copies exactly that value", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    mount(status({ domain: "example.com", records }));
    const user = userEvent.setup();
    // userEvent installs its own clipboard; put ours back over it.
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await user.click(screen.getByRole("button", { name: "Copy the TXT value" }));
    expect(writeText).toHaveBeenCalledWith("chairback-verify=tok123");
    expect(await screen.findByText("Copied")).toBeTruthy();
  });

  it("🔴 Vercel's own challenge row is shown RELATIVE - never doubled by the registrar", async () => {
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
    expect(screen.getByText("_vercel")).toBeTruthy();
    expect(screen.queryByText("_vercel.example.com")).toBeNull();
    await pickCompany("Namecheap");
    expect(screen.getByText("_vercel")).toBeTruthy();
    expect(screen.getByText("Also required")).toBeTruthy();
  });
});

describe("step 4 checks by itself", () => {
  afterEach(() => vi.useRealTimers());

  it("🔴 looks again every 30 seconds and turns Connected without a tap", async () => {
    vi.useFakeTimers();
    const verify = vi.mocked(verifyDomainAction);
    verify.mockReset();
    verify.mockResolvedValueOnce({ ok: true, status: status({ domain: "example.com", records }) });
    verify.mockResolvedValueOnce({
      ok: true,
      status: status({ domain: "example.com", records, verifiedAt: new Date().toISOString() }),
    });
    mount(status({ domain: "example.com", records }));
    expect(screen.getByText(/Checking every 30 seconds/i)).toBeTruthy();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(AUTO_CHECK_MS);
    });
    expect(verify).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Not connected yet")).toBeTruthy();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(AUTO_CHECK_MS);
    });
    expect(verify).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Connected")).toBeTruthy();

    // Connected: it stops looking.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(AUTO_CHECK_MS * 3);
    });
    expect(verify).toHaveBeenCalledTimes(2);
  });

  it("gives up after ten minutes rather than polling forever", async () => {
    vi.useFakeTimers();
    const verify = vi.mocked(verifyDomainAction);
    verify.mockReset();
    verify.mockResolvedValue({ ok: true, status: status({ domain: "example.com", records }) });
    mount(status({ domain: "example.com", records }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(AUTO_CHECK_MS * (AUTO_CHECK_TRIES + 5));
    });
    expect(verify).toHaveBeenCalledTimes(AUTO_CHECK_TRIES);
    expect(screen.getByText(/Tap check again once your records are in/i)).toBeTruthy();
  });

  it("does not look before a domain is connected", async () => {
    vi.useFakeTimers();
    const verify = vi.mocked(verifyDomainAction);
    verify.mockReset();
    mount(status());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(AUTO_CHECK_MS * 3);
    });
    expect(verify).not.toHaveBeenCalled();
  });
});
