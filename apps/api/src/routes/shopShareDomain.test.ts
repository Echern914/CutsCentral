import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@chairback/db";
import { randomToken } from "@chairback/config";
import { createApp } from "../app.js";

/**
 * THE LINK AN OWNER HANDS OUT - the API half.
 *
 * A shop owner who bought a domain wants the booking link, the share sheet and
 * the QR code to say that domain, not getchairback.com. The dashboard builds
 * those from `shareDomain` on /api/shops/me.
 *
 * 🔴 THE DASHBOARD MUST NEVER HAND OUT A DOMAIN THAT ANSWERS "NOT FOUND". A
 * link gets pasted into a bio and a code gets printed and taped to a mirror,
 * so a wrong one keeps failing long after the screen that produced it is
 * closed. `shareDomain` is therefore held to the domain lookup itself: in
 * every state below, the dashboard names the domain exactly when a visitor to
 * that domain would be shown this shop.
 */
const app = createApp();
const password = "supersecret123";

let shopId: string;
let cookie: string;
let slug: string;
let domain: string;

const me = () => request(app).get("/api/shops/me").set("Cookie", cookie);
const byDomain = (d: string) => request(app).get(`/api/page/-/by-domain/${d}`);

/** What the dashboard is told, and whether a visitor to the domain reaches the shop. */
async function both() {
  const [mine, lookup] = await Promise.all([me(), byDomain(domain)]);
  expect(mine.status).toBe(200);
  return { shareDomain: mine.body.shareDomain as string | null, resolves: lookup.status === 200 };
}

beforeAll(async () => {
  const email = `sharedom-${randomToken(6)}@test.local`.toLowerCase();
  const signup = await request(app)
    .post("/api/auth/signup")
    .send({ email, password, name: "Share Domain", smsAttested: true, acceptTerms: true });
  expect(signup.status).toBe(201);
  cookie = (signup.headers["set-cookie"] as unknown as string[])[0]!;
  const shop = await request(app)
    .post("/api/shops")
    .set("Cookie", cookie)
    .send({ name: "Share Domain", bookingUrl: "https://c.test", smsAttested: true });
  expect(shop.status).toBe(201);
  shopId = shop.body.id;
  slug = `sd-${Math.random().toString(36).slice(2, 8)}`;
  domain = `${slug}.test`;
  await prisma.shop.update({
    where: { id: shopId },
    data: { slug, publicPageEnabled: true, bookingMode: "native" },
  });
});

afterAll(async () => {
  await prisma.shop.deleteMany({ where: { id: shopId } });
});

describe("shareDomain on /api/shops/me", () => {
  it("a shop with no domain: null, and the links stay on getchairback.com", async () => {
    expect(await both()).toEqual({ shareDomain: null, resolves: false });
  });

  it("🔴 a domain that is connected but not proven is not handed out", async () => {
    await prisma.shop.update({ where: { id: shopId }, data: { customDomain: domain, customDomainVerifiedAt: null } });
    expect(await both()).toEqual({ shareDomain: null, resolves: false });
  });

  it("🔴 a verified domain with the page on is the one the dashboard hands out", async () => {
    await prisma.shop.update({ where: { id: shopId }, data: { customDomainVerifiedAt: new Date() } });
    expect(await both()).toEqual({ shareDomain: domain, resolves: true });
  });

  it("🔴 switching the page off takes the domain back out of the links", async () => {
    // The domain answers "not found" while the page is off, but
    // getchairback.com/book/<slug> still books - so that is the link to give.
    await prisma.shop.update({ where: { id: shopId }, data: { publicPageEnabled: false } });
    expect(await both()).toEqual({ shareDomain: null, resolves: false });
    await prisma.shop.update({ where: { id: shopId }, data: { publicPageEnabled: true } });
    expect(await both()).toEqual({ shareDomain: domain, resolves: true });
  });

  it("disconnecting the domain goes back to getchairback.com", async () => {
    await prisma.shop.update({
      where: { id: shopId },
      data: { customDomain: null, customDomainVerifiedAt: null },
    });
    expect(await both()).toEqual({ shareDomain: null, resolves: false });
  });
});
