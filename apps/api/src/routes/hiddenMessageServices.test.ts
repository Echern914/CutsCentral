import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@chairback/db";
import { randomToken } from "@chairback/config";
import { createApp } from "../app.js";
import { __setSendEmailForTests } from "../messaging/email.js";
import {
  MAX_HIDDEN_MESSAGE_SERVICES,
  TooMany,
  applyHiddenChange,
  changeHiddenMessageServices,
  hiddenMessageServiceKeys,
  normalizeServiceKey,
} from "../engines/hiddenMessageServices.js";

/**
 * "ANY WAY FOR ME TO REMOVE SOME FROM HERE?" - hiding services from the
 * Messages page's By service list.
 *
 * What these hold down:
 *  - a hidden service is still SENT to the page, flagged, in every time
 *    window - so it can be offered back, and a message aimed at it still
 *    shows it picked;
 *  - a change is a change: putting one back never un-hides the others, and
 *    nothing the page's current window does not list is touched;
 *  - 🔴 hiding is a tidy-up of ONE list. Who a message reaches does not move,
 *    and the Clients filter still lists the service;
 *  - another shop's service cannot be hidden, another shop's hidden names
 *    never flag this shop's list, and a refused change stores nothing.
 */
const app = createApp();
const DAY = 86_400_000;
const emails: string[] = [];
const shopIds: string[] = [];

let cookie: string;
let shopId: string;
let otherShopId: string;
let fadeId: string;
let beardId: string;
let otherFadeId: string;

const ago = (days: number) => new Date(Date.now() - days * DAY);

async function clientWithVisit(serviceName: string, daysAgo: number, shop = shopId) {
  const client = await prisma.client.create({
    data: {
      shopId: shop,
      acuityClientKey: `test:${randomToken(8)}`,
      magicToken: randomToken(),
      firstName: "Client",
      email: `h${randomToken(6)}@example.com`.toLowerCase(),
      emailMarketingConsentAt: new Date("2026-01-01T00:00:00Z"),
    },
    select: { id: true },
  });
  await prisma.visit.create({
    data: {
      shopId: shop,
      clientId: client.id,
      acuityAppointmentId: `acu-${randomToken(8)}`,
      status: "COMPLETED",
      scheduledAt: ago(daysAgo),
      serviceName,
    },
  });
  return client.id;
}

type Option = { key: string; label: string; source: string; clients: number; hidden: boolean };
const list = async (sinceDays?: number): Promise<Option[]> => {
  const res = await request(app)
    .get(`/api/broadcasts/services${sinceDays ? `?sinceDays=${sinceDays}` : ""}`)
    .set("Cookie", cookie);
  expect(res.status).toBe(200);
  return res.body.options as Option[];
};
const hiddenLabels = async (sinceDays?: number) =>
  (await list(sinceDays)).filter((o) => o.hidden).map((o) => o.label).sort();
const change = (body: unknown) =>
  request(app).patch("/api/broadcasts/services/hidden").set("Cookie", cookie).send(body as object);
const stored = async (shop = shopId) =>
  (await prisma.hiddenMessageService.findMany({ where: { shopId: shop }, select: { key: true } })).map((r) => r.key).sort();

beforeAll(async () => {
  __setSendEmailForTests(async () => ({ id: `test-${randomToken(6)}`, status: "sent" as const }));
  const email = `hms-${randomToken(6)}@test.local`.toLowerCase();
  emails.push(email);
  const signup = await request(app)
    .post("/api/auth/signup")
    .send({ email, password: "supersecret123", name: "H", smsAttested: true, acceptTerms: true });
  expect(signup.status).toBe(201);
  cookie = (signup.headers["set-cookie"] as unknown as string[])[0]!;
  const shop = await request(app)
    .post("/api/shops")
    .set("Cookie", cookie)
    .send({ name: "Tidy List", bookingUrl: "https://t.test", smsAttested: true });
  expect(shop.status).toBe(201);
  shopId = shop.body.id as string;
  shopIds.push(shopId);
  await prisma.shop.update({
    where: { id: shopId },
    data: { addressStreet: "1 Main St", addressCity: "Newark", addressRegion: "NJ" },
  });
  fadeId = (await prisma.service.create({ data: { shopId, name: "Fade", durationMin: 30 }, select: { id: true } })).id;
  beardId = (
    await prisma.service.create({ data: { shopId, name: "Beard Trim", durationMin: 30 }, select: { id: true } })
  ).id;

  const owner = await prisma.user.findFirstOrThrow({ where: { email }, select: { id: true } });
  otherShopId = (
    await prisma.shop.create({
      data: {
        ownerId: owner.id,
        name: "Other Shop",
        slug: `hms-${randomToken(6)}`.toLowerCase(),
        bookingMode: "native",
        webhookSecret: randomToken(),
        timezone: "America/New_York",
      },
      select: { id: true },
    })
  ).id;
  shopIds.push(otherShopId);
  otherFadeId = (
    await prisma.service.create({ data: { shopId: otherShopId, name: "Fade", durationMin: 30 }, select: { id: true } })
  ).id;

  // The old system's names: two recent, one from long ago.
  await clientWithVisit("Braids", 15);
  await clientWithVisit("House Call", 20);
  await clientWithVisit("Old Special", 300);
  // A synced visit under the menu's own name, so Fade has someone.
  await clientWithVisit("Fade", 10);
});

