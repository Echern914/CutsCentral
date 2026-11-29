import { createHash } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { prisma } from "@chairback/db";
import { apiEnv } from "@chairback/config";
import { logger } from "../logger.js";
import {
  kioskFindHourLimiter,
  kioskFindLimiter,
  kioskReadLimiter,
  kioskSmsLimiter,
  kioskWriteLimiter,
} from "../middleware/rateLimit.js";
import { hasActiveAccess } from "../billing/stripe.js";
import { getMessageProvider, smsEnabled } from "../messaging/twilio.js";
import {
  buildWalkInLinkBody,
  buildWalkInVerificationBody,
} from "../messaging/templates.js";
import { toE164 } from "../acuity/clientKey.js";
import {
  consumeCheckInProof,
  issueChallenge,
  verifyChallenge,
} from "../engines/walkInVerify.js";
import {
  estimateForNewEntry,
  kioskCheckIn,
  WalkInServiceInputError,
  WALK_IN_SMS_CONSENT_TEXT,
  WALK_IN_SMS_CONSENT_VERSION,
} from "../engines/walkInCheckIn.js";
import {
  exchangeTrackToken,
  trackLeave,
  trackStatus,
} from "../engines/walkInTrack.js";
import {
  WalkInQueueFullError,
  WalkInServiceSelectionError,
  WalkInStaffError,
} from "../engines/walkInQueue.js";
import { resolveWaitlistClient } from "../engines/waitlistClientLink.js";
import { chairsOpenToday } from "../engines/walkInEstimate.js";
import { checkInAppointmentAtKiosk } from "../engines/kioskAppointmentCheckIn.js";
import { notifyBarberWalkInJoined } from "../services/walkInNotify.js";
import { sendPushToUser } from "../messaging/push.js";
import { PUBLIC_SERVICE } from "../engines/serviceVisibility.js";
import {
  deskBusinesses,
  deskMenu,
  deskTarget,
  deskWaits,
  isFrontDesk,
  takingLinks,
} from "../services/teamWalkIns.js";

/**
 * Walk-In Mode: the PUBLIC surface - the kiosk tablet and the customer's
 * "My Place in Line" page. UNauthenticated by design; trust comes from three
 * bearer credentials, every one of them hash-only at rest:
 *
 *   kiosk token  -> the shop (rides in the tablet URL's FRAGMENT + POST bodies)
 *   OTP + proof  -> the phone (six digits in one SMS; proof spends once)
 *   track token  -> one entry (SMS link fragment, exchanged for a session)
 *
 * 🔴 NO CREDENTIAL EVER RIDES IN A URL PATH OR QUERY on this surface - every
 * endpoint is a POST with the secret in the body, so nothing here depends on
 * log redaction to stay un-published.
 *
 * 🔴 ANTI-ENUMERATION IS THE ROUTE CONTRACT. Before a phone is verified, no
 * response may reveal whether that phone belongs to a client, has visited,
 * or already stands in the line: challenge always answers the same {ok:true},
 * verify failures are one uniform {verified:false}, and a duplicate check-in
 * returns the byte-identical success a fresh one gets (the existing entry's
 * link is rotated and re-texted instead). Invalid kiosk credentials and
 * disabled shops collapse into the same 404.
 *
 * THE ONE DELIBERATE EXCEPTION is /kiosk/appointment/check-in, for a client
 * who BOOKED AHEAD: a first name plus the last four digits of their phone
 * finds their own booking for today and marks it arrived, with no texted
 * code. It answers with their barber's name and the time, or with one uniform
 * miss - see engines/kioskAppointmentCheckIn.ts for what it may and may not
 * say, and the per-shop limiters that bound guessing.
 */
export const walkInPublicRouter: Router = Router();

function sha256Hex(v: string): string {
  return createHash("sha256").update(v, "utf8").digest("hex");
}

function requireWalkInMode(
  _req: Request,
  res: Response,
  next: () => void,
): void {
  if (!apiEnv().WALK_IN_MODE_ENABLED) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  next();
}

walkInPublicRouter.use(requireWalkInMode);

/**
 * Resolve the kiosk credential to its shop, or the ONE generic nothing.
 * Unknown token, revoked token, walk-in-disabled shop, and lapsed billing
 * all answer identically - a kiosk URL must not be an oracle for any of it.
 */
