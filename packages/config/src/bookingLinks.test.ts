import { describe, expect, it } from "vitest";
import {
  bookNowUrl,
  isUsableBookingLink,
  messageBookingUrl,
  rebookPath,
  shareDomainOf,
  shareLinks,
  showsRequestForm,
  type BookingLinkShop,
} from "./bookingLinks.js";

/**
 * "Instead of it saying ChairBack in the url for their booking it should say
 * the domain that they purchased."
 */
describe("the links a shop owner hands out", () => {
  const base = "https://getchairback.com/";
  const owned = {
    customDomain: "sharplinestudio.com",
    customDomainVerifiedAt: new Date("2026-11-01T00:00:00Z"),
    publicPageEnabled: true,
    slug: "sharp-line",
  };

  it("🔴 a working domain of the shop's own is the link, not getchairback.com", () => {
    const shareDomain = shareDomainOf(owned);
    expect(shareDomain).toBe("sharplinestudio.com");
    expect(shareLinks({ slug: "sharp-line", shareDomain }, base)).toEqual({
      book: "https://sharplinestudio.com/book",
      page: "https://sharplinestudio.com",
      onOwnDomain: true,
      onSubdomain: false,
    });
    // An own domain beats the subdomain.
    expect(shareLinks({ slug: "sharp-line", shareDomain, shareSubdomain: "sharp-line.getchairback.com" }, base).book).toBe(
      "https://sharplinestudio.com/book",
    );
  });

  it("🔴 no own domain but a live subdomain: the link reads with the shop first", () => {
    expect(shareLinks({ slug: "sharp-line", shareDomain: null, shareSubdomain: "sharp-line.getchairback.com" }, base)).toEqual({
      book: "https://sharp-line.getchairback.com/book",
      page: "https://sharp-line.getchairback.com",
      onOwnDomain: false,
      onSubdomain: true,
    });
    // A malformed value is ignored rather than handed out.
    expect(shareLinks({ slug: "sharp-line", shareSubdomain: "not a host" }, base).book).toBe(
      "https://getchairback.com/book/sharp-line",
    );
  });

  it("no domain: the getchairback.com links, as always", () => {
    expect(shareLinks({ slug: "sharp-line", shareDomain: null }, base)).toEqual({
      book: "https://getchairback.com/book/sharp-line",
      page: "https://getchairback.com/s/sharp-line",
      onOwnDomain: false,
      onSubdomain: false,
    });
    // An older API sends no shareDomain at all.
    expect(shareLinks({ slug: "sharp-line" }, base).book).toBe("https://getchairback.com/book/sharp-line");
    expect(shareLinks({ slug: null }, base)).toEqual({ book: null, page: null, onOwnDomain: false, onSubdomain: false });
  });

  it("🔴 a domain that would answer 'not found' is never handed out", () => {
    // Each of these is a state in which the domain lookup refuses the shop.
    expect(shareDomainOf({ ...owned, customDomainVerifiedAt: null }), "not proven yet").toBeNull();
    expect(shareDomainOf({ ...owned, publicPageEnabled: false }), "page switched off").toBeNull();
    expect(shareDomainOf({ ...owned, slug: null }), "no handle").toBeNull();
    expect(shareDomainOf({ ...owned, customDomain: null }), "no domain").toBeNull();
    expect(shareDomainOf({ ...owned, customDomain: "  " }), "blank").toBeNull();
  });

  it("only ever a bare host name: nothing that could build a link to somewhere else", () => {
    for (const bad of ["https://evil.example", "evil.example/path", "evil.example:8080", "a b.com", "localhost", "x.com?y=1", "x.com#z"]) {
      expect(shareDomainOf({ ...owned, customDomain: bad }), bad).toBeNull();
      // And the link builder refuses one that reached it some other way.
      expect(shareLinks({ slug: "sharp-line", shareDomain: bad }, base).book, bad).toBe(
        "https://getchairback.com/book/sharp-line",
      );
    }
    expect(shareDomainOf({ ...owned, customDomain: " SharpLineStudio.COM " })).toBe("sharplinestudio.com");
  });

  it("what ChairBack sends by text or email is untouched: still getchairback.com", () => {
    const shop: BookingLinkShop = { bookingMode: "native", bookingUrl: null, slug: "sharp-line", publicPageEnabled: true };
    expect(bookNowUrl(shop, base)).toBe("https://getchairback.com/book/sharp-line");
  });
});

describe("showsRequestForm - the shop page and the request route share it", () => {
  const shop = (bookingMode: string, bookingUrl: string | null, takesRequests: boolean) =>
    showsRequestForm({ bookingMode, bookingUrl, takesRequests });
  it("🔴 a shop with no way to book shows the form even with requests off", () => {
    expect(shop("link", null, false)).toBe(true);
    expect(shop("link", "not a link", false)).toBe(true);
  });
  it("a shop with a real booking link shows it only when requests are on", () => {
    expect(shop("link", "https://book.example/x", false)).toBe(false);
    expect(shop("link", "https://book.example/x", true)).toBe(true);
  });
  it("ChairBack booking never shows it", () => {
    expect(shop("native", null, true)).toBe(false);
    expect(shop("native", null, false)).toBe(false);
  });
});

