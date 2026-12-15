import { createHash } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { apiEnv, randomToken } from "@chairback/config";
import {
  MENTOR_CAN,
  MENTOR_CANNOT,
  MENTOR_INVITE_TTL_DAYS,
  MENTOR_MAX_LIVE_INVITES,
  MENTOR_TERMS,
  MENTORSHIP_TERMS_VERSION,
  STUDENT_TERMS,
  mentorInviteUrl,
} from "@chairback/config/mentorship";
import { Prisma, prisma } from "@chairback/db";
import { requireShop, requireUser } from "../middleware/auth.js";
import { requireOwner } from "../auth/roles.js";
import { requireActiveAccess } from "../middleware/billing.js";
import { accountLimiter } from "../middleware/rateLimit.js";
import { logger } from "../logger.js";

/**
 * MENTORING - a barber who mentors gets into a STUDENT's shop, with consent on
 * both sides (Eric, 2026-12-15).
 *
 *   mentor  accepts the mentor terms   POST /terms
 *           makes a one-time link      POST /invites       (from their OWN shop, plan active)
 *   student opens the link, reads      GET  /join?token=   (signed in)
 *           accepts the student terms  POST /join          (as OWNER of the shop they accept for)
 *           -> a MANAGER seat with mentorSince set; auth/mentorGate.ts walls off
 *              money, billing and people for it on every request.
 *   either  ends it                    DELETE /mentors/:id (student)
 *                                      DELETE /students/:shopId (mentor)
 *
 * NOT the same thing as TeamMentorship (services/teamMentorships.ts): that is
 * a team owner pairing two members of an independent team so one sees the
 * other's NUMBERS. This is a direct mentor with hands in the student's shop.
 *
 * 🔴 THE TOKEN IS THE ONLY SECRET. Only its sha256 is stored; it is single-use
 * (compare-and-set on acceptedAt) and lasts MENTOR_INVITE_TTL_DAYS. The
 * preview names the mentor only to a signed-in caller holding the token, so
 * the endpoint is no probe for who mentors on ChairBack.
 *
 * 🔴 THE TERMS VERSION IS CHECKED ON EVERY ACCEPT. A client that showed older
 * words gets 409 terms_changed instead of an agreement nobody read.
 */

const env = apiEnv();
const DAY_MS = 86_400_000;

export const mentorshipRouter: Router = Router();

function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

const termsBody = z.object({ termsVersion: z.string().min(1).max(40) }).strict();
const joinBody = z.object({ token: z.string().min(20).max(200), termsVersion: z.string().min(1).max(40) }).strict();

/** The mentor side, for the Mentoring page: terms, live links, students. */
mentorshipRouter.get("/me", requireUser, async (req, res) => {
  const userId = req.userId!;
  const [user, invites, seats] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { mentorTermsAcceptedAt: true, mentorTermsVersion: true },
    }),
    prisma.mentorInvite.findMany({
      where: { mentorUserId: userId, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: "desc" },
      select: { id: true, createdAt: true, expiresAt: true },
    }),
    prisma.shopMember.findMany({
      where: { userId, mentorSince: { not: null } },
      orderBy: { mentorSince: "asc" },
      select: { mentorSince: true, shop: { select: { id: true, name: true } } },
    }),
  ]);
  res.json({
    termsVersion: MENTORSHIP_TERMS_VERSION,
    termsAccepted: user?.mentorTermsVersion === MENTORSHIP_TERMS_VERSION,
    terms: MENTOR_TERMS,
    can: MENTOR_CAN,
    cannot: MENTOR_CANNOT,
    invites,
    students: seats.map((s) => ({ shopId: s.shop.id, name: s.shop.name, since: s.mentorSince })),
  });
});

/** The mentor accepts the mentor terms (this version). */
mentorshipRouter.post("/terms", accountLimiter, requireUser, async (req, res) => {
  const parsed = termsBody.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "invalid_input" });
    return;
  }
  if (parsed.data.termsVersion !== MENTORSHIP_TERMS_VERSION) {
    res.status(409).json({ error: "terms_changed", termsVersion: MENTORSHIP_TERMS_VERSION });
    return;
  }
  await prisma.user.update({
    where: { id: req.userId! },
    data: { mentorTermsAcceptedAt: new Date(), mentorTermsVersion: MENTORSHIP_TERMS_VERSION },
  });
  res.json({ ok: true });
});

