import request from "supertest";
import type { Express } from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@chairback/db";
import { randomToken, __resetEnvCacheForTests } from "@chairback/config";
import { __setSendEmailForTests } from "../messaging/email.js";

/**
 * MARK A NO-SHOW AND CHOOSE WHETHER TO CHARGE (Eric, 2026-11-28: "i can mark
 * a client as a no show but choose whether ima charge or not").
 *
 * POST /appointments/:id/no-show {waiveFee: true} marks it without the fee a
 * kept card owes: nothing is charged, the card is let go, and the
 * appointment's cardFeeWaivedAt records that the barber chose it. Through the
 * real booking flow against a fake Stripe:
 *
 *   - waived: no charge at all, card released, the choice recorded and said;
 *   - 🔴 only the literal `true` waives - "true", 1 or no body charges as ever;
 *   - "waived" is never said of a fee that was never due (fees off);
 *   - undoing the no-show clears the waiver with it;
 *   - the agenda says which bookings keep a card (`cardKept`), so the
 *     calendar card knows to ask.
 */

const fake = vi.hoisted(() => {
  const setupIntents = new Map<string, { id: string; status: string; client_secret: string; customer: string; payment_method: string | null; metadata: Record<string, string> }>();
  const state = { charges: [] as Array<{ params: Record<string, unknown> }> };
  let n = 0;
  return {
    setupIntents,
    state,
    client: {
      customers: { create: vi.fn(async () => ({ id: `cus_fake_${++n}` })) },
      setupIntents: {
        create: vi.fn(async (params: { customer: string; metadata: Record<string, string> }) => {
          const id = `seti_fake_${++n}`;
          const si = { id, status: "requires_payment_method", client_secret: `${id}_secret`, customer: params.customer, payment_method: null as string | null, metadata: params.metadata };
          setupIntents.set(id, si);
          return si;
        }),
        retrieve: vi.fn(async (id: string) => setupIntents.get(id)!),
      },
      paymentMethods: {
        retrieve: vi.fn(async (id: string) => ({ id, card: { brand: "visa", last4: "4242" } })),
        detach: vi.fn(async (id: string) => ({ id })),
      },
      paymentIntents: {
        create: vi.fn(async (params: Record<string, unknown>) => {
          state.charges.push({ params });
          const id = `pi_fake_${++n}`;
          return { id, status: "succeeded", amount_received: params.amount, latest_charge: `ch_${id}` };
        }),
      },
      accounts: { retrieve: vi.fn(async () => ({ charges_enabled: true, payouts_enabled: true, details_submitted: true })) },
    },
    succeed(id: string) {
      const si = setupIntents.get(id)!;
      si.status = "succeeded";
      si.payment_method = `pm_${id}`;
    },
  };
});
vi.mock("../billing/stripe.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../billing/stripe.js")>()),
  stripeClient: () => fake.client,
}));
vi.mock("../services/barberNotify.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/barberNotify.js")>()),
  sendToBarber: vi.fn(async () => ({ pushed: true, texted: false, emailed: false })),
}));

let app: Express;
let cookie: string;
let shopId: string;
let slug: string;
let staffId: string;
let serviceId: string;
const email = `nswaive-${randomToken(6)}@test.local`.toLowerCase();
const ACCT = `acct_test_${randomToken(6)}`;
const FEES_ON = { chargeCardOnFileFees: true, cancelWindowHours: 24, cancelFeeBps: 5000 } as const;

function futureAtHour(daysAhead: number, hourUtc: number): Date {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + daysAhead);
  d.setUTCHours(hourUtc, 0, 0, 0);
  return d;
}

/** Run `fn` with the clock a minute past this booking's start. */
async function onceStarted<T>(appointmentId: string, fn: () => Promise<T>): Promise<T> {
  const { startsAt } = await prisma.appointment.findUniqueOrThrow({ where: { id: appointmentId }, select: { startsAt: true } });
  vi.useFakeTimers({ toFake: ["Date"], now: startsAt.getTime() + 60_000 });
  try {
    return await fn();
  } finally {
    vi.useRealTimers();
  }
}

