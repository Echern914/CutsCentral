import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomToken } from "@chairback/config";
import { prisma } from "./client.js";
import { runWithShop } from "./tenant.js";

/**
 * HiddenMessageService is a TENANT table (migration
 * 20261098000000_hidden_message_services): the service names a shop took off
 * its Messages page's "By service" list. A shop session sees its own rows and
 * none of another shop's, and cannot write one into another shop - the database
 * half of the two-layer isolation (the engine also filters on shopId).
 *
 * Skips the live-role assertions cleanly if SET ROLE is not grantable here
 * (same probe as rls.test.ts).
 */
let userId: string;
let shopA: string;
let shopB: string;
let rlsActive = true;

beforeAll(async () => {
  const user = await prisma.user.create({
    data: { email: `hmsrls-${randomToken(6)}@test.local`, passwordHash: "x", name: "HMS" },
  });
  userId = user.id;
  shopA = (await prisma.shop.create({ data: { ownerId: userId, name: "HMS A", bookingUrl: "https://a.test", webhookSecret: randomToken() } })).id;
  shopB = (await prisma.shop.create({ data: { ownerId: userId, name: "HMS B", bookingUrl: "https://b.test", webhookSecret: randomToken() } })).id;
  // The SAME key in both shops: a name is not unique across shops.
  await prisma.hiddenMessageService.create({ data: { shopId: shopA, key: "name:braids" } });
  await prisma.hiddenMessageService.create({ data: { shopId: shopB, key: "name:braids" } });
  await prisma.hiddenMessageService.create({ data: { shopId: shopB, key: "name:house call" } });
  try {
    await runWithShop(shopA, async (tx) => {
      await tx.$executeRawUnsafe("SELECT 1");
    });
  } catch {
    rlsActive = false;
  }
});

afterAll(async () => {
  if (shopA && shopB) await prisma.shop.deleteMany({ where: { id: { in: [shopA, shopB] } } });
  if (userId) await prisma.user.delete({ where: { id: userId } });
  await prisma.$disconnect();
});

describe("HiddenMessageService in the catalog", () => {
  it("has RLS enabled AND forced, with the tenant_isolation policy", async () => {
    const rows = await prisma.$queryRawUnsafe<{ relrowsecurity: boolean; relforcerowsecurity: boolean }[]>(
      `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'HiddenMessageService' AND relkind = 'r'`,
    );
    expect(rows).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);
    const policies = await prisma.$queryRawUnsafe<{ policyname: string }[]>(
      `SELECT policyname FROM pg_policies WHERE tablename = 'HiddenMessageService'`,
    );
    expect(policies.map((p) => p.policyname)).toEqual(["tenant_isolation"]);
  });

  it("refuses a key that is not one of the list's two shapes", async () => {
    for (const key of ["group:abc", "id:", "name:", "braids", `name:${"x".repeat(200)}`]) {
      await expect(prisma.hiddenMessageService.create({ data: { shopId: shopA, key } }), key).rejects.toThrow();
    }
  });

  it("a shop's rows go with the shop", async () => {
    const gone = (await prisma.shop.create({ data: { ownerId: userId, name: "HMS C", bookingUrl: "https://c.test", webhookSecret: randomToken() } })).id;
    await prisma.hiddenMessageService.create({ data: { shopId: gone, key: "id:abc123" } });
    await prisma.shop.delete({ where: { id: gone } });
    expect(await prisma.hiddenMessageService.count({ where: { shopId: gone } })).toBe(0);
  });
});

describe("🔴 a shop session sees only its own hidden services", () => {
  it("an unfiltered read returns this shop's rows only", async () => {
    if (!rlsActive) return;
    const seen = await runWithShop(shopA, (tx) =>
      tx.hiddenMessageService.findMany({ where: { shopId: { in: [shopA, shopB] } }, select: { shopId: true, key: true } }),
    );
    expect(seen).toEqual([{ shopId: shopA, key: "name:braids" }]);
  });

  it("cannot hide a service for another shop, or put another shop's back", async () => {
    if (!rlsActive) return;
    await expect(
      runWithShop(shopA, (tx) => tx.hiddenMessageService.create({ data: { shopId: shopB, key: "name:fade" } })),
    ).rejects.toThrow();
    const removed = await runWithShop(shopA, (tx) =>
      tx.hiddenMessageService.deleteMany({ where: { shopId: shopB } }),
    );
    expect(removed.count).toBe(0);
    expect(await prisma.hiddenMessageService.count({ where: { shopId: shopB } })).toBe(2);
  });
});
