import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@chairback/db";
import { randomToken, __resetEnvCacheForTests } from "@chairback/config";
import { createApp } from "../app.js";
import { __setPushSenderForTests, type PushPayload } from "../messaging/push.js";
import { shopLocalDayWindow } from "../engines/serviceDailyLimit.js";
import { firstNameKey } from "../engines/kioskAppointmentCheckIn.js";
import { kioskShopKey } from "../middleware/rateLimit.js";

/**
 * "I HAVE AN APPOINTMENT" AT THE SHOP'S TABLET.
 *
 * A client who booked ahead types a first name and the last four digits of
 * their phone; their own booking for today is marked arrived and the tablet
 * is told who they are with and when. No texted code - it has to work while
 * texting is off, which is how production runs.
 *
 * 🔴 WHAT THESE TESTS HOLD. It is the one kiosk endpoint that answers about a
 * person without a texted code, so the contract is narrow on purpose:
 *   - every miss is the SAME body, whatever was wrong;
 *   - a hit says a barber's name and a time, and nothing else about anyone;
 *   - two people behind the same name and digits are shown neither booking;
 *   - only today's, still-running, BOOKED appointments at THIS shop count;
 *   - the heads-up goes to the person on that chair, once.
 */

const app = createApp();
const emails: string[] = [];
const OWNER_DEVICE = "https://push.test/kac-owner";
const MATE_DEVICE = "https://push.test/kac-mate";

let ownerCookie = "";
let ownerId = "";
let mateId = "";
let shopId = "";
let kioskToken = "";
let ownerChair = ""; // no login of its own: the owner hears about it
let mateChair = ""; // worked by a barber's login
let serviceId = "";
let pushes: { endpoint: string; payload: PushPayload }[] = [];

const ORIGINAL_SMS = process.env.SMS_ENABLED;
const MISS = { ok: true, found: false };

const post = (path: string, body: unknown) => request(app).post(path).send(body as object);
const checkIn = (firstName: string, last4: string, token = kioskToken) =>
  post("/api/walk-in/kiosk/appointment/check-in", { token, firstName, last4 });

async function signup(label: string) {
  const email = `${label}-${randomToken(6)}@test.local`.toLowerCase();
  emails.push(email);
  const res = await request(app)
    .post("/api/auth/signup")
    .send({ email, password: "supersecret123", name: label, smsAttested: true, acceptTerms: true });
  expect(res.status).toBe(201);
  const user = await prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } });
  return { userId: user.id, cookie: (res.headers["set-cookie"] as unknown as string[])[0]! };
}

/**
 * A start time that is TODAY in a UTC shop and not over, whenever the suite
 * runs: half an hour from now, or - in the last half hour before midnight -
 * ten minutes ago (still inside its own 45 minutes).
 */
function todaySlot(offsetMin = 0): { startsAt: Date; endsAt: Date } {
  const now = Date.now();
  const dayEnd = shopLocalDayWindow(new Date(now), "UTC").end.getTime();
  const base = now + 30 * 60_000 < dayEnd ? now + 30 * 60_000 : now - 10 * 60_000;
  const startsAt = new Date(base + offsetMin * 1000);
  return { startsAt, endsAt: new Date(startsAt.getTime() + 45 * 60_000) };
}

async function book(over: {
  firstName: string;
  phone?: string | null;
  staffId?: string;
  shop?: string;
  service?: string;
  status?: "BOOKED" | "PENDING" | "CANCELED" | "NO_SHOW" | "COMPLETED";
  startsAt?: Date;
  endsAt?: Date;
  clientId?: string;
  offsetMin?: number;
}) {
  const slot = todaySlot(over.offsetMin ?? 0);
  return prisma.appointment.create({
    data: {
      shopId: over.shop ?? shopId,
      staffId: over.staffId ?? ownerChair,
      serviceId: over.service ?? serviceId,
      firstName: over.firstName,
      lastName: "Private",
      phone: over.phone === undefined ? "+12125550142" : over.phone,
      status: over.status ?? "BOOKED",
      startsAt: over.startsAt ?? slot.startsAt,
      endsAt: over.endsAt ?? slot.endsAt,
      manageToken: randomToken(),
      ...(over.clientId ? { clientId: over.clientId } : {}),
    },
    select: { id: true, startsAt: true },
  });
}