async function shopForKioskToken(token: string) {
  if (typeof token !== "string" || token.length < 20 || token.length > 512) {
    return null;
  }
  const shop = await prisma.shop.findUnique({
    where: { walkInKioskTokenHash: sha256Hex(token) },
  });
  if (!shop || !shop.walkInEnabled) return null;
  return shop;
}

const notFound = (res: Response): void => {
  res.status(404).json({ error: "not_found" });
};

// ---------------------------------------------------------------------------
// Kiosk
// ---------------------------------------------------------------------------

const tokenSchema = z.object({ token: z.string().min(1).max(512) }).strict();

/**
 * Everything the welcome/selection screens need. Exposes exactly what the
 * public booking page already exposes about a shop - branding, ACTIVE
 * services, ACTIVE staff display identities, and the offerings matrix - and
 * nothing more.
 */
walkInPublicRouter.post("/kiosk/resolve", kioskReadLimiter, async (req, res) => {
  const parsed = tokenSchema.safeParse(req.body);
  if (!parsed.success) return notFound(res);
  const shop = await shopForKioskToken(parsed.data.token);
  if (!shop) return notFound(res);

  const accepting = shop.walkInAcceptingNow && hasActiveAccess(shop);

  // A TEAM front desk (services/teamWalkIns.ts): the customer first picks who
  // they're here for, then that business's own menu. Each business is only
  // what its own kiosk would show at its own door.
  const desk = (await isFrontDesk(shop.id))
    ? await Promise.all(
        (await deskBusinesses(shop)).map(async (b) => ({
          id: b.id,
          name: b.shop.name,
          logoUrl: b.shop.logoUrl,
          ...(await deskMenu(b.shop.id)),
        })),
      )
    : null;

  const [services, staff, offerings] = await Promise.all([
    prisma.service.findMany({
      // The kiosk is client-facing: a hidden service is not on it.
      where: { shopId: shop.id, ...PUBLIC_SERVICE },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      select: {
        id: true,
        name: true,
        description: true,
        durationMin: true,
        price: true,
        color: true,
      },
    }),
    prisma.staff.findMany({
      where: { shopId: shop.id, active: true },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      select: { id: true, name: true, imageUrl: true },
    }),
    prisma.serviceStaff.findMany({
      where: { shopId: shop.id },
      select: { serviceId: true, staffId: true },
    }),
  ]);

  // "Anyone in particular?" offers the barbers who are IN today with time
  // left - not everyone on the payroll. Asking for someone who is off put a
  // walk-in in a line nobody was going to call. When that leaves no one (a
  // shop that never set hours, or a day everyone is off) the full list stays:
  // the kiosk is degraded there, not broken, the same call the estimate makes.
  const openToday = await chairsOpenToday({
    shopId: shop.id,
    timezone: shop.timezone,
    staffIds: staff.map((s) => s.id),
    now: new Date(),
  });
  const offered = openToday.size > 0 ? staff.filter((s) => openToday.has(s.id)) : staff;

  res.json({
    shop: {
      name: shop.name,
      logoUrl: shop.logoUrl,
      accentColor: shop.accentColor,
      timezone: shop.timezone,
    },
    acceptingNow: accepting,
    /**
     * Can this shop actually take a walk-in at all?
     *
     * 🔴 A kiosk with no active SERVICES renders a selection screen with
     * nothing on it and a permanently disabled Next - a customer standing at
     * the tablet sees a broken app, not an unfinished setup. With no active
     * STAFF the flow completes but creates an entry nobody can ever be
     * assigned to, which is worse: it looks like it worked.
     *
     * Decided here rather than in the client because the shop's own state is
     * the server's to describe - the same reason `acceptingNow` is computed
     * here. Deliberately NOT gated on the service-to-barber pairing: the
     * walk-in estimate falls back to all active staff for a combination
     * nobody formally offers (see walkInEstimate), so an unpaired shop is
     * degraded, not broken, and refusing it would be stricter than the engine.
     */
    // At a front desk: someone - the shop's own chairs or a member - can
    // take a walk-in now.
    setupComplete: desk ? desk.length > 0 : services.length > 0 && staff.length > 0,
    /**
     * Can a walk-in check THEMSELVES in here? Self check-in hangs on a texted
     * code, so while texting is off the answer is no - and the tablet has to
     * know that on its FIRST screen. It used to find out only after someone
     * had typed their whole number, from the challenge's refusal.
     */
    textCheckIn: smsEnabled(),
    /**
     * This API can check a booked client in by first name + last four digits
     * (/kiosk/appointment/check-in). A flag rather than an assumption: the web
     * app and the API deploy separately, and a tablet must not show a button
     * whose endpoint is not there yet.
     */
    appointmentCheckIn: true,
    desk: desk ? { businesses: desk } : null,
    // Display-only: the server re-snapshots duration/price at check-in.
    services: services.map((s) => ({
      id: s.id,
      name: s.name,
      description: s.description,
      durationMin: s.durationMin,
      price: s.price === null ? null : Number(s.price),
      color: s.color,
    })),
    staff: offered,
    offerings,
    consent: {
      text: WALK_IN_SMS_CONSENT_TEXT,
      version: WALK_IN_SMS_CONSENT_VERSION,
    },
  });
});

