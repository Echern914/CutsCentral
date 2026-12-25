import { randomBytes } from "node:crypto";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@chairback/db";
import { randomToken, __resetEnvCacheForTests } from "@chairback/config";

/**
 * SHOP SUBDOMAINS - `handle.getchairback.com`, the API half.
 *
 * The job attaches each live shop's name to the web project; the lookup the
 * web middleware asks resolves the name to the shop; and the dashboard hands
 * the name out. 🔴 The dashboard may only ever hand out a name the lookup
 * resolves - a link pasted into a bio keeps failing long after the screen that
 * made it is closed.
 */

const attached = new Set<string>();
const refuse = new Set<string>();
vi.mock("./vercelDomains.js", () => ({
  vercelDomainsConfigured: () => true,
  attachDomain: vi.fn(async (d: string) => {
    if (refuse.has(d)) return { ok: false, created: false, error: "refused" };
    attached.add(d);
    return { ok: true, created: true };
  }),
  detachDomain: vi.fn(async (d: string) => {
    attached.delete(d);
  }),
  domainStatus: vi.fn(async () => null),
  verifyDomain: vi.fn(async () => undefined),
}));

const { createApp } = await import("../app.js");
const { syncShopSubdomains, shareSubdomainOf } = await import("./shopSubdomains.js");

const app = createApp();
let shopId: string;
let cookie: string;
let slug: string;

const me = () => request(app).get("/api/shops/me").set("Cookie", cookie);
const byDomain = (d: string) => request(app).get(`/api/page/-/by-domain/${d}`);
const sync = () => syncShopSubdomains({ shopIds: [shopId] });

function setFlag(on: boolean) {
  process.env.SHOP_SUBDOMAINS_ENABLED = on ? "true" : "false";
  __resetEnvCacheForTests();
}

/** What the dashboard is told, and whether a visitor to that name reaches the shop. */
async function both(host = `${slug}.getchairback.com`) {
  const [mine, lookup] = await Promise.all([me(), byDomain(host)]);
  expect(mine.status).toBe(200);
  return {
    shareSubdomain: mine.body.shareSubdomain as string | null,
    resolves: lookup.status === 200 && lookup.body.slug === slug,
  };
}

beforeAll(async () => {
  const email = `subdom-${randomToken(6)}@test.local`.toLowerCase();
  const signup = await request(app)
    .post("/api/auth/signup")
    .send({ email, password: "supersecret123", name: "Sub Domain", smsAttested: true, acceptTerms: true });
  expect(signup.status).toBe(201);
  cookie = (signup.headers["set-cookie"] as unknown as string[])[0]!;
  const shop = await request(app)
    .post("/api/shops")
    .set("Cookie", cookie)
    .send({ name: "Sub Domain", bookingUrl: "https://c.test", smsAttested: true });
  expect(shop.status).toBe(201);
  shopId = shop.body.id;
  slug = `subd-${Math.random().toString(36).slice(2, 8)}`;
  await prisma.shop.update({ where: { id: shopId }, data: { slug, publicPageEnabled: true, bookingMode: "native" } });
});

beforeEach(() => {
  attached.clear();
  refuse.clear();
});

afterEach(() => setFlag(false));

afterAll(async () => {
  await prisma.shop.deleteMany({ where: { id: shopId } });
  delete process.env.SHOP_SUBDOMAINS_ENABLED;
  __resetEnvCacheForTests();
});