const row = (id: string) =>
  prisma.appointment.findUniqueOrThrow({
    where: { id },
    select: { checkInStatus: true, checkedInAt: true, status: true },
  });

/** The push is fire-and-forget; let it land before counting. */
async function settled() {
  for (let i = 0; i < 20; i += 1) await new Promise((r) => setTimeout(r, 15));
}

beforeAll(async () => {
  process.env.WALK_IN_MODE_ENABLED = "true";
  __resetEnvCacheForTests();
  __setPushSenderForTests({
    send: async (sub, payload) => {
      pushes.push({
        endpoint: (sub as { endpoint: string }).endpoint,
        payload: JSON.parse(payload) as PushPayload,
      });
    },
  });

  const owner = await signup("kac-owner");
  ownerCookie = owner.cookie;
  ownerId = owner.userId;
  const shop = await request(app)
    .post("/api/shops")
    .set("Cookie", ownerCookie)
    .send({ name: "Arrival Cuts", smsAttested: true });
  shopId = shop.body.id;
  await request(app)
    .patch("/api/shops/me")
    .set("Cookie", ownerCookie)
    .send({ bookingMode: "native", timezone: "UTC", walkInEnabled: true });

  ownerChair = (
    await request(app).post("/api/booking/staff").set("Cookie", ownerCookie).send({ name: "Dre" })
  ).body.id;
  mateChair = (
    await request(app).post("/api/booking/staff").set("Cookie", ownerCookie).send({ name: "Mo" })
  ).body.id;
  serviceId = (
    await request(app)
      .post("/api/booking/services")
      .set("Cookie", ownerCookie)
      .send({ name: "Fade", durationMin: 45, price: 40, staffIds: [ownerChair, mateChair] })
  ).body.id;

  const mate = await signup("kac-mate");
  mateId = mate.userId;
  await prisma.shopMember.create({
    data: { shopId, userId: mateId, role: "BARBER", staffId: mateChair },
  });
  await prisma.staff.update({ where: { id: mateChair }, data: { userId: mateId } });
  for (const [userId, endpoint] of [
    [ownerId, OWNER_DEVICE],
    [mateId, MATE_DEVICE],
  ] as const) {
    await prisma.pushSubscription.create({
      data: { shopId, userId, kind: "web", endpoint, p256dh: "fake-p256dh", auth: "fake-auth" },
    });
  }

  const mint = await request(app)
    .post("/api/shops/me/walk-in-kiosk-token")
    .set("Cookie", ownerCookie);
  expect(mint.status).toBe(200);
  kioskToken = /#k=([A-Za-z0-9_-]+)/.exec(mint.body.url)![1]!;
});

beforeEach(async () => {
  await settled();
  pushes = [];
  await prisma.appointment.deleteMany({ where: { shopId } });
  await prisma.client.deleteMany({ where: { shopId } });
});

afterAll(async () => {
  __setPushSenderForTests(undefined);
  delete process.env.WALK_IN_MODE_ENABLED;
  if (ORIGINAL_SMS === undefined) delete process.env.SMS_ENABLED;
  else process.env.SMS_ENABLED = ORIGINAL_SMS;
  __resetEnvCacheForTests();
  await prisma.teamLink.deleteMany({ where: { teamShopId: shopId } });
  for (const email of emails) {
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) continue;
    await prisma.shop.deleteMany({ where: { ownerId: user.id } });
    await prisma.user.delete({ where: { id: user.id } });
  }
  await prisma.$disconnect();
});

