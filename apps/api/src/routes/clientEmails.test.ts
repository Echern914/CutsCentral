import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomToken } from "@chairback/config";
import { EMAIL_MESSAGE_MAX, EMAIL_SUBJECT_MAX } from "@chairback/config/clientEmails";
import { prisma } from "@chairback/db";
import { createApp } from "../app.js";

/**
 * THE SHOP'S OWN WORDS ON ITS CLIENTS' EMAILS, saved and previewed. (What the
 * emails then say: messaging/clientEmailWording.test.ts and
 * services/appointmentEmailPrice.test.ts.)
 */
const app = createApp();
const password = "supersecret123";
const userIds: string[] = [];

async function signup(label: string): Promise<{ cookie: string; userId: string }> {
  const email = `cemail-${label}-${randomToken(6)}@test.local`.toLowerCase();
  const res = await request(app)
    .post("/api/auth/signup")
    .send({ email, password, name: label, smsAttested: true, acceptTerms: true });
  expect(res.status).toBe(201);
  const user = await prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } });
  userIds.push(user.id);
  return { cookie: (res.headers["set-cookie"] as unknown as string[])[0]!, userId: user.id };
}

let owner: { cookie: string; userId: string };
let barber: { cookie: string; userId: string };
let shopId: string;

beforeAll(async () => {
  owner = await signup("owner");
  const shop = await request(app)
    .post("/api/shops")
    .set("Cookie", owner.cookie)
    .send({ name: "Email Test Shop", bookingUrl: "https://e.test", smsAttested: true });
  expect(shop.status).toBe(201);
  shopId = shop.body.id as string;
  await request(app)
    .patch("/api/shops/me")
    .set("Cookie", owner.cookie)
    .send({ bookingMode: "native", timezone: "America/New_York", clientNote: "Parking out back." });
  const staff = await request(app).post("/api/booking/staff").set("Cookie", owner.cookie).send({ name: "Sam" });
  await request(app)
    .post("/api/booking/services")
    .set("Cookie", owner.cookie)
    .send({ name: "Standard visit", durationMin: 30, price: 42.5, staffIds: [staff.body.id] });
  barber = await signup("barber");
  await prisma.shopMember.create({ data: { shopId, userId: barber.userId, role: "BARBER" } });
});

afterAll(async () => {
  if (shopId) await prisma.shop.deleteMany({ where: { id: shopId } });
  if (userIds.length) await prisma.user.deleteMany({ where: { id: { in: userIds } } });
});

const BLANK = {
  confirmEmailSubject: null,
  confirmEmailMessage: null,
  reminderEmailSubject: null,
  reminderEmailMessage: null,
  emailShowPrice: true,
};
const stored = () =>
  prisma.shop.findUniqueOrThrow({
    where: { id: shopId },
    select: {
      confirmEmailSubject: true,
      confirmEmailMessage: true,
      reminderEmailSubject: true,
      reminderEmailMessage: true,
      emailShowPrice: true,
    },
  });
const save = (body: object, cookie = owner.cookie) =>
  request(app).patch("/api/shops/me").set("Cookie", cookie).send(body);
const preview = (body: object, cookie = owner.cookie) =>
  request(app).post("/api/shops/me/email-preview").set("Cookie", cookie).send(body);

beforeEach(async () => {
  await prisma.shop.update({ where: { id: shopId }, data: BLANK });
});

describe("saving", () => {
  it("🔴 a shop that never touched it: our wording, price on", async () => {
    const me = await request(app).get("/api/shops/me").set("Cookie", owner.cookie);
    expect(me.body.shop ?? me.body).toMatchObject(BLANK);
  });

  it("🔴 saves all five, cleaned, and hands them back", async () => {
    const res = await save({
      confirmEmailSubject: "  You're in,\n{firstName} ",
      confirmEmailMessage: " Thanks!\n\n\n\nSee you {day}. ",
      reminderEmailSubject: "Tomorrow at {time}",
      reminderEmailMessage: "   ",
      emailShowPrice: false,
    });
    expect(res.status).toBe(200);
    const want = {
      confirmEmailSubject: "You're in, {firstName}",
      confirmEmailMessage: "Thanks!\n\nSee you {day}.",
      reminderEmailSubject: "Tomorrow at {time}",
      reminderEmailMessage: null,
      emailShowPrice: false,
    };
    expect(await stored()).toEqual(want);
    expect(res.body).toMatchObject(want);
  });

  it("🔴 a word we can't fill in is refused by name, and nothing in the request is saved", async () => {
    const res = await save({ confirmEmailSubject: "Hello", reminderEmailMessage: "Hi {name}, {price}" });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      error: "unknown_email_token",
      field: "reminderEmailMessage",
      tokens: ["{name}", "{price}"],
    });
    expect(await stored()).toEqual(BLANK);
  });

  it("too long is refused, never cut", async () => {
    expect((await save({ confirmEmailSubject: "a".repeat(EMAIL_SUBJECT_MAX + 1) })).status).toBe(400);
    expect((await save({ reminderEmailMessage: "a".repeat(EMAIL_MESSAGE_MAX + 1) })).status).toBe(400);
    expect(await stored()).toEqual(BLANK);
  });

  it("🔴 a barber seat can neither save nor preview", async () => {
    expect((await save({ emailShowPrice: false }, barber.cookie)).status).toBe(403);
    expect((await preview({ kind: "confirmation", showPrice: true }, barber.cookie)).status).toBe(403);
    expect(await stored()).toEqual(BLANK);
  });
});

describe("the preview", () => {
  it("🔴 a calendar in Acuity: the reminder its clients really get - no address, note or price", async () => {
    await prisma.shop.update({ where: { id: shopId }, data: { bookingMode: "acuity" } });
    try {
      const res = await preview({ kind: "reminder", message: "See you {day}!", showPrice: true });
      expect(res.status).toBe(200);
      expect(res.body.html).toMatch(/See you \w{3}, \w{3} \d+!/);
      expect(res.body.html).toContain("Standard visit");
      for (const not of ["$42.50", "Parking out back.", "Reschedule or cancel"]) {
        expect(res.body.html).not.toContain(not);
      }
    } finally {
      await prisma.shop.update({ where: { id: shopId }, data: { bookingMode: "native" } });
    }
  });

  it("🔴 the real email: what they typed, their service at its price, their note - and nothing saved", async () => {
    const res = await preview({
      kind: "confirmation",
      subject: "You're in, {firstName}",
      message: "See you at {time}!",
      showPrice: true,
    });
    expect(res.status).toBe(200);
    expect(res.body.subject).toBe("You're in, Jordan");
    expect(res.body.html).toMatch(/^<!doctype html>/i);
    // 2:00 PM on the SHOP's clock, whatever zone the server is in.
    for (const part of ["See you at 2:00 PM!", "Standard visit", "$42.50", "with Sam", "Parking out back."]) {
      expect(res.body.html).toContain(part);
    }
    expect(await stored()).toEqual(BLANK);
  });

  it("the reminder, in our words, with the price off", async () => {
    const res = await preview({ kind: "reminder", subject: null, message: null, showPrice: false });
    expect(res.body.subject).toBe("Reminder: Standard visit at Email Test Shop");
    expect(res.body.html).not.toContain("$42.50");
  });

  it("an email we don't have is refused", async () => {
    expect((await preview({ kind: "marketing", showPrice: true })).status).toBe(400);
  });
});