/**
 * A new one-time link. Made from the mentor's OWN shop with an active plan:
 * mentoring is free, but the mentor is a ChairBack customer (Eric: each pays
 * their own $34.99). requireOwner also keeps a mentor acting inside a
 * student's shop from minting links there.
 */
mentorshipRouter.post(
  "/invites",
  accountLimiter,
  requireUser,
  requireShop,
  requireOwner,
  requireActiveAccess,
  async (req, res) => {
    const userId = req.userId!;
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { mentorTermsVersion: true } });
    if (user?.mentorTermsVersion !== MENTORSHIP_TERMS_VERSION) {
      res.status(409).json({ error: "terms_required", termsVersion: MENTORSHIP_TERMS_VERSION });
      return;
    }
    const live = await prisma.mentorInvite.count({
      where: { mentorUserId: userId, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
    });
    if (live >= MENTOR_MAX_LIVE_INVITES) {
      res.status(409).json({ error: "too_many_invites", max: MENTOR_MAX_LIVE_INVITES });
      return;
    }
    const token = randomToken();
    const invite = await prisma.mentorInvite.create({
      data: {
        mentorUserId: userId,
        tokenHash: tokenHash(token),
        expiresAt: new Date(Date.now() + MENTOR_INVITE_TTL_DAYS * DAY_MS),
      },
      select: { id: true, expiresAt: true },
    });
    // The raw token leaves exactly once, in this response.
    res.status(201).json({ id: invite.id, expiresAt: invite.expiresAt, url: mentorInviteUrl(env.APP_BASE_URL, token) });
  },
);

/** The mentor takes back a link nobody has used yet. */
mentorshipRouter.delete("/invites/:id", requireUser, async (req, res) => {
  const done = await prisma.mentorInvite.updateMany({
    where: { id: req.params.id, mentorUserId: req.userId!, acceptedAt: null, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  res.status(done.count === 1 ? 200 : 404).json({ ok: done.count === 1 });
});

type InviteState =
  | { ok: true; invite: { id: string; mentorUserId: string; mentorName: string } }
  | { ok: false; status: number; error: "invalid" | "expired" | "used" };

/** One token -> one live invite, or why not. Never says whose a dead token was. */
async function liveInvite(token: string): Promise<InviteState> {
  const invite = await prisma.mentorInvite.findUnique({
    where: { tokenHash: tokenHash(token) },
    select: {
      id: true,
      mentorUserId: true,
      expiresAt: true,
      acceptedAt: true,
      revokedAt: true,
      mentor: { select: { name: true } },
    },
  });
  if (!invite || invite.revokedAt) return { ok: false, status: 410, error: "invalid" };
  if (invite.acceptedAt) return { ok: false, status: 410, error: "used" };
  if (invite.expiresAt.getTime() <= Date.now()) return { ok: false, status: 410, error: "expired" };
  return { ok: true, invite: { id: invite.id, mentorUserId: invite.mentorUserId, mentorName: invite.mentor.name } };
}

/**
 * What the student reads before accepting. Signed in, so the shop it would
 * apply to is THEIR active one - named here so they know which.
 */
mentorshipRouter.get("/join", requireUser, requireShop, async (req, res) => {
  const token = typeof req.query.token === "string" ? req.query.token : "";
  if (token.length < 20 || token.length > 200) {
    res.status(410).json({ error: "invalid" });
    return;
  }
  const state = await liveInvite(token);
  if (!state.ok) {
    res.status(state.status).json({ error: state.error });
    return;
  }
  const self = state.invite.mentorUserId === req.userId;
  res.json({
    mentorName: state.invite.mentorName,
    shopName: req.shop!.name,
    // Only the shop's owner can let a mentor in; a member must switch to
    // their own shop first.
    canAccept: req.shopRole === "OWNER" && !self,
    self,
    termsVersion: MENTORSHIP_TERMS_VERSION,
    terms: STUDENT_TERMS,
    can: MENTOR_CAN,
    cannot: MENTOR_CANNOT,
  });
});

/** The student accepts: the mentor seat is written, once. */
mentorshipRouter.post("/join", accountLimiter, requireUser, requireShop, requireOwner, async (req, res) => {
  const parsed = joinBody.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "invalid_input" });
    return;
  }
  if (parsed.data.termsVersion !== MENTORSHIP_TERMS_VERSION) {
    res.status(409).json({ error: "terms_changed", termsVersion: MENTORSHIP_TERMS_VERSION });
    return;
  }
  const state = await liveInvite(parsed.data.token);
  if (!state.ok) {
    res.status(state.status).json({ error: state.error });
    return;
  }
  const shopId = req.shop!.id;
  const mentorUserId = state.invite.mentorUserId;
  if (mentorUserId === req.userId || mentorUserId === req.shop!.ownerId) {
    res.status(409).json({ error: "self" });
    return;
  }
  try {
    const outcome = await prisma.$transaction(async (tx) => {
      // 🔴 COMPARE-AND-SET: two taps, or two students racing one link - the
      // second matches nothing and writes no seat.
      const claimed = await tx.mentorInvite.updateMany({
        where: { id: state.invite.id, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
        data: { acceptedAt: new Date(), acceptedShopId: shopId },
      });
      if (claimed.count !== 1) return "used" as const;
      const seat = await tx.shopMember.findUnique({
        where: { shopId_userId: { shopId, userId: mentorUserId } },
        select: { id: true },
      });
      // Already on this shop's team (or already its mentor): nothing to add,
      // and a team seat is never quietly turned into a mentor seat.
      if (seat) throw new AlreadyOnShop();
      await tx.shopMember.create({
        data: {
          shopId,
          userId: mentorUserId,
          role: "MANAGER",
          mentorSince: new Date(),
          mentorTermsVersion: MENTORSHIP_TERMS_VERSION,
        },
      });
      return "joined" as const;
    });
    if (outcome === "used") {
      res.status(410).json({ error: "used" });
      return;
    }
    logger.info({ shopId, actorUserId: req.userId, inviteId: state.invite.id }, "mentorship: student accepted a mentor");
    res.status(201).json({ ok: true, mentorName: state.invite.mentorName });
  } catch (err) {
    if (err instanceof AlreadyOnShop) {
      res.status(409).json({ error: "already_on_shop" });
      return;
    }
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      res.status(409).json({ error: "already_on_shop" });
      return;
    }
    throw err;
  }
});

