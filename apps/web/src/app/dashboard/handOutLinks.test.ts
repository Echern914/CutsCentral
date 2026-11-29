import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * THE HOME SCREEN'S SHARE BUTTON AND QR CARD HAND OUT THE SHOP'S OWN DOMAIN.
 *
 * The home screen is a server component that reads the session, so it is not
 * rendered here. What is pinned is the one thing that matters: every booking
 * link it passes down comes from `shareLinks` (the shared rule, tested in
 * packages/config/src/bookingLinks.test.ts), never a getchairback.com link
 * written out by hand. A shop owner who bought a domain was handed
 * getchairback.com by exactly that kind of hand-written link.
 */
const home = readFileSync(join(__dirname, "page.tsx"), "utf8");

describe("the dashboard home's hand-out links", () => {
  const props = [...home.matchAll(/bookUrl=\{([^\n]+)/g)].map((m) => m[1]!.trim());

  it("passes a booking link to the Share button and to the QR card", () => {
    expect(props).toHaveLength(2);
  });

  it("🔴 each one is built by shareLinks, so a working domain of the shop's own wins", () => {
    for (const expr of props) expect(expr.startsWith("shareLinks(shop, appBase).book"), expr).toBe(true);
  });

  it("the shop it reads carries shareDomain from the API", () => {
    expect(home).toMatch(/shareDomain\?: string \| null;/);
  });
});
