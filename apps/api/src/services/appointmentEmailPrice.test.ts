import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { randomToken } from "@chairback/config";
import { prisma } from "@chairback/db";
import { __setSendEmailForTests, type SendEmailInput } from "../messaging/email.js";
import {
  notifyAppointmentConfirmation,
  notifyAppointmentReminder,
  notifySyncedVisitReminder,
} from "./appointmentNotify.js";

/**
 * THE PRICE THAT REACHES THE CLIENT'S INBOX comes off the booking's own rows:
 * what they booked at (never today's menu), and what they already paid.
 */
const NOW = new Date("2026-06-01T16:00:00Z");

let emails: SendEmailInput[] = [];
let userId: string;

async function makeShop(data: Record<string, unknown> = {}) {
  const shop = await prisma.shop.create({
    data: {
      ownerId: userId,
      name: "Sample Studio",
      bookingMode: "native",
      webhookSecret: randomToken(),
      compAccess: true,
      ...data,
    },
    select: { id: true },
  });
  const [staff, service, client] = await Promise.all([
    prisma.staff.create({ data: { shopId: shop.id, name: "Sam" } }),
    // The menu says $60 throughout: no email may quote it.
    prisma.service.create({ data: { shopId: shop.id, name: "Standard visit", durationMin: 30, price: 60 } }),
    prisma.client.create({
      data: { shopId: shop.id, acuityClientKey: `t:${randomToken(8)}`, magicToken: randomToken(), firstName: "Casey" },
    }),
  ]);
  return { shopId: shop.id, staffId: staff.id, serviceId: service.id, clientId: client.id };
}
type Shop = Awaited<ReturnType<typeof makeShop>>;

let hour = 0;
async function book(s: Shop, data: Record<string, unknown> = {}) {
  const startsAt = new Date(NOW.getTime() + (24 + hour++) * 3_600_000);
  return prisma.appointment.create({
    data: {
      ...s,
      firstName: "Casey",
      email: "casey@example.test",
      status: "BOOKED",
      startsAt,
      endsAt: new Date(startsAt.getTime() + 30 * 60_000),
      manageToken: randomToken(),
      priceAtBooking: 100,
      ...data,
    },
    select: { id: true },
  });
}

async function confirmation(s: Shop, appointmentId: string, moved = false) {
  emails = [];
  await notifyAppointmentConfirmation({ shopId: s.shopId, appointmentId, now: NOW, moved });
  expect(emails).toHaveLength(1);
  return emails[0]!;
}

beforeAll(async () => {
  __setSendEmailForTests(async (input) => {
    emails.push(input);
    return { id: `em${emails.length}`, status: "sent" };
  });
  userId = (
    await prisma.user.create({
      data: { email: `email-price-${randomToken(6)}@test.local`, passwordHash: "x", name: "A" },
    })
  ).id;
});

afterEach(async () => {
  if (userId) await prisma.shop.deleteMany({ where: { ownerId: userId } });
});

afterAll(async () => {
  __setSendEmailForTests(undefined);
  if (userId) await prisma.user.deleteMany({ where: { id: userId } });
});

