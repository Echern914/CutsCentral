import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@chairback/db";
import { randomToken } from "@chairback/config";
import { createApp } from "../app.js";

/**
 * Operator portal: the gate (only isAdmin sessions get in - a normal customer
 * 404s) and the comp toggle (flips a shop to full access independent of Stripe).
 */
const app = createApp();
// Lowercased: signup stores email.toLowerCase(), and randomToken (base64url)
// can include uppercase - so lookups by the raw value would miss the row.
const adminEmail = `admin-${randomToken(6)}@test.local`.toLowerCase();
const userEmail = `user-${randomToken(6)}@test.local`.toLowerCase();
const password = "supersecret123";
let adminCookie: string;
let userCookie: string;
let targetShopId: string;

async function signupAndShop(email: string, shopName: string): Promise<string> {
  const signup = await request(app)
    .post("/api/auth/signup")
    .send({ email, password, name: shopName, smsAttested: true, acceptTerms: true });
  expect(signup.status).toBe(201);
  const cookie = (signup.headers["set-cookie"] as unknown as string[])[0]!;
  const shop = await request(app)
    .post("/api/shops")
    .set("Cookie", cookie)
    .send({ name: shopName, bookingUrl: "https://admin.test", smsAttested: true });
  expect(shop.status).toBe(201);
  return cookie;
}

beforeAll(async () => {
  adminCookie = await signupAndShop(adminEmail, "Admin Shop");
  userCookie = await signupAndShop(userEmail, "Normal Shop");
  // Promote the admin directly (no self-serve path exists, by design).
  await prisma.user.update({ where: { email: adminEmail }, data: { isAdmin: true } });
  const target = await prisma.shop.findFirst({
    where: { owner: { email: userEmail } },
  });
  targetShopId = target!.id;
});

afterAll(async () => {
  for (const email of [adminEmail, userEmail]) {
    const user = await prisma.user.findUnique({ where: { email } });
    if (user) {
      await prisma.shop.deleteMany({ where: { ownerId: user.id } });
      await prisma.user.delete({ where: { id: user.id } });
    }
  }
  await prisma.$disconnect();
});

describe("admin portal gate", () => {
  it("404s for a non-admin session", async () => {
    const res = await request(app).get("/api/admin-portal/metrics").set("Cookie", userCookie);
    expect(res.status).toBe(404);
  });

  it("rejects a logged-out request", async () => {
    // requireUser runs first and 401s with no session; authenticated
    // non-admins get the existence-hiding 404 (asserted above).
    const res = await request(app).get("/api/admin-portal/metrics");
    expect(res.status).toBe(401);
  });

  it("serves metrics to an admin", async () => {
    const res = await request(app).get("/api/admin-portal/metrics").set("Cookie", adminCookie);
    expect(res.status).toBe(200);
    expect(res.body.totalShops).toBeGreaterThanOrEqual(2);
    expect(typeof res.body.mrrEstimate).toBe("number");
  });

  it("lists shops with owner emails", async () => {
    const res = await request(app).get("/api/admin-portal/shops").set("Cookie", adminCookie);
    expect(res.status).toBe(200);
    const target = res.body.shops.find((s: { id: string }) => s.id === targetShopId);
    expect(target.ownerEmail).toBe(userEmail);
  });

  it("404s analytics for a non-admin", async () => {
    const res = await request(app)
      .get("/api/admin-portal/analytics")
      .set("Cookie", userCookie);
    expect(res.status).toBe(404);
  });

  it("serves platform analytics to an admin", async () => {
    const res = await request(app)
      .get("/api/admin-portal/analytics?days=30")
      .set("Cookie", adminCookie);
    expect(res.status).toBe(200);
    expect(res.body.days).toBe(30);
    // A dense daily series spanning the window.
    expect(res.body.visitsByDay).toHaveLength(30);
    expect(Array.isArray(res.body.topServices)).toBe(true);
    expect(Array.isArray(res.body.topRewards)).toBe(true);
    expect(typeof res.body.completedVisits).toBe("number");
    expect(typeof res.body.sms.sent).toBe("number");
  });

  it("clamps the analytics window to a sane range", async () => {
    // days=1 is below the floor (7); the server clamps it.
    const res = await request(app)
      .get("/api/admin-portal/analytics?days=1")
      .set("Cookie", adminCookie);
    expect(res.status).toBe(200);
    expect(res.body.days).toBe(7);
    expect(res.body.visitsByDay).toHaveLength(7);
  });
});