/** Book through the public page; `saveCard` finishes the card step. */
async function book(daysAhead: number, hourUtc: number, saveCard = true) {
  const res = await request(app).post(`/api/book/${slug}`).send({
    staffId,
    serviceId,
    startsAt: futureAtHour(daysAhead, hourUtc).toISOString(),
    firstName: "Missed",
    lastName: "Appt",
    phone: "(302) 555-0178",
    email: `cust-${randomToken(4)}@example.com`,
  });
  expect(res.status).toBe(201);
  const token = res.body.manageToken as string;
  const appt = (await prisma.appointment.findUnique({ where: { manageToken: token }, select: { id: true } }))!;
  if (saveCard) {
    const row = (await prisma.cardOnFile.findUnique({ where: { appointmentId: appt.id } }))!;
    fake.succeed(row.stripeSetupIntentId);
    const saved = await request(app).post(`/api/book/manage/${token}/card-saved`);
    expect(saved.body.status).toBe("BOOKED");
  }
  return appt.id;
}

const markNoShow = (id: string, body?: unknown) =>
  onceStarted(id, () => {
    const req = request(app).post(`/api/booking/appointments/${id}/no-show`).set("Cookie", cookie);
    return body === undefined ? req : req.send(body as object);
  });
const setShop = (data: Record<string, unknown>) => prisma.shop.update({ where: { id: shopId }, data });
const facts = (appointmentId: string) =>
  Promise.all([
    prisma.appointment.findUniqueOrThrow({ where: { id: appointmentId }, select: { status: true, cardFeeWaivedAt: true } }),
    prisma.cardOnFile.findUnique({ where: { appointmentId }, select: { status: true } }),
  ]).then(([a, c]) => ({ status: a.status, waivedAt: a.cardFeeWaivedAt, card: c?.status }));

beforeAll(async () => {
  process.env.STRIPE_SECRET_KEY = "sk_test_dummy";
  process.env.STRIPE_CONNECT_WEBHOOK_SECRET = "whsec_test_dummy";
  __resetEnvCacheForTests();
  __setSendEmailForTests(async () => ({ status: "sent", id: `em_${randomToken(4)}` }));
  await import("../billing/stripe.js");
  await import("../billing/cardOnFile.js");
  const { createApp } = await import("../app.js");
  app = createApp();

  const signup = await request(app).post("/api/auth/signup").send({ email, password: "supersecret123", name: "NSW", smsAttested: true, acceptTerms: true });
  expect(signup.status).toBe(201);
  cookie = (signup.headers["set-cookie"] as unknown as string[])[0]!;
  const shop = await request(app).post("/api/shops").set("Cookie", cookie).send({ name: "Waive Cuts", bookingUrl: "https://book.test", smsAttested: true });
  shopId = shop.body.id;
  const patch = await request(app).patch("/api/shops/me").set("Cookie", cookie).send({ bookingMode: "native", timezone: "UTC", bookingLeadHours: 1 });
  slug = patch.body.slug;
  const staff = await request(app).post("/api/booking/staff").set("Cookie", cookie).send({ name: "Sam" });
  staffId = staff.body.id;
  const service = await request(app).post("/api/booking/services").set("Cookie", cookie).send({ name: "Haircut", durationMin: 30, price: 40, staffIds: [staffId] });
  serviceId = service.body.id;
  await request(app)
    .put(`/api/booking/staff/${staffId}/availability`)
    .set("Cookie", cookie)
    .send({ rules: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMin: 9 * 60, endMin: 17 * 60 })) });
  await setShop({ stripeConnectAccountId: ACCT, connectChargesEnabled: true, paymentsMode: "card_on_file", ...FEES_ON });
});

beforeEach(async () => {
  fake.state.charges.length = 0;
  await setShop({ ...FEES_ON, cardFeeFlatCents: null });
});