describe("the price on a booking's emails", () => {
  it("🔴 a $100 special on a $60 service says $100, on both emails", async () => {
    const s = await makeShop();
    const a = await book(s);
    const c = await confirmation(s, a.id);
    expect(c.text).toContain("Price: $100");
    expect(c.html).not.toContain("$60");
    emails = [];
    await notifyAppointmentReminder({ shopId: s.shopId, appointmentId: a.id, now: NOW });
    expect(emails[0]!.text).toContain("Price: $100");
  });

  it("🔴 a deposit already taken: what is paid and what is left", async () => {
    const s = await makeShop();
    const a = await book(s);
    await prisma.payment.createMany({
      data: [
        {
          shopId: s.shopId,
          appointmentId: a.id,
          purpose: "booking",
          status: "succeeded",
          amount: 2000,
          currency: "usd",
          stripePaymentIntentId: `pi_${randomToken(8)}`,
          stripeConnectAccountId: "acct_test",
          mode: "ahead",
        },
        // A tip is not money toward the visit: it must not shrink what is owed.
        {
          shopId: s.shopId,
          appointmentId: a.id,
          purpose: "tip",
          status: "succeeded",
          amount: 500,
          currency: "usd",
          stripePaymentIntentId: `pi_${randomToken(8)}`,
          stripeConnectAccountId: "acct_test",
          mode: "ahead",
        },
      ],
    });
    expect((await confirmation(s, a.id)).text).toContain("Price: $100 ($20 paid online, $80 left to pay)");
  });

  it("names the extras", async () => {
    const s = await makeShop();
    const a = await book(s, { addOns: [{ id: "a1", name: "Beard trim", durationMin: 10, price: 15 }] });
    expect((await confirmation(s, a.id)).text).toContain("Price: $100 (Includes Beard trim)");
  });

  it("an unpriced booking says nothing about money - not the menu price", async () => {
    const s = await makeShop();
    const c = await confirmation(s, (await book(s, { priceAtBooking: null })).id);
    expect(c.text).not.toMatch(/\$|Price/);
  });

  describe("🔴 a service with no price of its own, booked with a $15 extra", () => {
    const EXTRA = [{ id: "a1", name: "Beard trim", durationMin: 10, price: 15 }];
    async function unpriced() {
      const s = await makeShop();
      await prisma.service.update({ where: { id: s.serviceId }, data: { price: null } });
      return s;
    }

    it("the stored $15 is the extra alone: no price that reads as the whole bill", async () => {
      const s = await unpriced();
      const a = await book(s, { priceAtBooking: 15, addOns: EXTRA });
      // Paid online in full would have read "Price: $15 (...; Paid online)".
      await prisma.payment.create({
        data: {
          shopId: s.shopId,
          appointmentId: a.id,
          purpose: "booking",
          status: "succeeded",
          amount: 1500,
          currency: "usd",
          stripePaymentIntentId: `pi_${randomToken(8)}`,
          stripeConnectAccountId: "acct_test",
          mode: "ahead",
        },
      });
      expect((await confirmation(s, a.id)).text).not.toMatch(/\$|Price|[Pp]aid/);
    });

    it("🔴 pricing the service AFTER they booked doesn't turn the extra into the bill", async () => {
      const s = await unpriced();
      const a = await book(s, { priceAtBooking: 15, addOns: EXTRA });
      await prisma.service.update({ where: { id: s.serviceId }, data: { price: 60 } });
      emails = [];
      await notifyAppointmentReminder({ shopId: s.shopId, appointmentId: a.id, now: NOW });
      expect(emails[0]!.text).not.toMatch(/\$|Price/);
    });

    it("a service that is really free: the extra IS the bill", async () => {
      const s = await unpriced();
      await prisma.service.update({ where: { id: s.serviceId }, data: { price: 0 } });
      const a = await book(s, { priceAtBooking: 15, addOns: EXTRA });
      expect((await confirmation(s, a.id)).text).toContain("Price: $15 (Includes Beard trim)");
    });

    it("a special put a price on the service itself: that one is said", async () => {
      const s = await unpriced();
      const a = await book(s, { priceAtBooking: 95, addOns: EXTRA });
      expect((await confirmation(s, a.id)).text).toContain("Price: $95 (Includes Beard trim)");
    });

    async function discounted(s: Shop, listPriceCents: number, discountCents: number, now: Record<string, unknown> = {}) {
      const a = await book(s, { priceAtBooking: (listPriceCents - discountCents) / 100, addOns: EXTRA, ...now });
      const offer = await prisma.offer.create({
        // A code can take nothing off (it discounts the service, not the extras).
        data: { shopId: s.shopId, code: "WELCOME", kind: "AMOUNT_OFF", amountOffCents: discountCents || 500 },
        select: { id: true },
      });
      await prisma.offerRedemption.create({
        data: { shopId: s.shopId, offerId: offer.id, appointmentId: a.id, listPriceCents, discountCents, via: "online" },
      });
      return (await confirmation(s, a.id)).text;
    }

    it("a code that took the extra to $0 does not make the visit free", async () => {
      expect(await discounted(await unpriced(), 1500, 1500)).not.toMatch(/\$|Price/);
    });

    it("🔴 the shop changed the booking after the code: the old record no longer counts", async () => {
      // The $15 extra was taken off again: nothing priced is left.
      expect(await discounted(await unpriced(), 1500, 0, { priceAtBooking: 0, addOns: [] })).not.toMatch(/\$|Price/);
    });

    it("...and a price typed in since is the price", async () => {
      expect(await discounted(await unpriced(), 0, 0, { priceAtBooking: 80, addOns: [] })).toContain("Price: $80");
    });

    it("a code on a special that brings it under the extra's price: still the real price", async () => {
      expect(await discounted(await unpriced(), 9500, 8500)).toContain("Price: $10 (Includes Beard trim)");
    });

    it("in a party, that member leaves the party without a total", async () => {
      const s = await unpriced();
      const group = await prisma.appointmentGroup.create({
        data: { shopId: s.shopId, staffId: s.staffId, firstName: "Casey", manageToken: randomToken() },
        select: { id: true },
      });
      const first = await book(s, { groupId: group.id, groupPosition: 0, priceAtBooking: 95, addOns: EXTRA });
      await book(s, { groupId: group.id, groupPosition: 1, priceAtBooking: 15, addOns: EXTRA });
      expect((await confirmation(s, first.id)).text).not.toMatch(/\$|Price/);
    });
  });

  it("🔴 the balance taken in cash before the visit: paid, and not said to be online", async () => {
    const s = await makeShop();
    const a = await book(s, { paidAmount: 100, paidMethod: "cash", paidAt: NOW });
    emails = [];
    await notifyAppointmentReminder({ shopId: s.shopId, appointmentId: a.id, now: NOW });
    expect(emails[0]!.text).toContain("Price: $100 (Paid)");
  });

  it("🔴 the shop turned it off: no price on either email", async () => {
    const s = await makeShop({ emailShowPrice: false });
    const a = await book(s);
    expect((await confirmation(s, a.id)).html).not.toContain("$100");
    emails = [];
    await notifyAppointmentReminder({ shopId: s.shopId, appointmentId: a.id, now: NOW });
    expect(emails[0]!.html).not.toContain("$100");
  });

  it("🔴 the first of a back-to-back run: no price that reads as the bill for all of them", async () => {
    const s = await makeShop();
    const a = await book(s);
    emails = [];
    await notifyAppointmentReminder({ shopId: s.shopId, appointmentId: a.id, now: NOW, moreRightAfter: 2 });
    expect(emails[0]!.text).not.toContain("$100");
  });
});