describe("comp access toggle", () => {
  it("a non-admin cannot comp anyone", async () => {
    const res = await request(app)
      .post(`/api/admin-portal/shops/${targetShopId}/comp`)
      .set("Cookie", userCookie)
      .send({ compAccess: true });
    expect(res.status).toBe(404);
  });

  it("admin comps a shop and the flag is reflected back, then revokes it", async () => {
    const comp = await request(app)
      .post(`/api/admin-portal/shops/${targetShopId}/comp`)
      .set("Cookie", adminCookie)
      .send({ compAccess: true });
    expect(comp.status).toBe(200);
    expect(comp.body.compAccess).toBe(true);

    // The shop's own billing status reflects the comp (the dashboard reads this).
    const billing = await request(app).get("/api/billing").set("Cookie", userCookie);
    expect(billing.body.compAccess).toBe(true);
    expect(billing.body.hasAccess).toBe(true);

    // The admin shops list shows it comped too.
    const listed = await request(app).get("/api/admin-portal/shops").set("Cookie", adminCookie);
    const row = listed.body.shops.find((s: { id: string }) => s.id === targetShopId);
    expect(row.compAccess).toBe(true);

    // Revoke flips it back.
    const revoke = await request(app)
      .post(`/api/admin-portal/shops/${targetShopId}/comp`)
      .set("Cookie", adminCookie)
      .send({ compAccess: false });
    expect(revoke.status).toBe(200);
    expect(revoke.body.compAccess).toBe(false);
    const after = await request(app).get("/api/billing").set("Cookie", userCookie);
    expect(after.body.compAccess).toBe(false);

    // The comp ENDING is recorded, so a lapse is worded "complimentary access
    // has ended" rather than "trial ended" (lapseReasonFor).
    const stamped = await prisma.shop.findUnique({
      where: { id: targetShopId },
      select: { compEndedAt: true },
    });
    expect(stamped!.compEndedAt).toBeInstanceOf(Date);

    // Comping again clears it; un-comping again re-stamps.
    await request(app)
      .post(`/api/admin-portal/shops/${targetShopId}/comp`)
      .set("Cookie", adminCookie)
      .send({ compAccess: true });
    const cleared = await prisma.shop.findUnique({
      where: { id: targetShopId },
      select: { compEndedAt: true },
    });
    expect(cleared!.compEndedAt).toBeNull();
    await request(app)
      .post(`/api/admin-portal/shops/${targetShopId}/comp`)
      .set("Cookie", adminCookie)
      .send({ compAccess: false });
  });

  it("compAccess unlocks access independent of Stripe (pure check)", async () => {
    // The access-gate semantics with billing ENABLED are covered in
    // billing.test.ts; here we assert the comp branch directly so it's not
    // dependent on this file's billing-disabled env.
    const { hasActiveAccess } = await import("../billing/stripe.js");
    const lapsed = { subscriptionStatus: "canceled", trialEndsAt: new Date(0), pastDueSince: null };
    expect(hasActiveAccess(lapsed, { enabled: true })).toBe(false);
    expect(hasActiveAccess({ ...lapsed, compAccess: true }, { enabled: true })).toBe(true);
  });
});