describe("a booked client checks in", () => {
  it("marks their booking arrived and says who they are with, and when - and nothing else", async () => {
    const appt = await book({ firstName: "Marcus" });
    const res = await checkIn("Marcus", "0142");
    expect(res.status).toBe(200);
    // The WHOLE body. A new field here is a new thing the tablet says about
    // someone, and should be a decision rather than an accident.
    expect(res.body).toEqual({
      ok: true,
      found: true,
      with: "Dre",
      startsAt: appt.startsAt.toISOString(),
      timezone: "UTC",
      more: 0,
    });
    expect(JSON.stringify(res.body)).not.toMatch(/Private|2125550142|Fade|40/);

    const after = await row(appt.id);
    expect(after.checkInStatus).toBe("arrived");
    expect(after.checkedInAt).not.toBeNull();
    expect(after.status).toBe("BOOKED");
  });

  it("is forgiving about how the name is typed, never about which name it is", async () => {
    const appt = await book({ firstName: "José" });
    expect((await checkIn("  jose ", "0142")).body.found).toBe(true);
    expect((await row(appt.id)).checkInStatus).toBe("arrived");

    expect(firstNameKey("JOSÉ")).toBe("jose");
    expect(firstNameKey("Mary Ann")).toBe("mary");
    expect(firstNameKey("O'Neil")).toBe("o");
    expect(firstNameKey("  ")).toBe("");
  });

  it("uses the number on the client's record when the booking carries none", async () => {
    const client = await prisma.client.create({
      data: {
        shopId,
        acuityClientKey: "+12125550188",
        firstName: "Tasha",
        phone: "+12125550188",
        magicToken: randomToken(),
      },
    });
    const appt = await book({ firstName: "Tasha", phone: null, clientId: client.id });
    expect((await checkIn("Tasha", "0188")).body.found).toBe(true);
    expect((await row(appt.id)).checkInStatus).toBe("arrived");
  });

  it("checks in every booking they have today, and names the first", async () => {
    const first = await book({ firstName: "Marcus", staffId: mateChair });
    const second = await book({ firstName: "Marcus", staffId: ownerChair, offsetMin: 60 });
    const res = await checkIn("Marcus", "0142");
    expect(res.body).toMatchObject({ found: true, with: "Mo", more: 1 });
    expect(res.body.startsAt).toBe(first.startsAt.toISOString());
    expect((await row(first.id)).checkInStatus).toBe("arrived");
    expect((await row(second.id)).checkInStatus).toBe("arrived");
  });

  it("keeps the time they first said they were coming", async () => {
    const earlier = new Date("2026-01-05T10:00:00.000Z");
    const appt = await book({ firstName: "Marcus" });
    await prisma.appointment.update({
      where: { id: appt.id },
      data: { checkInStatus: "en_route", checkedInAt: earlier },
    });
    expect((await checkIn("Marcus", "0142")).body.found).toBe(true);
    const after = await row(appt.id);
    expect(after.checkInStatus).toBe("arrived");
    expect(after.checkedInAt?.toISOString()).toBe(earlier.toISOString());
  });
});