/** At a team front desk: who they picked - "own" or a member's link id. */
const businessId = z.string().min(1).max(64).nullable().optional();

/**
 * Each business at a team front desk, with about how long a walk-in waits
 * for the first thing on its menu. Not a front desk: 404, like a bad token.
 */
walkInPublicRouter.post("/kiosk/desk/waits", kioskReadLimiter, async (req, res) => {
  const parsed = tokenSchema.safeParse(req.body);
  if (!parsed.success) return notFound(res);
  const shop = await shopForKioskToken(parsed.data.token);
  if (!shop || !(await isFrontDesk(shop.id))) return notFound(res);
  res.json({ ok: true, businesses: await deskWaits(await deskBusinesses(shop), new Date()) });
});

const estimateSchema = z
  .object({
    token: z.string().min(1).max(512),
    serviceIds: z.array(z.string().min(1).max(64)).min(1).max(3),
    preferredStaffId: z.string().min(1).max(64).nullable().optional(),
    businessId,
  })
  .strict();

/** The pre-confirmation quote. Deterministic, server-computed, labeled an
 * estimate by every screen that shows it. */
walkInPublicRouter.post("/kiosk/estimate", kioskReadLimiter, async (req, res) => {
  const parsed = estimateSchema.safeParse(req.body);
  if (!parsed.success) return notFound(res);
  const desk = await shopForKioskToken(parsed.data.token);
  if (!desk) return notFound(res);
  // The business they picked at a team front desk; the desk's own chairs
  // otherwise. A choice that just stopped being one is a stale selection.
  const shop = await deskTarget(desk, parsed.data.businessId);
  if (!shop) {
    res.status(400).json({ error: "invalid_selection" });
    return;
  }

  const now = new Date();
  const services = await prisma.service.findMany({
    where: { shopId: shop.id, id: { in: parsed.data.serviceIds }, ...PUBLIC_SERVICE },
    select: { id: true, durationMin: true },
  });
  if (services.length !== new Set(parsed.data.serviceIds).size) {
    res.status(400).json({ error: "invalid_selection" });
    return;
  }
  const est = await estimateForNewEntry({
    shopId: shop.id,
    now,
    totalDurationMin: services.reduce((s, x) => s + x.durationMin, 0),
    serviceIds: services.map((s) => s.id),
    preferredStaffId: parsed.data.preferredStaffId ?? null,
  });
  res.json({ ok: true, waitMin: est.waitMin, ahead: est.ahead });
});

const challengeSchema = z
  .object({
    token: z.string().min(1).max(512),
    phone: z.string().min(3).max(40),
  })
  .strict();

/**
 * Send (or silently decline to send) a six-digit code. The response is the
 * SAME {ok:true} whether the phone is new, known, already in line, cooling
 * down, or capped - the only 4xx paths are a bad kiosk credential and a
 * malformed phone FORMAT, neither of which says anything about a person.
 */