afterAll(async () => {
  __setSendEmailForTests(undefined);
  const ids = shopIds.filter(Boolean);
  if (ids.length) await prisma.shop.deleteMany({ where: { id: { in: ids } } });
  if (emails.length) await prisma.user.deleteMany({ where: { email: { in: emails } } });
});

beforeEach(async () => {
  if (!shopId) throw new Error("setup failed");
  await prisma.hiddenMessageService.deleteMany({ where: { shopId: { in: shopIds } } });
  await prisma.broadcast.deleteMany({ where: { shopId } });
});

describe("the list says what is hidden", () => {
  it("nothing is hidden until the shop hides it", async () => {
    const options = await list();
    expect(options.map((o) => o.label).sort()).toEqual(["Beard Trim", "Braids", "Fade", "House Call", "Old Special"]);
    expect(options.every((o) => o.hidden === false)).toBe(true);
  });

  it("a hidden service stays in the answer, flagged, with its count unchanged", async () => {
    const before = await list();
    const res = await change({ hide: ["name:braids", `id:${beardId}`] });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, hidden: 2 });
    const after = await list();
    expect(after.filter((o) => o.hidden).map((o) => o.label).sort()).toEqual(["Beard Trim", "Braids"]);
    // Same entries, same counts: only the flag moved.
    expect(after.map(({ hidden: _h, ...o }) => o)).toEqual(before.map(({ hidden: _h, ...o }) => o));
  });

  it("hidden in one time window is hidden in every one", async () => {
    await change({ hide: ["name:braids"] });
    expect(await hiddenLabels()).toEqual(["Braids"]);
    expect(await hiddenLabels(90)).toEqual(["Braids"]);
    expect(await hiddenLabels(365)).toEqual(["Braids"]);
  });

  it("a name is stored the way the list spells its key, whatever case or spaces arrive", async () => {
    expect((await change({ hide: ["name:  BRAIDS "] })).status).toBe(200);
    expect(await stored()).toEqual(["name:braids"]);
    expect(await hiddenLabels()).toEqual(["Braids"]);
    expect(normalizeServiceKey("name:  House Call ")).toBe("name:house call");
    expect(normalizeServiceKey(`id:${fadeId}`)).toBe(`id:${fadeId}`);
    for (const bad of ["group:abc", "id:", "id:has space", "name:", "name:   ", "fade", ""]) {
      expect(normalizeServiceKey(bad), bad).toBeNull();
    }
  });
});

describe("a change is a change, not the whole set", () => {
  it("🔴 putting one back leaves the others hidden - including one this window does not list", async () => {
    // "Old Special" was last had 300 days ago: the 90-day list never shows it.
    await change({ hide: ["name:braids", "name:house call", "name:old special"] });
    expect((await list(90)).some((o) => o.label === "Old Special")).toBe(false);
    const res = await change({ show: ["name:braids"] });
    expect(res.body).toEqual({ ok: true, hidden: 2 });
    expect(await stored()).toEqual(["name:house call", "name:old special"]);
    expect(await hiddenLabels()).toEqual(["House Call", "Old Special"]);
  });

  it("hide and put back in one request, all or nothing", async () => {
    await change({ hide: ["name:braids"] });
    const res = await change({ hide: ["name:house call"], show: ["name:braids"] });
    expect(res.status).toBe(200);
    expect(await stored()).toEqual(["name:house call"]);
  });

  it("a second tap changes nothing and does not fail", async () => {
    expect((await change({ hide: ["name:braids"] })).status).toBe(200);
    const again = await change({ hide: ["name:braids"] });
    expect(again.status).toBe(200);
    expect(again.body.hidden).toBe(1);
    // Putting back what is not hidden is not an error either.
    const back = await change({ show: ["name:house call"] });
    expect(back.status).toBe(200);
    expect(await stored()).toEqual(["name:braids"]);
  });

  it("an empty change is fine and changes nothing", async () => {
    await change({ hide: ["name:braids"] });
    expect((await change({})).body).toEqual({ ok: true, hidden: 1 });
    expect(await stored()).toEqual(["name:braids"]);
  });
});