describe("a party's one email", () => {
  async function party(s: Shop, prices: (number | null)[]) {
    const group = await prisma.appointmentGroup.create({
      data: { shopId: s.shopId, staffId: s.staffId, firstName: "Casey", manageToken: randomToken() },
      select: { id: true },
    });
    const ids: string[] = [];
    for (const [i, price] of prices.entries()) {
      ids.push((await book(s, { groupId: group.id, groupPosition: i, priceAtBooking: price })).id);
    }
    return ids[0]!;
  }

  it("🔴 the price is everybody's, not the first person's", async () => {
    const s = await makeShop();
    expect((await confirmation(s, await party(s, [100, 60, 45.5]))).text).toContain("Price for all 3: $205.50");
  });

  it("🔴 one member priced in the shop: no total at all", async () => {
    const s = await makeShop();
    expect((await confirmation(s, await party(s, [100, null]))).text).not.toContain("$100");
  });
});

describe("the shop's own words", () => {
  const WORDS = {
    confirmEmailSubject: "You're in, {firstName}",
    confirmEmailMessage: "Thanks for booking {service}.",
    reminderEmailSubject: "Tomorrow at {time}",
    reminderEmailMessage: "Can't wait to see you.",
  };

  it("🔴 each email carries its own", async () => {
    const s = await makeShop(WORDS);
    const a = await book(s);
    const c = await confirmation(s, a.id);
    expect(c.subject).toBe("You're in, Casey");
    expect(c.html).toContain("Thanks for booking Standard visit.");
    emails = [];
    await notifyAppointmentReminder({ shopId: s.shopId, appointmentId: a.id, now: NOW });
    expect(emails[0]!.subject).toMatch(/^Tomorrow at \d{1,2}:\d{2} [AP]M$/);
    expect(emails[0]!.html).toContain("Can&#39;t wait to see you.");
  });

  describe("a booking that lives in the shop's own Acuity or Square calendar", () => {
    async function synced(data: Record<string, unknown>, visit: Record<string, unknown> = {}) {
      const s = await makeShop({ bookingMode: "acuity", ...data });
      await prisma.client.update({ where: { id: s.clientId }, data: { email: "casey@example.test" } });
      const v = await prisma.visit.create({
        data: {
          shopId: s.shopId,
          clientId: s.clientId,
          acuityAppointmentId: `t:${randomToken(8)}`,
          status: "SCHEDULED",
          scheduledAt: new Date(NOW.getTime() + 24 * 3_600_000),
          serviceName: "Standard visit",
          price: 60,
          ...visit,
        },
        select: { id: true },
      });
      emails = [];
      await notifySyncedVisitReminder({ shopId: s.shopId, visitId: v.id, now: NOW });
      expect(emails).toHaveLength(1);
      return emails[0]!;
    }

    it("🔴 its reminder carries the shop's words too, and no price", async () => {
      const e = await synced({
        reminderEmailSubject: "See you {day}, {firstName}",
        reminderEmailMessage: "Your {service} with {staff} is coming up.",
      });
      expect(e.subject).toMatch(/^See you \w{3}, \w{3} \d+, Casey$/);
      // Nobody is named on a synced booking, so {staff} is the business.
      expect(e.html).toContain("Your Standard visit with Sample Studio is coming up.");
      expect(e.text).toContain("Your Standard visit with Sample Studio is coming up.\n\nStandard visit\n");
      expect(e.html).not.toContain("$60");
    });

    it("our words when the shop has none", async () => {
      const e = await synced({});
      expect(e.subject).toBe("Reminder: Standard visit at Sample Studio");
      expect(e.html).toContain("Hi Casey, this is a reminder about your upcoming appointment:");
      expect(e.text).toMatch(/^Reminder, Casey: your Standard visit at Sample Studio is /);
    });
  });

  it("🔴 a move says it moved", async () => {
    const s = await makeShop(WORDS);
    const c = await confirmation(s, (await book(s)).id, true);
    expect(c.subject).toMatch(/^Your appointment moved: /);
    expect(c.html).not.toContain("Thanks for booking");
  });
});