describe("shop subdomains", () => {
  it("🔴 switched off: the job does nothing, nothing resolves, nothing is handed out", async () => {
    setFlag(false);
    expect((await sync()).skipped).toBe("disabled");
    await prisma.shop.update({ where: { id: shopId }, data: { subdomainHost: `${slug}.getchairback.com` } });
    expect(await both()).toEqual({ shareSubdomain: null, resolves: false });
    await prisma.shop.update({ where: { id: shopId }, data: { subdomainHost: null } });
  });

  it("switched on but not attached yet: not handed out, not resolved", async () => {
    setFlag(true);
    expect(await both()).toEqual({ shareSubdomain: null, resolves: false });
  });

  it("🔴 the job attaches the name, and from then on it is handed out AND resolves", async () => {
    setFlag(true);
    const r = await sync();
    expect(r.attached).toBe(1);
    expect(attached.has(`${slug}.getchairback.com`)).toBe(true);
    expect(await both()).toEqual({ shareSubdomain: `${slug}.getchairback.com`, resolves: true });
    // Idempotent: a second run has nothing to do.
    expect(await sync()).toEqual({ detached: 0, attached: 0, failed: 0 });
  });

  it("a refused attach is not recorded, so the name is not handed out, and the next run retries", async () => {
    setFlag(true);
    await prisma.shop.update({ where: { id: shopId }, data: { subdomainHost: null } });
    refuse.add(`${slug}.getchairback.com`);
    expect((await sync()).failed).toBe(1);
    expect(await both()).toEqual({ shareSubdomain: null, resolves: false });
    refuse.clear();
    expect((await sync()).attached).toBe(1);
    expect(await both()).toEqual({ shareSubdomain: `${slug}.getchairback.com`, resolves: true });
  });

  it("🔴 page switched off: the name is released, stops resolving and leaves the links", async () => {
    setFlag(true);
    await prisma.shop.update({ where: { id: shopId }, data: { publicPageEnabled: false } });
    expect((await both()).resolves).toBe(false);
    expect((await sync()).detached).toBe(1);
    const row = await prisma.shop.findUniqueOrThrow({ where: { id: shopId }, select: { subdomainHost: true } });
    expect(row.subdomainHost).toBeNull();
    await prisma.shop.update({ where: { id: shopId }, data: { publicPageEnabled: true } });
    expect((await sync()).attached).toBe(1);
  });

  it("🔴 a renamed handle: the old name stops resolving at once; the job moves the shop to the new one", async () => {
    setFlag(true);
    const oldHost = `${slug}.getchairback.com`;
    slug = `${slug}-x`;
    await prisma.shop.update({ where: { id: shopId }, data: { slug } });
    // Old name: the attached row no longer matches the shop's handle.
    expect((await byDomain(oldHost)).status).toBe(404);
    expect((await me()).body.shareSubdomain).toBeNull();
    const r = await sync();
    expect(r).toMatchObject({ detached: 1, attached: 1 });
    expect(attached.has(oldHost)).toBe(false);
    expect(await both()).toEqual({ shareSubdomain: `${slug}.getchairback.com`, resolves: true });
  });

  it("a name nobody holds, or a reserved one, is not found", async () => {
    setFlag(true);
    // Hex, not randomToken: its "_" is not a host name, so 1 run in 13 got a 400.
    expect((await byDomain(`nobody-${randomBytes(4).toString("hex")}.getchairback.com`)).status).toBe(404);
    expect((await byDomain("www.getchairback.com")).status).toBe(404);
    expect((await byDomain("api.getchairback.com")).status).toBe(404);
  });

  it("shareSubdomainOf is the same rule, pure", () => {
    setFlag(true);
    const live = { slug: "sharp", publicPageEnabled: true, subdomainHost: "sharp.getchairback.com" };
    expect(shareSubdomainOf(live)).toBe("sharp.getchairback.com");
    expect(shareSubdomainOf({ ...live, publicPageEnabled: false })).toBeNull();
    expect(shareSubdomainOf({ ...live, subdomainHost: null })).toBeNull();
    expect(shareSubdomainOf({ ...live, slug: "renamed" })).toBeNull();
    expect(shareSubdomainOf({ ...live, slug: "www", subdomainHost: "www.getchairback.com" })).toBeNull();
    setFlag(false);
    expect(shareSubdomainOf(live)).toBeNull();
  });
});