describe("🔴 hiding tidies ONE list and nothing else", () => {
  it("a message aimed at a hidden service reaches the same people, and can still be written", async () => {
    const aimed = { channel: "email", services: { keys: ["name:braids"], sinceDays: null } };
    const before = await request(app).post("/api/broadcasts/preview").set("Cookie", cookie).send(aimed);
    expect(before.body.reachable).toBe(1);
    await change({ hide: ["name:braids"] });
    const after = await request(app).post("/api/broadcasts/preview").set("Cookie", cookie).send(aimed);
    expect(after.status).toBe(200);
    expect(after.body.reachable).toBe(1);
    const draft = await request(app)
      .post("/api/broadcasts")
      .set("Cookie", cookie)
      .send({ ...aimed, subject: "Braids week", body: "Book your braids." });
    expect(draft.status).toBe(201);
  });

  it("the Clients filter still lists a service hidden from the message list", async () => {
    await change({ hide: ["name:braids", `id:${fadeId}`] });
    const res = await request(app).get("/api/dashboard/clients/service-options").set("Cookie", cookie);
    expect(res.status).toBe(200);
    const labels = (res.body.options as { label: string }[]).map((o) => o.label);
    expect(labels).toContain("Braids");
    expect(labels).toContain("Fade");
  });

  it("the service itself is untouched", async () => {
    const before = await prisma.service.findUniqueOrThrow({ where: { id: fadeId } });
    await change({ hide: [`id:${fadeId}`] });
    expect(await prisma.service.findUniqueOrThrow({ where: { id: fadeId } })).toEqual(before);
  });
});

describe("🔴 what is refused, and that a refusal stores nothing", () => {
  it("another shop's service, or one that does not exist - and the good key beside it is not stored either", async () => {
    for (const key of [`id:${otherFadeId}`, "id:nosuchservice"]) {
      const res = await change({ hide: ["name:braids", key] });
      expect(res.status, key).toBe(400);
      expect(res.body.error).toBe("unknown_service");
    }
    expect(await stored()).toEqual([]);
    expect(await stored(otherShopId)).toEqual([]);
  });

  it("another shop's hidden names never flag this shop's list, even for the same name", async () => {
    await prisma.hiddenMessageService.create({ data: { shopId: otherShopId, key: "name:braids" } });
    await prisma.hiddenMessageService.create({ data: { shopId: otherShopId, key: `id:${fadeId}` } });
    expect(await hiddenLabels()).toEqual([]);
    // And putting "it" back here does not touch the other shop's rows.
    await change({ show: ["name:braids", `id:${fadeId}`] });
    expect(await stored(otherShopId)).toEqual([`id:${fadeId}`, "name:braids"].sort());
  });

  it("a key that is not a key, and one named on both sides", async () => {
    for (const body of [
      { hide: ["group:abc"] },
      { hide: ["id:"] },
      { hide: ["name:   "] },
      { hide: ["fade"] },
      { show: ["not a key"] },
      { hide: ["name:braids"], show: ["name:  Braids"] },
      { hide: "name:braids" },
      { hide: ["name:braids"], everything: true },
      { hide: [`name:${"x".repeat(200)}`] },
    ]) {
      const res = await change(body);
      expect(res.status, JSON.stringify(body).slice(0, 60)).toBe(400);
    }
    expect(await stored()).toEqual([]);
  });

  it("more than the limit is refused whole: the row that would have fitted is not kept", async () => {
    await prisma.hiddenMessageService.createMany({
      data: Array.from({ length: MAX_HIDDEN_MESSAGE_SERVICES - 1 }, (_v, i) => ({ shopId, key: `name:filler ${i}` })),
    });
    const over = await change({ hide: ["name:braids", "name:house call"] });
    expect(over.status).toBe(400);
    expect(over.body.error).toBe("too_many_hidden");
    expect(await prisma.hiddenMessageService.count({ where: { shopId } })).toBe(MAX_HIDDEN_MESSAGE_SERVICES - 1);
    // Exactly the limit is allowed, and putting some back makes room again.
    const fits = await change({ hide: ["name:braids"] });
    expect(fits.body).toEqual({ ok: true, hidden: MAX_HIDDEN_MESSAGE_SERVICES });
    const swap = await change({ hide: ["name:house call"], show: ["name:filler 0"] });
    expect(swap.body).toEqual({ ok: true, hidden: MAX_HIDDEN_MESSAGE_SERVICES });
  });

  it("signed out is refused", async () => {
    const res = await request(app).patch("/api/broadcasts/services/hidden").send({ hide: ["name:braids"] });
    expect(res.status).toBe(401);
    expect(await stored()).toEqual([]);
  });

  it("the engine holds the shop line on its own, without the route", async () => {
    const res = await changeHiddenMessageServices(otherShopId, { hide: [`id:${fadeId}`], show: [] });
    expect(res).toEqual({ ok: false, reason: "unknown_service" });
    expect(await stored(otherShopId)).toEqual([]);
  });
});