walkInPublicRouter.post("/kiosk/challenge", kioskSmsLimiter, async (req, res) => {
  const parsed = challengeSchema.safeParse(req.body);
  if (!parsed.success) return notFound(res);
  const shop = await shopForKioskToken(parsed.data.token);
  if (!shop) return notFound(res);
  if (!shop.walkInAcceptingNow || !hasActiveAccess(shop)) {
    res.status(409).json({ error: "not_accepting" });
    return;
  }
  const phone = toE164(parsed.data.phone);
  if (!phone) {
    res.status(400).json({ error: "invalid_phone" });
    return;
  }

  // Self check-in hangs on a texted code, so while texting is off the kiosk
  // gets the answer it already shows for a shop not taking walk-ins. Staff can
  // still add walk-ins from the dashboard.
  if (!smsEnabled()) {
    res.status(409).json({ error: "not_accepting" });
    return;
  }

  const now = new Date();
  const outcome = await issueChallenge({ shopId: shop.id, phone, now });
  if (outcome.send) {
    // A STOP is absolute even for transactional texts - skip the send, keep
    // the constant answer. Shop-scoped lookup only (never across shops).
    const optedOut = await prisma.client.findFirst({
      where: { shopId: shop.id, phone, archivedAt: null, optedOut: true },
      select: { id: true },
    });
    if (!optedOut) {
      try {
        await getMessageProvider().send({
          to: phone,
          body: buildWalkInVerificationBody({
            shopName: shop.name,
            code: outcome.code,
          }),
          from: shop.twilioNumber ?? undefined,
        });
      } catch (err) {
        // The challenge stays valid; the customer can resend after the
        // cooldown. Never leak the failure (or the phone) to the kiosk.
        logger.error({ err, shopId: shop.id }, "walk-in verify: SMS send failed");
      }
    } else {
      logger.info({ shopId: shop.id }, "walk-in verify: send skipped (opted out)");
    }
  } else {
    logger.info(
      { shopId: shop.id, reason: outcome.reason },
      "walk-in verify: challenge not sent",
    );
  }
  res.json({ ok: true });
});

const verifySchema = z
  .object({
    token: z.string().min(1).max(512),
    phone: z.string().min(3).max(40),
    code: z.string().min(1).max(12),
  })
  .strict();

/**
 * Redeem the code. Success additionally answers with the caller's OWN
 * first name when this shop already knows the (now proven) phone - that is
 * the returning-customer recognition, gated strictly behind possession.
 */
walkInPublicRouter.post("/kiosk/verify", kioskSmsLimiter, async (req, res) => {
  const parsed = verifySchema.safeParse(req.body);
  if (!parsed.success) return notFound(res);
  const shop = await shopForKioskToken(parsed.data.token);
  if (!shop) return notFound(res);
  const phone = toE164(parsed.data.phone);
  if (!phone) {
    res.status(400).json({ error: "invalid_phone" });
    return;
  }

  const now = new Date();
  const outcome = await verifyChallenge({
    shopId: shop.id,
    phone,
    code: parsed.data.code,
    now,
  });
  if (!outcome.verified) {
    // One uniform refusal: wrong, expired, replayed, locked, never issued.
    res.json({ ok: true, verified: false });
    return;
  }
  const link = await resolveWaitlistClient(prisma, shop.id, phone, { contact: "vouched" });
  const client = link.clientId
    ? await prisma.client.findFirst({
        where: { id: link.clientId, shopId: shop.id },
        select: { firstName: true },
      })
    : null;
  res.json({
    ok: true,
    verified: true,
    proof: outcome.proof,
    known: Boolean(client?.firstName),
    firstName: client?.firstName ?? null,
  });
});

const checkInSchema = z
  .object({
    token: z.string().min(1).max(512),
    proof: z.string().min(1).max(512),
    phone: z.string().min(3).max(40),
    firstName: z.string().trim().max(80).optional(),
    lastName: z.string().trim().max(80).optional(),
    serviceIds: z.array(z.string().min(1).max(64)).min(1).max(3),
    preferredStaffId: z.string().min(1).max(64).nullable().optional(),
    smsConsent: z.boolean().optional(),
    businessId,
  })
  .strict();

/**
 * Join the line. The response for a duplicate active phone is BYTE-IDENTICAL
 * to a fresh join - the existing entry's link is rotated and re-texted, and
 * nothing in the status, shape, or wording says which path ran.
 */
