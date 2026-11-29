import { prisma } from "@chairback/db";
import { shopLocalDayWindow } from "./serviceDailyLimit.js";

/**
 * "I have an appointment" at the shop's tablet.
 *
 * A client who booked ahead types their FIRST NAME and the LAST FOUR DIGITS of
 * their phone number. If exactly one person booked at this shop today matches
 * both, their booking is marked arrived and the tablet is told one thing: who
 * they are with, and at what time. No code is texted, so this works while
 * texting is off - which is the reason it exists.
 *
 * 🔴 WHAT THE TABLET IS ALLOWED TO LEARN. Only the caller's own booking, and
 * only after both halves match. There is no list, no search-as-you-type and no
 * "did you mean": a miss is one uniform `null`, whether the name was wrong,
 * the digits were wrong, the booking is tomorrow, it was cancelled, or two
 * different people happen to share the name and the digits (nobody is shown a
 * booking that might be someone else's - they are sent to the front desk).
 *
 * 🔴 WHAT THIS IS NOT. First name + four digits is not proof of identity the
 * way a texted code is, so it buys exactly one small thing: "this booking's
 * client is here". It never reveals a phone number, a last name, a service or
 * a price, it never creates, moves or cancels anything, and a walk-in with no
 * booking still has to prove their phone by text. Guessing is bounded by the
 * per-shop limiters on the route (middleware/rateLimit.ts).
 *
 * WHICH BOOKINGS COUNT: BOOKED (not a request still waiting for approval, not
 * cancelled, not a no-show), starting today in the shop's own timezone, and
 * not already over. Someone a few minutes late can still check in; someone
 * whose slot has ended cannot.
 */

/** A first name reduced to what two spellings of it share: its first word,
 * lower-cased, with accents and punctuation dropped ("José " = "jose"). */
export function firstNameKey(v: string): string {
  return (
    v
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim()
      .split(" ")[0] ?? ""
  );
}

function endsWithDigits(phone: string | null | undefined, last4: string): boolean {
  if (!phone) return false;
  return phone.replace(/\D/g, "").endsWith(last4);
}

export interface KioskAppointmentShop {
  id: string;
  timezone: string;
  ownerId: string;
}

export interface KioskAppointmentArrival {
  shopId: string;
  ownerId: string;
  /** The first of the caller's bookings today - the one the tablet names. */
  appointmentId: string;
  firstName: string;
  staffName: string;
  /** `Staff.userId` of that chair, for the heads-up. Null = no login. */
  staffUserId: string | null;
  startsAt: Date;
  timezone: string;
  /** How many further bookings of theirs today were checked in with it. */
  more: number;
  /**
   * The bookings this call actually moved to arrived, soonest first - one
   * heads-up each. Empty on a second tap: nothing changed, nobody is buzzed.
   */
  fresh: { appointmentId: string; staffUserId: string | null; startsAt: Date }[];
}

export async function checkInAppointmentAtKiosk(opts: {
  shops: KioskAppointmentShop[];
  firstName: string;
  last4: string;
  now: Date;
}): Promise<KioskAppointmentArrival | null> {
  const want = firstNameKey(opts.firstName);
  if (want === "" || !/^\d{4}$/.test(opts.last4)) return null;

  const matches: {
    shop: KioskAppointmentShop;
    who: string;
    id: string;
    firstName: string;
    startsAt: Date;
    arrived: boolean;
    checkedInAt: Date | null;
    staff: { name: string; userId: string | null };
  }[] = [];

  for (const shop of opts.shops) {
    const day = shopLocalDayWindow(opts.now, shop.timezone);
    const rows = await prisma.appointment.findMany({
      where: {
        shopId: shop.id,
        status: "BOOKED",
        startsAt: { gte: day.start, lt: day.end },
        endsAt: { gt: opts.now },
      },
      orderBy: [{ startsAt: "asc" }, { id: "asc" }],
      select: {
        id: true,
        firstName: true,
        phone: true,
        clientId: true,
        startsAt: true,
        checkInStatus: true,
        checkedInAt: true,
        client: { select: { phone: true } },
        staff: { select: { name: true, userId: true } },
      },
    });
    for (const r of rows) {
      const phone = r.phone ?? r.client?.phone ?? null;
      if (!endsWithDigits(phone, opts.last4)) continue;
      if (firstNameKey(r.firstName) !== want) continue;
      matches.push({
        shop,
        // One person = one client record, else one full phone number.
        who: `${shop.id}:${r.clientId ?? phone}`,
        id: r.id,
        firstName: r.firstName,
        startsAt: r.startsAt,
        arrived: r.checkInStatus === "arrived",
        checkedInAt: r.checkedInAt,
        staff: r.staff,
      });
    }
  }

  if (matches.length === 0) return null;
  // Two different people behind the same name and digits: show neither.
  if (new Set(matches.map((m) => m.who)).size !== 1) return null;

  matches.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime() || (a.id < b.id ? -1 : 1));
  const first = matches[0]!;

  const fresh: KioskAppointmentArrival["fresh"] = [];
  for (const m of matches) {
    // 🔴 Spelled as an OR on purpose: `checkInStatus: { not: "arrived" }` alone
    // drops every row where it is NULL - which is every booking nobody has
    // checked in yet, i.e. all of them.
    const flipped = await prisma.appointment.updateMany({
      where: {
        id: m.id,
        shopId: m.shop.id,
        status: "BOOKED",
        OR: [{ checkInStatus: null }, { checkInStatus: { not: "arrived" } }],
      },
      data: { checkInStatus: "arrived" },
    });
    if (flipped.count > 0) {
      fresh.push({ appointmentId: m.id, staffUserId: m.staff.userId, startsAt: m.startsAt });
    }
    // checkedInAt is the CLIENT's own first tap ("On my way" or this tablet);
    // an earlier one is kept.
    await prisma.appointment.updateMany({
      where: { id: m.id, shopId: m.shop.id, checkedInAt: null },
      data: { checkedInAt: opts.now },
    });
  }

  return {
    shopId: first.shop.id,
    ownerId: first.shop.ownerId,
    appointmentId: first.id,
    firstName: first.firstName,
    staffName: first.staff.name,
    staffUserId: first.staff.userId,
    startsAt: first.startsAt,
    timezone: first.shop.timezone,
    more: matches.length - 1,
    fresh,
  };
}