describe("🔴 every miss is the same answer", () => {
  it("wrong name, wrong digits, and nobody at all are byte-identical", async () => {
    const appt = await book({ firstName: "Marcus" });
    const answers = [
      await checkIn("Marcos", "0142"),
      await checkIn("Marcus", "0143"),
      await checkIn("Nobody", "9999"),
    ];
    for (const res of answers) {
      expect(res.status).toBe(200);
      expect(res.body).toEqual(MISS);
    }
    expect((await row(appt.id)).checkInStatus).toBeNull();
  });

  it("a booking that is not today's, not running, or not confirmed is not found", async () => {
    const day = shopLocalDayWindow(new Date(), "UTC");
    const tomorrow = new Date(day.end.getTime() + 2 * 3_600_000);
    const hidden = [
      await book({
        firstName: "Tom",
        phone: "+12125550201",
        startsAt: tomorrow,
        endsAt: new Date(tomorrow.getTime() + 45 * 60_000),
      }),
      // Over: it ended a minute ago.
      await book({
        firstName: "Olga",
        phone: "+12125550202",
        startsAt: new Date(Date.now() - 46 * 60_000),
        endsAt: new Date(Date.now() - 60_000),
      }),
      await book({ firstName: "Cal", phone: "+12125550203", status: "CANCELED" }),
      await book({ firstName: "Pia", phone: "+12125550204", status: "PENDING" }),
      await book({ firstName: "Noa", phone: "+12125550205", status: "NO_SHOW" }),
    ];
    for (const [name, last4] of [
      ["Tom", "0201"],
      ["Olga", "0202"],
      ["Cal", "0203"],
      ["Pia", "0204"],
      ["Noa", "0205"],
    ] as const) {
      expect((await checkIn(name, last4)).body, name).toEqual(MISS);
    }
    for (const h of hidden) expect((await row(h.id)).checkInStatus).toBeNull();
  });

  it("🔴 two different people behind the same name and digits: neither is shown", async () => {
    const a = await book({ firstName: "Chris", phone: "+12125557777" });
    const b = await book({ firstName: "Chris", phone: "+13025557777", staffId: mateChair });
    expect((await checkIn("Chris", "7777")).body).toEqual(MISS);
    expect((await row(a.id)).checkInStatus).toBeNull();
    expect((await row(b.id)).checkInStatus).toBeNull();
    await settled();
    expect(pushes).toHaveLength(0);
  });

  it("malformed input is the generic 404, like every other kiosk refusal", async () => {
    await book({ firstName: "Marcus" });
    for (const body of [
      { token: kioskToken, firstName: "Marcus", last4: "142" },
      { token: kioskToken, firstName: "Marcus", last4: "01420" },
      { token: kioskToken, firstName: "Marcus", last4: "o142" },
      { token: kioskToken, firstName: "", last4: "0142" },
      { token: kioskToken, firstName: "Marcus", last4: "0142", phone: "+12125550142" },
      { token: kioskToken, last4: "0142" },
    ]) {
      const res = await post("/api/walk-in/kiosk/appointment/check-in", body);
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: "not_found" });
    }
  });
});