walkInPublicRouter.post("/kiosk/check-in", kioskWriteLimiter, async (req, res) => {
  const parsed = checkInSchema.safeParse(req.body);
  if (!parsed.success) return notFound(res);
  // `desk` is the shop whose kiosk this is - where the phone was verified and
  // which texts the customer. At a TEAM front desk the entry itself goes into
  // the line of the business they picked (`target`); everywhere else the two
  // are the same shop.
  const desk = await shopForKioskToken(parsed.data.token);
  if (!desk) return notFound(res);
  if (!desk.walkInAcceptingNow || !hasActiveAccess(desk)) {
    res.status(409).json({ error: "not_accepting" });
    return;
  }
  const phone = toE164(parsed.data.phone);
  if (!phone) {
    res.status(400).json({ error: "invalid_phone" });
    return;
  }
  const atDesk = await isFrontDesk(desk.id);
  const target = await deskTarget(desk, parsed.data.businessId);
  if (!target) {
    // Before the proof is spent: picking again keeps their verified phone.
    res.status(400).json({ error: "invalid_selection" });
    return;
  }

  const now = new Date();
  const proven = await consumeCheckInProof({
    shopId: desk.id,
    phone,
    proof: parsed.data.proof,
    now,
  });
  if (!proven) {
    res.status(403).json({ error: "verification_required" });
    return;
  }

  try {
    const result = await kioskCheckIn({
      shopId: target.id,
      timezone: target.timezone,
      phone,
      firstName: parsed.data.firstName ?? null,
      lastName: parsed.data.lastName ?? null,
      serviceIds: parsed.data.serviceIds,
      preferredStaffId: parsed.data.preferredStaffId ?? null,
      smsConsent: parsed.data.smsConsent === true,
      now,
      viaTeamShopId: atDesk ? desk.id : null,
    });
    // The line the spot is in: at a desk, a kept spot can be another
    // business's line than the one just picked.
    const line =
      result.shopId === target.id
        ? target
        : await prisma.shop.findUnique({ where: { id: result.shopId } });
    const lineShop = line ?? target;

    // The tracking link, post-commit. A failed text NEVER costs the spot -
    // the entry stands either way and the success copy stays generic. A STOP
    // to the desk or to the business they're waiting for silences it.
    const optedOut = await prisma.client.findFirst({
      where: {
        shopId: { in: [...new Set([desk.id, lineShop.id])] },
        phone,
        archivedAt: null,
        optedOut: true,
      },
      select: { id: true },
    });
    if (!optedOut && smsEnabled()) {
      const url = `${apiEnv().APP_BASE_URL.replace(/\/$/, "")}/line#t=${result.trackToken}`;
      try {
        const sent = await getMessageProvider().send({
          to: phone,
          body: buildWalkInLinkBody({
            shopName: lineShop.id === desk.id ? desk.name : `${desk.name} (with ${lineShop.name})`,
            url,
          }),
          from: desk.twilioNumber ?? undefined,
        });
        // A ledger row only when a client exists (Nudge.clientId is NOT
        // NULL) and NEVER the body - the URL carries the credential.
        const link = await resolveWaitlistClient(prisma, lineShop.id, phone, { contact: "vouched" });
        if (link.clientId) {
          await prisma.nudge.create({
            data: {
              shopId: lineShop.id,
              clientId: link.clientId,
              kind: "walk_in_link",
              status: "SENT",
              sentAt: now,
              messageSid: sent.sid,
            },
          });
        }
      } catch (err) {
        logger.error({ err, shopId: desk.id }, "walk-in link: SMS send failed");
      }
    }

    // The requested chair (else the owner) gets a heads-up for a FRESH
    // join only - a dedupe changed nothing about the line. Fire-and-forget;
    // the response below is identical either way. At a team desk that is
    // the business they picked: it's their line.
    if (!result.deduped) void notifyBarberWalkInJoined(result.shopId, result.entryId);

    // Constant body for fresh AND deduped joins.
    res.json({ ok: true });
  } catch (err) {
    if (err instanceof WalkInQueueFullError) {
      res.status(409).json({ error: "queue_full" });
      return;
    }
    if (
      err instanceof WalkInServiceSelectionError ||
      err instanceof WalkInServiceInputError
    ) {
      res.status(400).json({ error: err.message });
      return;
    }
    if (err instanceof WalkInStaffError) {
      res.status(400).json({ error: "invalid_selection" });
      return;
    }
    throw err;
  }
});

// ---------------------------------------------------------------------------
// "I have an appointment"
// ---------------------------------------------------------------------------

const appointmentCheckInSchema = z
  .object({
    token: z.string().min(1).max(512),
    firstName: z.string().trim().min(1).max(80),
    last4: z.string().regex(/^\d{4}$/),
  })
  .strict();