describe("which plan each shop chose", () => {
  it("lists a shop's plan and counts paying shops by plan", async () => {
    await prisma.shop.update({
      where: { id: targetShopId },
      data: { plan: "pro_ai", subscriptionStatus: "active", stripeSubscriptionId: `sub_test_${randomToken(6)}` },
    });
    try {
      const listed = await request(app).get("/api/admin-portal/shops").set("Cookie", adminCookie);
      const row = listed.body.shops.find((s: { id: string }) => s.id === targetShopId);
      expect(row.plan).toBe("pro_ai");
      expect(row.subscribed).toBe(true);

      const metrics = await request(app).get("/api/admin-portal/metrics").set("Cookie", adminCookie);
      expect(metrics.body.payingByPlan.pro_ai).toBeGreaterThanOrEqual(1);
      // The split adds up to the Paying card.
      const sum = Object.values(metrics.body.payingByPlan as Record<string, number>).reduce((a, b) => a + b, 0);
      expect(sum).toBe(metrics.body.paying);
    } finally {
      await prisma.shop.update({
        where: { id: targetShopId },
        data: { plan: "free", subscriptionStatus: "none", stripeSubscriptionId: null },
      });
    }
  });
});

describe("giving a shop a free trial", () => {
  const give = (cookie = adminCookie) =>
    request(app).post(`/api/admin-portal/shops/${targetShopId}/trial`).set("Cookie", cookie).send({});
  const DAY = 86_400_000;
  const read = () =>
    prisma.shop.findUniqueOrThrow({
      where: { id: targetShopId },
      select: { trialEndsAt: true, trialReminderStage: true, compEndedAt: true },
    });
  const lapsed = {
    trialEndsAt: new Date(Date.now() - 60 * DAY),
    trialReminderStage: 5,
    compAccess: false,
    compEndedAt: new Date(Date.now() - DAY),
    subscriptionStatus: "none",
    studentStatus: null,
  };
  const reset = (data: object = {}) =>
    prisma.shop.update({ where: { id: targetShopId }, data: { ...lapsed, ...data } });

  it("a non-admin cannot", async () => {
    await reset();
    expect((await give(userCookie)).status).toBe(404);
    expect((await read()).trialEndsAt!.getTime()).toBe(lapsed.trialEndsAt.getTime());
  });

  it("🔴 a lapsed shop gets 14 days from now, with the reminder emails and the ended comp reset", async () => {
    await reset();
    const res = await give();
    expect(res.status).toBe(200);
    const row = await read();
    const days = (row.trialEndsAt!.getTime() - Date.now()) / DAY;
    expect(days).toBeGreaterThan(13.99);
    expect(days).toBeLessThanOrEqual(14);
    expect(res.body.trialEndsAt).toBe(row.trialEndsAt!.toISOString());
    expect(row.trialReminderStage).toBe(0);
    expect(row.compEndedAt).toBeNull();
  });

  it("🔴 a second press never stacks another trial", async () => {
    await reset();
    expect((await give()).status).toBe(200);
    const first = (await read()).trialEndsAt!.getTime();
    const again = await give();
    expect(again.status).toBe(409);
    expect(again.body.error).toBe("trial_running");
    expect((await read()).trialEndsAt!.getTime()).toBe(first);
  });

  it("a shop Stripe or a school already decides is refused, unchanged", async () => {
    for (const subscriptionStatus of ["active", "trialing", "past_due", "unpaid"]) {
      await reset({ subscriptionStatus });
      const res = await give();
      expect(res.status, subscriptionStatus).toBe(409);
      expect(res.body.error).toBe("has_subscription");
    }
    await reset({ studentStatus: "enrolled" });
    expect((await give()).body.error).toBe("student_business");
    expect((await read()).trialEndsAt!.getTime()).toBe(lapsed.trialEndsAt.getTime());
    await reset();
  });

  it("an unknown shop is a 404", async () => {
    const res = await request(app).post("/api/admin-portal/shops/nope/trial").set("Cookie", adminCookie).send({});
    expect(res.status).toBe(404);
  });
});