/**
 * 🔴 TWO LAYERS, EACH PROVEN ALONE. The database's row rules keep one shop out
 * of another's rows (packages/db hiddenMessageServiceRls.test.ts). These run
 * the engine's queries on the test's own connection, which those rules do NOT
 * apply to, so what holds here is the `shopId` the code writes into each query.
 * Without these, deleting any one of those filters passes every other test.
 */
describe("🔴 the code's own shop filters, with the database's row rules out of the picture", () => {
  it("reading what is hidden returns this shop's keys only", async () => {
    await prisma.hiddenMessageService.createMany({
      data: [
        { shopId, key: "name:braids" },
        { shopId: otherShopId, key: "name:house call" },
      ],
    });
    const keys = await prisma.$transaction((tx) => hiddenMessageServiceKeys(tx, shopId));
    expect([...keys]).toEqual(["name:braids"]);
  });

  it("another shop's service id is refused by the lookup itself", async () => {
    const res = await prisma.$transaction((tx) =>
      applyHiddenChange(tx, shopId, new Set([`id:${otherFadeId}`]), new Set()),
    );
    expect(res).toEqual({ ok: false, reason: "unknown_service" });
    expect(await stored()).toEqual([]);
  });

  it("the count, and so the limit, is this shop's: a full shop next door does not block this one", async () => {
    await prisma.hiddenMessageService.createMany({
      data: Array.from({ length: MAX_HIDDEN_MESSAGE_SERVICES }, (_v, i) => ({ shopId: otherShopId, key: `name:filler ${i}` })),
    });
    const res = await prisma.$transaction((tx) => applyHiddenChange(tx, shopId, new Set(["name:braids"]), new Set()));
    expect(res).toEqual({ ok: true, hidden: 1 });
  });

  it("putting one back removes this shop's row and leaves the same name hidden next door", async () => {
    await prisma.hiddenMessageService.createMany({
      data: [
        { shopId, key: "name:braids" },
        { shopId: otherShopId, key: "name:braids" },
      ],
    });
    const res = await prisma.$transaction((tx) => applyHiddenChange(tx, shopId, new Set(), new Set(["name:braids"])));
    expect(res).toEqual({ ok: true, hidden: 0 });
    expect(await stored(otherShopId)).toEqual(["name:braids"]);
  });

  it("over the limit throws inside the transaction, so nothing of the change is kept", async () => {
    await prisma.hiddenMessageService.createMany({
      data: Array.from({ length: MAX_HIDDEN_MESSAGE_SERVICES }, (_v, i) => ({ shopId, key: `name:filler ${i}` })),
    });
    await expect(
      prisma.$transaction((tx) => applyHiddenChange(tx, shopId, new Set(["name:braids"]), new Set())),
    ).rejects.toBeInstanceOf(TooMany);
    expect(await prisma.hiddenMessageService.count({ where: { shopId } })).toBe(MAX_HIDDEN_MESSAGE_SERVICES);
  });
});