/**
 * A client who booked ahead tells the shop they have arrived: first name +
 * the last four digits of their phone. One match = their booking is marked
 * arrived (the calendar shows it) and the tablet learns who they are with and
 * when. Anything else is the same {found:false}.
 *
 * Deliberately NOT behind `walkInAcceptingNow` or texting: a shop that has
 * paused its walk-in line, or has texting off, still has booked clients
 * walking through the door.
 *
 * At a team front desk the search covers the desk's own bookings and those of
 * the members who put themselves at the desk (TeamLink.takeTeamWalkIns - the
 * member's own switch). The answer goes to the client standing there and the
 * heads-up to the member's own chair; the desk's owner is told nothing.
 */
walkInPublicRouter.post(
  "/kiosk/appointment/check-in",
  kioskReadLimiter,
  kioskFindLimiter,
  kioskFindHourLimiter,
  async (req, res) => {
    const parsed = appointmentCheckInSchema.safeParse(req.body);
    if (!parsed.success) return notFound(res);
    const desk = await shopForKioskToken(parsed.data.token);
    if (!desk) return notFound(res);

    const memberIds = (await takingLinks(desk.id)).map((l) => l.memberShopId);
    const members =
      memberIds.length > 0
        ? await prisma.shop.findMany({
            where: { id: { in: memberIds } },
            select: { id: true, timezone: true, ownerId: true },
          })
        : [];

    const now = new Date();
    const arrival = await checkInAppointmentAtKiosk({
      shops: [{ id: desk.id, timezone: desk.timezone, ownerId: desk.ownerId }, ...members],
      firstName: parsed.data.firstName,
      last4: parsed.data.last4,
      now,
    });
    if (!arrival) {
      res.json({ ok: true, found: false });
      return;
    }

    // The person on that chair (else the owner) hears that their client is in
    // - the same reader and the same push-only channel as "On my way", and the
    // same collapse tag, so "is here" REPLACES "is on the way" on their phone.
    // Fire-and-forget: a missed buzz never costs the check-in, and the
    // calendar shows the arrival either way.
    const time = (at: Date) =>
      new Intl.DateTimeFormat("en-US", {
        hour: "numeric",
        minute: "2-digit",
        timeZone: arrival.timezone,
      }).format(at);
    for (const a of arrival.fresh) {
      void sendPushToUser({
        userId: a.staffUserId ?? arrival.ownerId,
        shopId: arrival.shopId,
        payload: {
          title: `${arrival.firstName} is here`,
          body: `Checked in at the front desk for their ${time(a.startsAt)}.`,
          url: `${apiEnv().APP_BASE_URL}/dashboard/booking`,
          tag: `checkin-${a.appointmentId}`,
        },
      }).catch((err) =>
        logger.error({ err, appointmentId: a.appointmentId }, "kiosk arrival push failed"),
      );
    }

    res.json({
      ok: true,
      found: true,
      with: arrival.staffName,
      startsAt: arrival.startsAt.toISOString(),
      timezone: arrival.timezone,
      more: arrival.more,
    });
  },
);

// ---------------------------------------------------------------------------
// My Place in Line
// ---------------------------------------------------------------------------

const sessionSchema = z.object({ session: z.string().min(1).max(512) }).strict();

/** Fragment token in, bounded session out - once. */
walkInPublicRouter.post("/track/exchange", kioskReadLimiter, async (req, res) => {
  const parsed = tokenSchema.safeParse(req.body);
  if (!parsed.success) return notFound(res);
  const outcome = await exchangeTrackToken({
    token: parsed.data.token,
    now: new Date(),
  });
  if (!outcome.ok) return notFound(res);
  res.json({ ok: true, session: outcome.session });
});

/** The caller's own place, recomputed live. Nobody else's anything. */
walkInPublicRouter.post("/track/status", kioskReadLimiter, async (req, res) => {
  const parsed = sessionSchema.safeParse(req.body);
  if (!parsed.success) return notFound(res);
  const outcome = await trackStatus({
    session: parsed.data.session,
    now: new Date(),
  });
  if (!outcome.ok) return notFound(res);
  res.json({ ok: true, ...outcome.status });
});

/** Leave the line. Idempotently safe under repeats and races. */
walkInPublicRouter.post("/track/leave", kioskWriteLimiter, async (req, res) => {
  const parsed = sessionSchema.safeParse(req.body);
  if (!parsed.success) return notFound(res);
  const outcome = await trackLeave({
    session: parsed.data.session,
    now: new Date(),
  });
  if (!outcome.ok) return notFound(res);
  res.json({ ok: true, status: outcome.status });
});