/**
 * Where "Book" goes, for every booking mode - the rule nudges, win-backs,
 * promotions, the rebook push, the rewards page and the saved-shops list share.
 */
const BASE = "https://app.example/";
const shop = (over: Partial<BookingLinkShop> = {}): BookingLinkShop => ({
  bookingMode: "native",
  bookingUrl: null,
  slug: "fresh-cuts",
  publicPageEnabled: true,
  ...over,
});

describe("bookNowUrl", () => {
  it("sends a ChairBack-booking shop to its own booking page", () => {
    expect(bookNowUrl(shop(), BASE)).toBe("https://app.example/book/fresh-cuts");
  });

  it("🔴 ignores an old Acuity link a switched shop still has saved", () => {
    expect(bookNowUrl(shop({ bookingUrl: "https://old.as.me/schedule.php" }), BASE)).toBe(
      "https://app.example/book/fresh-cuts",
    );
  });

  it("has nowhere to send anyone when the page is off or there is no handle", () => {
    expect(bookNowUrl(shop({ publicPageEnabled: false }), BASE)).toBeNull();
    expect(bookNowUrl(shop({ slug: null }), BASE)).toBeNull();
  });

  for (const mode of ["acuity", "square", "link"]) {
    it(`${mode}: uses the saved link, trimmed, when a customer can open it`, () => {
      expect(bookNowUrl(shop({ bookingMode: mode, bookingUrl: "  https://x.as.me/s " }), BASE)).toBe(
        "https://x.as.me/s",
      );
    });

    it(`${mode}: is null - never a /book/ page that does not exist - without one`, () => {
      expect(bookNowUrl(shop({ bookingMode: mode, bookingUrl: null }), BASE)).toBeNull();
      expect(bookNowUrl(shop({ bookingMode: mode, bookingUrl: "not a link" }), BASE)).toBeNull();
    });
  }
});

describe("messageBookingUrl - the Book link a text or push carries", () => {
  it("follows bookNowUrl, so a switched shop's old Acuity link is never sent", () => {
    expect(messageBookingUrl(shop({ bookingUrl: "https://old.as.me/schedule.php" }), BASE)).toBe(
      "https://app.example/book/fresh-cuts",
    );
    expect(messageBookingUrl(shop({ bookingMode: "acuity", bookingUrl: "https://x.as.me" }), BASE)).toBe(
      "https://x.as.me",
    );
    expect(messageBookingUrl(shop({ bookingMode: "acuity", bookingUrl: null }), BASE)).toBeNull();
  });

  it("leaves a ChairBack-booking shop that never saved a link on the message it always sent", () => {
    expect(messageBookingUrl(shop({ bookingUrl: null }), BASE)).toBeNull();
    expect(messageBookingUrl(shop({ bookingUrl: "not a link" }), BASE)).toBeNull();
  });
});

describe("isUsableBookingLink", () => {
  it("accepts http(s) links a customer can open", () => {
    expect(isUsableBookingLink("https://studio.as.me/schedule.php")).toBe(true);
    expect(isUsableBookingLink(" http://booksy.com/x ")).toBe(true);
  });

  it("refuses anything else", () => {
    for (const bad of [null, undefined, "", "   ", "not a link", "javascript:alert(1)", "ftp://x.y", "https://"]) {
      expect(isUsableBookingLink(bad), String(bad)).toBe(false);
    }
  });
});

describe("rebookPath - Book again lands on the same service", () => {
  it("carries the service and the provider the booking page prefills", () => {
    expect(rebookPath("fresh-cuts", { serviceId: "svc_1", staffId: "stf_9" })).toBe(
      "/book/fresh-cuts?service=svc_1&staff=stf_9",
    );
  });

  it("leaves off what it does not have - never an empty parameter", () => {
    expect(rebookPath("fresh-cuts", { serviceId: "svc_1", staffId: null })).toBe("/book/fresh-cuts?service=svc_1");
    expect(rebookPath("fresh-cuts", null)).toBe("/book/fresh-cuts");
  });

  it("a provider alone is kept: the booking page narrows to that person's times", () => {
    expect(rebookPath("fresh-cuts", { serviceId: null, staffId: "stf_9" })).toBe(
      "/book/fresh-cuts?staff=stf_9",
    );
  });

  it("encodes what it is handed", () => {
    expect(rebookPath("fresh-cuts", { serviceId: "a&b", staffId: "c d" })).toBe(
      "/book/fresh-cuts?service=a%26b&staff=c%20d",
    );
  });
});