afterAll(async () => {
  __setSendEmailForTests(undefined);
  delete process.env.STRIPE_SECRET_KEY;
  delete process.env.STRIPE_CONNECT_WEBHOOK_SECRET;
  __resetEnvCacheForTests();
  const user = await prisma.user.findUnique({ where: { email } });
  if (user) {
    await prisma.shop.deleteMany({ where: { ownerId: user.id } });
    await prisma.user.delete({ where: { id: user.id } });
  }
  await prisma.$disconnect();
});

describe("Mark no-show, no fee", () => {
  it("🔴 waived: nothing charged, the card let go, the choice recorded and said", async () => {
    const id = await book(3, 10);
    const res = await markNoShow(id, { waiveFee: true });
    expect(res.status).toBe(200);
    expect(res.body.card).toEqual({ kind: "not_charged", why: "waived" });
    expect(fake.state.charges).toHaveLength(0);
    const f = await facts(id);
    expect(f.status).toBe("NO_SHOW");
    expect(f.card).toBe("released");
    expect(f.waivedAt).not.toBeNull();

    // The booking keeps saying so afterwards.
    const d = await onceStarted(id, () =>
      request(app).get(`/api/booking/appointments/${id}/detail`).set("Cookie", cookie),
    );
    expect(d.body.cardFeeWaivedAt).toEqual(expect.any(String));
    expect(d.body.cardFee ?? null).toBeNull();
  });

  it("the plain mark still charges the fee, and records no waiver", async () => {
    const id = await book(3, 11);
    const res = await markNoShow(id);
    expect(res.status).toBe(200);
    expect(res.body.card).toEqual({ kind: "charged", cents: 2000 });
    expect(fake.state.charges.map((c) => c.params.amount)).toEqual([2000]);
    expect((await facts(id)).waivedAt).toBeNull();
  });

  it("🔴 only the literal true waives: a string or a number charges as ever", async () => {
    const a = await book(3, 12);
    const b = await book(3, 13);
    expect((await markNoShow(a, { waiveFee: "true" })).body.card).toEqual({ kind: "charged", cents: 2000 });
    expect((await markNoShow(b, { waiveFee: 1 })).body.card).toEqual({ kind: "charged", cents: 2000 });
    expect(fake.state.charges).toHaveLength(2);
    expect((await facts(a)).waivedAt).toBeNull();
    expect((await facts(b)).waivedAt).toBeNull();
  });

  it("with no fee due (fees off), nothing is called waived", async () => {
    await setShop({ chargeCardOnFileFees: false });
    const id = await book(3, 14);
    const res = await markNoShow(id, { waiveFee: true });
    expect(res.status).toBe(200);
    expect(res.body.card).toEqual({ kind: "not_charged", why: "fees_off" });
    expect(fake.state.charges).toHaveLength(0);
    const f = await facts(id);
    expect(f.card).toBe("released");
    expect(f.waivedAt).toBeNull();
  });

  it("undoing the no-show clears the waiver with it", async () => {
    const id = await book(3, 15);
    await markNoShow(id, { waiveFee: true });
    expect((await facts(id)).waivedAt).not.toBeNull();
    const undo = await onceStarted(id, () =>
      request(app).post(`/api/booking/appointments/${id}/undo-no-show`).set("Cookie", cookie),
    );
    expect(undo.status).toBe(200);
    const f = await facts(id);
    expect(f.status).toBe("BOOKED");
    expect(f.waivedAt).toBeNull();
    expect(fake.state.charges).toHaveLength(0);
  });
});

describe("the agenda says which bookings keep a card", () => {
  it("cardKept on a booking with a saved card, absent on one without", async () => {
    const kept = await book(5, 10);
    const none = await book(5, 11, false);
    const from = futureAtHour(4, 0).toISOString();
    const to = futureAtHour(6, 0).toISOString();
    const res = await request(app)
      .get(`/api/booking/agenda?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`)
      .set("Cookie", cookie);
    expect(res.status).toBe(200);
    const rows = res.body.agenda as Array<{ id: string; cardKept?: boolean }>;
    expect(rows.find((r) => r.id === kept)?.cardKept).toBe(true);
    expect("cardKept" in rows.find((r) => r.id === none)!).toBe(false);
  });
});
