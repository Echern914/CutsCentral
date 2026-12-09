import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PLATFORM_SECTIONS, customDomainRoute, linkOnThisSite, type CustomDomainRoute } from "./customDomainRouting";

/**
 * Where a path on a shop's own domain is served. The shop itself is never
 * decided here - see app/custom-domain/[host]/domainShop.tsx - which is why
 * nothing below ever reads a slug.
 */

const shop = (page: string): CustomDomainRoute => ({ kind: "shop", page } as CustomDomainRoute);
const served = (path: string): CustomDomainRoute => ({ kind: "served", path });
const platform: CustomDomainRoute = { kind: "platform" };
const home: CustomDomainRoute = { kind: "home" };

describe("customDomainRoute", () => {
  const cases: [string, CustomDomainRoute][] = [
    // What the bare domain in a bio link is for.
    ["/", shop("")],
    ["/s/studio-one", shop("")],
    ["/S/Studio-One", shop("")],
    // 🔴 Booking, under every spelling a link uses: served ON the domain.
    ["/book", shop("/book")],
    ["/book/studio-one", shop("/book")],
    ["/BOOK/Studio-One", shop("/book")],
    ["/book/studio-one/group", shop("/book/group")],
    ["/book/studio-one/assistant", shop("/book/assistant")],
    // 🔴 What the booked screen links to, and finding your rewards: served on
    // the domain at their own path. The token keeps its case.
    ["/book/manage/Tok_123", served("/book/manage/Tok_123")],
    ["/Book/Manage/Tok_123", served("/book/manage/Tok_123")],
    ["/book/manage/tok_123/wallet-pass", served("/book/manage/tok_123/wallet-pass")],
    ["/book/group/tok_456", served("/book/group/tok_456")],
    ["/r/Magic", served("/r/Magic")],
    ["/r/magic/rewards", served("/r/magic/rewards")],
    ["/r/magic/wallet-pass", served("/r/magic/wallet-pass")],
    ["/r/magic/push/subscribe", served("/r/magic/push/subscribe")],
    ["/r/magic/push/unsubscribe", served("/r/magic/push/unsubscribe")],
    ["/r/magic/push/native", served("/r/magic/push/native")],
    ["/my-rewards", served("/my-rewards")],
    // Sign-in and the barber's side never live on a customer's domain, and
    // ChairBack's own pages stay ChairBack's.
    ["/login", platform],
    ["/signup", platform],
    ["/dashboard", platform],
    ["/privacy", platform],
    ["/terms", platform],
    ["/waitlist/offer/tok", platform],
    // 🔴 An address nobody answers lands on the shop, never on ChairBack's
    // 404 (Drick, 2026-12-09: a bio link "works for some people and not
    // others"). A typo after the .com, the slug pasted after the domain, an
    // old link - the visitor came for this shop.
    ["/drickcuttinup", home],
    ["/studio-one", home],
    ["/links", home],
    ["/bio", home],
    ["/instagram/whatever", home],
    // ...and a miss inside the shop's own sections, which 404s on the
    // platform too.
    ["/book/manage", home],
    ["/book/manage/tok/elsewhere", home],
    ["/book/group/tok/extra", home],
    ["/book/studio-one/somewhere", home],
    ["/book/studio-one/constructor", home],
    ["/book/studio-one/group/extra", home],
    ["/r", home],
    ["/r/magic/elsewhere", home],
    ["/r/magic/push/elsewhere", home],
    ["/my-rewards/extra", home],
    ["/s/studio-one/extra", home],
    // Every other real ChairBack page still goes there.
    ["/pricing", platform],
    ["/support/anything", platform],
    ["/team/join/tok", platform],
    ["/auth/mobile/callback", platform],
    ["/.well-known/apple-app-site-association", platform],
  ];
  it.each(cases)("%s", (path, route) => {
    expect(customDomainRoute(path)).toEqual(route);
  });

  it("🔴 a slug in the path changes nothing: any shop's /s or /book is still THIS domain's", () => {
    // The shop routes carry no slug at all - the page they lead to takes the
    // host alone - so a crafted /book/<other-shop> has nothing to reach.
    expect(customDomainRoute("/s/some-other-shop")).toEqual(customDomainRoute("/"));
    expect(customDomainRoute("/book/some-other-shop")).toEqual(customDomainRoute("/book"));
    expect(customDomainRoute("/book/some-other-shop/group")).toEqual(customDomainRoute("/book/studio-one/group"));
  });
});

describe("PLATFORM_SECTIONS: the pages getchairback.com answers", () => {
  it("🔴 lists every top-level page in the app - a page missing here would be hidden on a shop's domain", () => {
    // Read from the app folder itself, route groups "(auth)" opened, so adding
    // a page without adding it here fails this test instead of sending that
    // page's visitors on a shop's domain to the shop.
    const app = join(__dirname, "../app");
    const dirs = (path: string) =>
      readdirSync(path, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
    const top = new Set<string>();
    for (const name of dirs(app)) {
      if (name.startsWith("(") && name.endsWith(")")) for (const inner of dirs(join(app, name))) top.add(inner);
      else top.add(name);
    }
    // Not addresses a visitor types: the domain's own internal route, and
    // /api, which never reaches the middleware.
    top.delete("custom-domain");
    top.delete("api");
    expect([...PLATFORM_SECTIONS].sort()).toEqual([...top].sort());
  });
});

describe("linkOnThisSite: a getchairback.com link the API built", () => {
  const card = "https://getchairback.com/r/Magic_1?x=1";

  it("🔴 on a shop's domain, opens the same page there - the client stays on the domain", () => {
    expect(linkOnThisSite(card, "drickcuttinup.com")).toBe("/r/Magic_1?x=1");
  });

  it("is untouched on ChairBack's own hosts", () => {
    for (const host of ["getchairback.com", "www.getchairback.com", "x.vercel.app", "localhost:3000"]) {
      expect(linkOnThisSite(card, host), host).toBe(card);
    }
  });

  it("leaves anything the domain does not serve, any other site, and nonsense alone", () => {
    expect(linkOnThisSite("https://getchairback.com/login", "drickcuttinup.com")).toBe("https://getchairback.com/login");
    expect(linkOnThisSite("https://elsewhere.example/r/x", "drickcuttinup.com")).toBe("https://elsewhere.example/r/x");
    expect(linkOnThisSite("not a url", "drickcuttinup.com")).toBe("not a url");
  });
});
