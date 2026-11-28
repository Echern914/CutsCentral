import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@chairback/db";
import { randomToken } from "@chairback/config";
import { createApp } from "../app.js";
import { readVisitTips } from "../engines/chairReport.js";

/**
 * Tips on the calendar. Drick, 2026-11-28: "tips dont get added to the daily
 * total".
 *
 * GET /api/booking/agenda carries `tip` (dollars) on every native appointment
 * that has one, so the calendar and Today can show "+ $25 tips" beside the
 * day's total. It is read through the same arithmetic as Insights
 * (engines/chairReport.ts), so the two can never quote a day's tips
 * differently: an online tip net of its refund, plus a recorded cash tip.
 */
const app = createApp();
const password = "supersecret123";
let cookie: string;
let shopId: string;
let staffId: string;
let serviceId: string;

function dayAt(daysAhead: number, hourUtc: number): Date {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + daysAhead);
  d.setUTCHours(hourUtc, 0, 0, 0);
  return d;
}

async function appointment(at: Date, over: Record<string, unknown> = {}) {
  return prisma.appointment.create({
    data: {
      shopId,
      staffId,
      serviceId,
      firstName: "Tip",
      status: "COMPLETED",
      startsAt: at,
      endsAt: new Date(at.getTime() + 40 * 60_000),
      priceAtBooking: 70,
      manageToken: randomToken(),
      ...over,
    },
    select: { id: true },
  });
}

async function onlineTip(appointmentId: string, cents: number, refundedCents = 0) {
  await prisma.payment.create({
    data: {
      shopId,
      appointmentId,
      purpose: "tip",
      stripePaymentIntentId: `pi_agendatip_${randomToken(10)}`,
      stripeConnectAccountId: "acct_agendatip_test",
      mode: "ahead",
      amount: cents,
      // A partial refund leaves the intent `succeeded` with refundedAmount set.
      status: "succeeded",
      refundedAmount: refundedCents,
    },
  });
}

type Row = { id: string; price: number | null; tip?: number };

async function agenda(): Promise<Row[]> {
  const from = dayAt(-2, 0).toISOString();
  const to = dayAt(2, 0).toISOString();
  const res = await request(app)
    .get(`/api/booking/agenda?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`)
    .set("Cookie", cookie);
  expect(res.status).toBe(200);
  return res.body.agenda as Row[];
}

beforeAll(async () => {
  const email = `agendatip-${randomToken(6)}@test.local`.toLowerCase();
  const signup = await request(app)
    .post("/api/auth/signup")
    .send({ email, password, name: "T", smsAttested: true, acceptTerms: true });
  cookie = (signup.headers["set-cookie"] as unknown as string[])[0]!;
  const shop = await request(app)
    .post("/api/shops")
    .set("Cookie", cookie)
    .send({ name: "Tip Total Cuts", bookingUrl: "https://book.test", smsAttested: true });
  expect(shop.status).toBe(201);
  await request(app)
    .patch("/api/shops/me")
    .set("Cookie", cookie)
    .send({ bookingMode: "native", timezone: "UTC" });
  shopId = (await request(app).get("/api/shops/me").set("Cookie", cookie)).body.id;
  staffId = (
    await request(app).post("/api/booking/staff").set("Cookie", cookie).send({ name: "Drick" })
  ).body.id;
  serviceId = (
    await request(app)
      .post("/api/booking/services")
      .set("Cookie", cookie)
      .send({ name: "VIP", durationMin: 40, price: 70, staffIds: [staffId] })
  ).body.id;
});

afterAll(async () => {
  await prisma.payment.deleteMany({ where: { shopId } });
  await prisma.appointment.deleteMany({ where: { shopId } });
  await prisma.$disconnect();
});

describe("tips on the agenda", () => {
  it("🔴 each booking carries its tip, online and cash, and one with no tip carries none", async () => {
    const cash = await appointment(dayAt(-1, 10), {
      recordedTipCents: 1500,
      recordedTipMethod: "cash",
      recordedTipAt: dayAt(-1, 11),
    });
    const online = await appointment(dayAt(-1, 11));
    // $10 online, $2.50 of it refunded: the tip is what the barber kept.
    await onlineTip(online.id, 1000, 250);
    const none = await appointment(dayAt(-1, 12));

    const rows = await agenda();
    const by = (id: string) => rows.find((r) => r.id === id)!;
    expect(by(cash.id).tip).toBe(15);
    expect(by(online.id).tip).toBe(7.5);
    expect("tip" in by(none.id)).toBe(false);
    // The price is untouched: a tip is never folded into it.
    expect(by(cash.id).price).toBe(70);
  });

  it("🔴 the agenda's tips are exactly what Insights reads for the same bookings", async () => {
    const rows = await agenda();
    const fromAgenda = rows.reduce((sum, r) => sum + Math.round((r.tip ?? 0) * 100), 0);
    const fromInsights = (
      await readVisitTips(prisma, shopId, dayAt(-2, 0), dayAt(2, 0))
    ).reduce((sum, t) => sum + t.cents, 0);
    expect(fromAgenda).toBe(fromInsights);
    expect(fromAgenda).toBeGreaterThan(0);
  });
});