class AlreadyOnShop extends Error {}

/** The student's mentors - the shop owner's view. */
mentorshipRouter.get("/mentors", requireUser, requireShop, requireOwner, async (req, res) => {
  const seats = await prisma.shopMember.findMany({
    where: { shopId: req.shop!.id, mentorSince: { not: null } },
    orderBy: { mentorSince: "asc" },
    select: { id: true, mentorSince: true, user: { select: { name: true, email: true } } },
  });
  res.json({
    mentors: seats.map((s) => ({ id: s.id, name: s.user.name, email: s.user.email, since: s.mentorSince })),
    can: MENTOR_CAN,
    cannot: MENTOR_CANNOT,
  });
});

/**
 * The student removes a mentor. No plan check: ending someone's access must
 * work on a lapsed shop too. The seat row goes, so the very next request the
 * mentor makes resolves no access (requireShop reads the seat every time).
 */
mentorshipRouter.delete("/mentors/:id", requireUser, requireShop, requireOwner, async (req, res) => {
  const done = await prisma.shopMember.deleteMany({
    where: { id: req.params.id, shopId: req.shop!.id, mentorSince: { not: null } },
  });
  if (done.count === 1) {
    logger.info({ shopId: req.shop!.id, actorUserId: req.userId }, "mentorship: student removed a mentor");
  }
  res.status(done.count === 1 ? 200 : 404).json({ ok: done.count === 1 });
});

/** The mentor stops mentoring a student. Only their own mentor seat. */
mentorshipRouter.delete("/students/:shopId", requireUser, async (req, res) => {
  const done = await prisma.shopMember.deleteMany({
    where: { shopId: req.params.shopId, userId: req.userId!, mentorSince: { not: null } },
  });
  res.status(done.count === 1 ? 200 : 404).json({ ok: done.count === 1 });
});