describe("whose tablet it is", () => {
  it("a bogus token and a shop with the kiosk off are the SAME 404", async () => {
    const appt = await book({ firstName: "Marcus" });
    const bogus = await checkIn("Marcus", "0142", randomToken(24));
    await prisma.shop.update({ where: { id: shopId }, data: { walkInEnabled: false } });
    const off = await checkIn("Marcus", "0142");
    await prisma.shop.update({ where: { id: shopId }, data: { walkInEnabled: true } });
    expect([bogus.status, bogus.body]).toEqual([404, { error: "not_found" }]);
    expect([off.status, off.body]).toEqual([404, { error: "not_found" }]);
    expect((await row(appt.id)).checkInStatus).toBeNull();
  });

  it("🔴 another shop's tablet cannot find this shop's booking", async () => {
    const other = await signup("kac-other");
    const otherShop = await request(app)
      .post("/api/shops")
      .set("Cookie", other.cookie)
      .send({ name: "Other Cuts", smsAttested: true });
    await request(app)
      .patch("/api/shops/me")
      .set("Cookie", other.cookie)
      .send({ bookingMode: "native", timezone: "UTC", walkInEnabled: true });
    const chair = (
      await request(app).post("/api/booking/staff").set("Cookie", other.cookie).send({ name: "Zed" })
    ).body.id;
    await request(app)
      .post("/api/booking/services")
      .set("Cookie", other.cookie)
      .send({ name: "Cut", durationMin: 30, price: 30, staffIds: [chair] });
    const mint = await request(app)
      .post("/api/shops/me/walk-in-kiosk-token")
      .set("Cookie", other.cookie);
    const otherToken = /#k=([A-Za-z0-9_-]+)/.exec(mint.body.url)![1]!;
    expect(otherShop.body.id).not.toBe(shopId);

    const appt = await book({ firstName: "Marcus" });
    expect((await checkIn("Marcus", "0142", otherToken)).body).toEqual(MISS);
    expect((await row(appt.id)).checkInStatus).toBeNull();
  });

  it("a team front desk finds a member's booking only while the member is at the desk", async () => {
    const member = await signup("kac-member");
    const memberShop = await request(app)
      .post("/api/shops")
      .set("Cookie", member.cookie)
      .send({ name: "Member Cuts", smsAttested: true });
    await request(app)
      .patch("/api/shops/me")
      .set("Cookie", member.cookie)
      .send({ bookingMode: "native", timezone: "UTC" });
    const chair = (
      await request(app).post("/api/booking/staff").set("Cookie", member.cookie).send({ name: "Jay" })
    ).body.id;
    const svc = (
      await request(app)
        .post("/api/booking/services")
        .set("Cookie", member.cookie)
        .send({ name: "Cut", durationMin: 30, price: 30, staffIds: [chair] })
    ).body.id;
    const link = await prisma.teamLink.create({
      data: {
        teamShopId: shopId,
        memberShopId: memberShop.body.id,
        status: "ACTIVE",
        approvedAt: new Date(),
        takeTeamWalkIns: false,
      },
    });
    const appt = await book({
      firstName: "Renee",
      phone: "+12125550333",
      shop: memberShop.body.id,
      staffId: chair,
      service: svc,
    });

    // On the team, but not at the desk: the desk does not look in their book.
    expect((await checkIn("Renee", "0333")).body).toEqual(MISS);
    expect((await row(appt.id)).checkInStatus).toBeNull();

    await prisma.teamLink.update({ where: { id: link.id }, data: { takeTeamWalkIns: true } });
    const res = await checkIn("Renee", "0333");
    expect(res.body).toMatchObject({ found: true, with: "Jay" });
    expect((await row(appt.id)).checkInStatus).toBe("arrived");
    // The heads-up is the MEMBER's; the desk's owner is told nothing.
    await settled();
    expect(pushes.map((p) => p.endpoint)).not.toContain(OWNER_DEVICE);

    await prisma.teamLink.delete({ where: { id: link.id } });
  });
});

describe("it does not depend on the walk-in line or on texting", () => {
  it("works while walk-ins are paused", async () => {
    const appt = await book({ firstName: "Marcus" });
    await prisma.shop.update({ where: { id: shopId }, data: { walkInAcceptingNow: false } });
    const res = await checkIn("Marcus", "0142");
    await prisma.shop.update({ where: { id: shopId }, data: { walkInAcceptingNow: true } });
    expect(res.body.found).toBe(true);
    expect((await row(appt.id)).checkInStatus).toBe("arrived");
  });

  it("🔴 works with texting off - and the tablet is told up front that walk-ins can't self check in", async () => {
    const appt = await book({ firstName: "Marcus" });
    process.env.SMS_ENABLED = "false";
    __resetEnvCacheForTests();
    try {
      const resolved = await post("/api/walk-in/kiosk/resolve", { token: kioskToken });
      expect(resolved.body.textCheckIn).toBe(false);
      expect(resolved.body.appointmentCheckIn).toBe(true);
      // Still a shop that takes walk-ins - at the desk, just not by text.
      expect(resolved.body.acceptingNow).toBe(true);

      const res = await checkIn("Marcus", "0142");
      expect(res.body.found).toBe(true);
      expect((await row(appt.id)).checkInStatus).toBe("arrived");
    } finally {
      process.env.SMS_ENABLED = "true";
      __resetEnvCacheForTests();
    }
    const on = await post("/api/walk-in/kiosk/resolve", { token: kioskToken });
    expect(on.body.textCheckIn).toBe(true);
  });
});

