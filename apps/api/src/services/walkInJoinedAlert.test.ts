import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@chairback/db";
import { randomToken, __resetEnvCacheForTests } from "@chairback/config";
import { __setMessageProviderForTests } from "../messaging/twilio.js";
import { __setPushSenderForTests, type PushPayload } from "../messaging/push.js";
import { createEntryByStaff, type QueueActor } from "../engines/walkInQueue.js";
import { chairsOpenToday } from "../engines/walkInEstimate.js";
import { notifyBarberWalkInJoined } from "./walkInNotify.js";
import { sendToOpenChairs } from "./chairAlerts.js";

/**
 * WHO HEARS THAT A WALK-IN JUST CHECKED IN.
 *
 * 🔴 THE GAP THIS CLOSES. A walk-in who asked for a barber alerted that
 * barber. One who asked for "next available" - most of them - alerted the
 * OWNER ALONE, so in a shop of several barbers the people who could actually
 * take the walk-in never heard a thing.
 *
 * The shop: an owner, and three chairs on a Wednesday afternoon.
 *   Ava  - no login of her own
 *   Ben  - a barber's login, working today
 *   Cy   - a barber's login, NOT working today
 * Fixed `now` throughout (the clock-tick rule).
 */

const NOW = new Date("2026-09-02T14:00:00.000Z"); // a Wednesday
const OWNER_DEVICE = "https://push.test/wj-owner";
const BEN_DEVICE = "https://push.test/wj-ben";
const CY_DEVICE = "https://push.test/wj-cy";

let ownerId = "";
let benId = "";
let cyId = "";
let shopId = "";
let ava = "";
let ben = "";
let cy = "";
let svc = "";
let phoneSeq = 0;
let pushes: { endpoint: string; payload: PushPayload }[] = [];
let texts: { to: string }[] = [];

const ORIGINAL_DRY_RUN = process.env.DRY_RUN;
const MANAGER: Extract<QueueActor, { kind: "manager" }> = {
  kind: "manager",
  userId: null,
  staffId: null,
};

const devicesHit = () => pushes.map((p) => p.endpoint).sort();

async function user(label: string): Promise<string> {
  return (
    await prisma.user.create({
      data: { email: `${label}-${randomToken(6)}@test.local`, name: label },
      select: { id: true },
    })
  ).id;
}

async function walkIn(preferredStaffId: string | null) {
  phoneSeq += 1;
  return createEntryByStaff({
    shopId,
    timezone: "UTC",
    actor: MANAGER,
    input: {
      firstName: "Lena",
      lastName: "Ortiz",
      phone: `+1212555${String(7000 + phoneSeq).padStart(4, "0")}`,
      serviceIds: [svc],
      ...(preferredStaffId ? { preferredStaffId } : {}),
    },
    now: NOW,
  });
}

beforeAll(async () => {
  process.env.DRY_RUN = "false";
  __resetEnvCacheForTests();
  __setPushSenderForTests({
    send: async (sub, payload) => {
      pushes.push({
        endpoint: (sub as { endpoint: string }).endpoint,
        payload: JSON.parse(payload) as PushPayload,
      });
    },
  });
  __setMessageProviderForTests({
    channel: "SMS",
    send: async (input) => {
      texts.push({ to: input.to });
      return { sid: `SM-wj-${texts.length}`, status: "queued" };
    },
  });

  ownerId = await user("wj-owner");
  benId = await user("wj-ben");
  cyId = await user("wj-cy");
  MANAGER.userId = ownerId;
  shopId = (
    await prisma.shop.create({
      data: {
        ownerId,
        name: "Joined Cuts",
        slug: `wj-${randomToken(5)}`.toLowerCase(),
        webhookSecret: randomToken(),
        timezone: "UTC",
        bookingMode: "native",
        walkInEnabled: true,
      },
      select: { id: true },
    })
  ).id;
  ava = (await prisma.staff.create({ data: { shopId, name: "Ava" } })).id;
  ben = (await prisma.staff.create({ data: { shopId, name: "Ben", userId: benId } })).id;
  cy = (await prisma.staff.create({ data: { shopId, name: "Cy", userId: cyId } })).id;
  await prisma.shopMember.createMany({
    data: [
      { shopId, userId: benId, role: "BARBER", staffId: ben },
      { shopId, userId: cyId, role: "BARBER", staffId: cy },
    ],
  });
  svc = (
    await prisma.service.create({ data: { shopId, name: "Fade", durationMin: 30, price: 40 } })
  ).id;
  // Ava and Ben work Wednesdays 09:00-17:00; Cy works Thursdays only.
  await prisma.availabilityRule.createMany({
    data: [
      { shopId, staffId: ava, weekday: 3, startMin: 9 * 60, endMin: 17 * 60 },
      { shopId, staffId: ben, weekday: 3, startMin: 9 * 60, endMin: 17 * 60 },
      { shopId, staffId: cy, weekday: 4, startMin: 9 * 60, endMin: 17 * 60 },
    ],
  });
  for (const [userId, endpoint] of [
    [ownerId, OWNER_DEVICE],
    [benId, BEN_DEVICE],
    [cyId, CY_DEVICE],
  ] as const) {
    await prisma.pushSubscription.create({
      data: { shopId, userId, kind: "web", endpoint, p256dh: "fake-p256dh", auth: "fake-auth" },
    });
  }
});

beforeEach(async () => {
  pushes = [];
  texts = [];
  await prisma.walkInEvent.deleteMany({ where: { shopId } });
  await prisma.walkInEntry.deleteMany({ where: { shopId } });
  await prisma.appointment.deleteMany({ where: { shopId } });
  await prisma.barberNotifyPref.deleteMany({ where: { shopId } });
});

afterAll(async () => {
  __setPushSenderForTests(undefined);
  __setMessageProviderForTests(undefined);
  if (ORIGINAL_DRY_RUN === undefined) delete process.env.DRY_RUN;
  else process.env.DRY_RUN = ORIGINAL_DRY_RUN;
  __resetEnvCacheForTests();
  await prisma.walkInEvent.deleteMany({ where: { shopId } });
  await prisma.shop.deleteMany({ where: { id: shopId } });
  await prisma.user.deleteMany({ where: { id: { in: [ownerId, benId, cyId] } } });
  await prisma.$disconnect();
});

describe("which chairs are open today", () => {
  it("the ones working today with time left - not a barber who is off", async () => {
    const open = await chairsOpenToday({ shopId, timezone: "UTC", staffIds: [ava, ben, cy], now: NOW });
    expect([...open].sort()).toEqual([ava, ben].sort());
  });

  it("a barber booked solid until close is not open", async () => {
    await prisma.appointment.create({
      data: {
        shopId,
        staffId: ben,
        serviceId: svc,
        firstName: "Booked",
        status: "BOOKED",
        startsAt: NOW,
        endsAt: new Date("2026-09-02T17:00:00.000Z"),
        manageToken: randomToken(),
      },
    });
    const open = await chairsOpenToday({ shopId, timezone: "UTC", staffIds: [ava, ben, cy], now: NOW });
    expect([...open]).toEqual([ava]);
  });

  it("after close, nobody is", async () => {
    const late = new Date("2026-09-02T17:30:00.000Z");
    const open = await chairsOpenToday({ shopId, timezone: "UTC", staffIds: [ava, ben, cy], now: late });
    expect(open.size).toBe(0);
  });
});

describe("a walk-in who asked for whoever is next", () => {
  it("🔴 reaches the owner AND the barber working today - not the one who is off", async () => {
    const e = await walkIn(null);
    await notifyBarberWalkInJoined(shopId, e.id, NOW);
    expect(devicesHit()).toEqual([BEN_DEVICE, OWNER_DEVICE].sort());
    expect(pushes[0]!.payload.title).toBe("Walk-in: Lena O.");
    expect(pushes[0]!.payload.body).toBe("Lena O. just checked in - Fade.");
  });

  it("the owner still hears with the 'other chairs' switch off: it is on nobody's chair", async () => {
    await prisma.barberNotifyPref.create({
      data: { shopId, userId: ownerId, otherChairsEnabled: false },
    });
    const e = await walkIn(null);
    await notifyBarberWalkInJoined(shopId, e.id, NOW);
    expect(devicesHit()).toEqual([BEN_DEVICE, OWNER_DEVICE].sort());
  });

  it("a barber who silenced booking alerts is left alone; the others still hear", async () => {
    await prisma.barberNotifyPref.create({
      data: { shopId, userId: benId, newBookingEnabled: false },
    });
    const e = await walkIn(null);
    await notifyBarberWalkInJoined(shopId, e.id, NOW);
    expect(devicesHit()).toEqual([OWNER_DEVICE]);
  });

  it("when no barber with a login is in today, it is the owner alone - as it was", async () => {
    const thursdayEvening = new Date("2026-09-03T18:00:00.000Z");
    const e = await walkIn(null);
    await notifyBarberWalkInJoined(shopId, e.id, thursdayEvening);
    expect(devicesHit()).toEqual([OWNER_DEVICE]);
  });
});

describe("a walk-in who asked for one barber", () => {
  it("is still that chair's news: its barber and the owner, nobody else", async () => {
    const e = await walkIn(ben);
    await notifyBarberWalkInJoined(shopId, e.id, NOW);
    expect(devicesHit()).toEqual([BEN_DEVICE, OWNER_DEVICE].sort());
    expect(pushes[0]!.payload.body).toBe("Lena O. just checked in asking for Ben - Fade.");
  });

  it("asking for a barber who is off today still tells that barber - it is their client", async () => {
    const e = await walkIn(cy);
    await notifyBarberWalkInJoined(shopId, e.id, NOW);
    expect(devicesHit()).toEqual([CY_DEVICE, OWNER_DEVICE].sort());
  });
});

describe("sendToOpenChairs", () => {
  const message = { title: "Walk-in: Lena O.", body: "Lena O. just checked in - Fade." };

  it("🔴 one copy each: the owner once, a barber once, however the list repeats them", async () => {
    await sendToOpenChairs({
      shopId,
      ownerId,
      chairUserIds: [benId, benId, ownerId, null, undefined, cyId],
      kind: "newBooking",
      message,
    });
    expect(devicesHit()).toEqual([BEN_DEVICE, CY_DEVICE, OWNER_DEVICE].sort());
  });

  it("two of them on one phone: that phone is texted once", async () => {
    for (const userId of [benId, cyId]) {
      await prisma.barberNotifyPref.create({
        data: { shopId, userId, smsEnabled: true, notifyPhone: "+13025550222" },
      });
    }
    await sendToOpenChairs({
      shopId,
      ownerId,
      chairUserIds: [benId, cyId],
      kind: "newBooking",
      message,
    });
    expect(texts.map((t) => t.to)).toEqual(["+13025550222"]);
  });
});