describe("who hears that they are in", () => {
  it("a chair with no login of its own: the owner", async () => {
    const appt = await book({ firstName: "Marcus", staffId: ownerChair });
    await checkIn("Marcus", "0142");
    await settled();
    expect(pushes.map((p) => p.endpoint)).toEqual([OWNER_DEVICE]);
    expect(pushes[0]!.payload.title).toBe("Marcus is here");
    expect(pushes[0]!.payload.body).toMatch(/Checked in at the front desk/);
    // Same tag as "On my way", so one replaces the other on the phone.
    expect(pushes[0]!.payload.tag).toBe(`checkin-${appt.id}`);
    expect(JSON.stringify(pushes[0]!.payload)).not.toMatch(/Private|0142/);
  });

  it("🔴 a barber's chair: the barber, and not the owner", async () => {
    await book({ firstName: "Marcus", staffId: mateChair });
    await checkIn("Marcus", "0142");
    await settled();
    expect(pushes.map((p) => p.endpoint)).toEqual([MATE_DEVICE]);
  });

  it("🔴 a second tap changes nothing and buzzes nobody", async () => {
    const appt = await book({ firstName: "Marcus", staffId: mateChair });
    const first = await checkIn("Marcus", "0142");
    await settled();
    const stamped = (await row(appt.id)).checkedInAt;
    const second = await checkIn("Marcus", "0142");
    await settled();
    expect(second.body).toEqual(first.body);
    expect(pushes).toHaveLength(1);
    expect((await row(appt.id)).checkedInAt?.toISOString()).toBe(stamped?.toISOString());
  });
});

describe("who the tablet offers a walk-in", () => {
  it("only the barbers who are in today - and everyone, when no hours are set at all", async () => {
    const names = async () =>
      (await post("/api/walk-in/kiosk/resolve", { token: kioskToken })).body.staff.map(
        (s: { name: string }) => s.name,
      );
    // Nobody has hours: the list is not narrowed to nothing.
    expect(await names()).toEqual(["Dre", "Mo"]);

    // Mo works today; Dre has hours, but only on another day of the week.
    const today = shopLocalDayWindow(new Date(), "UTC").weekday;
    await prisma.availabilityRule.createMany({
      data: [
        { shopId, staffId: mateChair, weekday: today, startMin: 0, endMin: 1439 },
        { shopId, staffId: ownerChair, weekday: (today + 3) % 7, startMin: 0, endMin: 1439 },
      ],
    });
    try {
      // The last minutes before midnight leave nobody open: nothing to assert.
      if (Date.now() + 15 * 60_000 < shopLocalDayWindow(new Date(), "UTC").end.getTime()) {
        expect(await names()).toEqual(["Mo"]);
      }
    } finally {
      await prisma.availabilityRule.deleteMany({ where: { shopId } });
    }
  });
});

describe("the per-shop limiter key", () => {
  const req = (body: unknown) => ({ body, ip: "203.0.113.9", header: () => undefined }) as never;

  it("one bucket per kiosk credential, whatever address asks - and never the credential itself", () => {
    const a = kioskShopKey(req({ token: kioskToken }));
    expect(a).toBe(kioskShopKey({ body: { token: kioskToken }, ip: "198.51.100.4", header: () => undefined } as never));
    expect(a).not.toBe(kioskShopKey(req({ token: randomToken(24) })));
    expect(a.startsWith("k:")).toBe(true);
    expect(a).not.toContain(kioskToken);
  });

  it("no usable credential falls back to the caller's address", () => {
    expect(kioskShopKey(req({}))).toBe("ip:203.0.113.9");
    expect(kioskShopKey(req({ token: "short" }))).toBe("ip:203.0.113.9");
    expect(kioskShopKey(req(undefined))).toBe("ip:203.0.113.9");
  });
});
