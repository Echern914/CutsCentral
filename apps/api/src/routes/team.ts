import { Router } from "express";
import { z } from "zod";
import { APP_NAME, apiEnv } from "@chairback/config";
import { forShop, prisma, runAsOwner, Prisma } from "@chairback/db";
import { requireShop, requireUser } from "../middleware/auth.js";
import { requireManager, requireOwner } from "../auth/roles.js";
import { accountLimiter } from "../middleware/rateLimit.js";
import { emailEnabled, sendEmail } from "../messaging/email.js";
import { applyChairLink, releaseChairLink } from "../services/staffUserLink.js";
import { linkStaffToOfferedByAllServices } from "../services/offeredByAll.js";
import { createChairForPerson } from "../services/memberChair.js";
import { sendTeamInvite } from "../services/teamInvite.js";
import { setupProgress } from "@chairback/config/onboarding";
import { onboardingFactsFor } from "../engines/onboardingFacts.js";
import {
  LINK_NOTHING_SHARED,
  NOTHING_SHARED,
  TEAM_PERIODS,
  linksForTeam,
  recordTeamEvent,
  sharingOf,
  teamActivity,
  teamNumbers,
  teamPeriodOf,
  teamTotals,
} from "../services/teamLinks.js";
import { PERIODS } from "../engines/insightsWindow.js";
import { endMentorshipsForLink, pairMentor, pairingsForTeam } from "../services/teamMentorships.js";
import { dayWindow, memberDay, scheduleDays } from "../services/teamSchedule.js";
import { changeStudent, endStudentOnLeave } from "../services/studentBusiness.js";
import { GRADUATE_FREE_DAYS, STUDENT_ACTIONS, studentStatusOf } from "@chairback/config/studentBusiness";
import { deskLine, deskMembers } from "../services/teamWalkIns.js";
import {
  HAS_RENT_RECORDS,
  PAYMENT_METHODS,
  rateHistory,
  rentPayments,
  rentSummary,
  setRent,
  stopRentOnLeave,
  voidRate,
} from "../services/boothRent.js";
import { shopLocalDay } from "../engines/insightsWindow.js";
import { logger } from "../logger.js";

import { requireActiveAccess } from "../middleware/billing.js";
/**
 * TEAM: the shop's people, and the invitations that let them sign in.
 *
 * Before this, a barbershop owner could add a `Staff` row — a name, a photo and
 * weekly hours on the booking calendar — but there was no way for that person
 * to log in. This router adds the seat (`ShopMember`) and the one-shot,
 * hashed, expiring invitation that creates one.
 *
 * OWNER-ONLY, all of it. Handing out seats is the most privileged thing in the
 * product: whoever can invite can grant access to every client record in the
 * shop. Managers run the shop; only the owner changes who can get in.
 *
 * Invite threat model mirrors passwordReset.ts exactly:
 *  - only the sha256 of the emailed token is stored, so a DB leak grants nobody
 *    a seat,
 *  - single-use (acceptedAt claimed atomically, so two racing redeems can't
 *    both win) and short-lived,
 *  - acceptance requires the signed-in user's email to MATCH the invited
 *    address, so a forwarded link can't hand a stranger a seat, and
 *  - the invite flow is dark until email is configured — no tokens are minted
 *    that could never be delivered.
 */

const env = apiEnv();
export const teamRouter: Router = Router();
// Manager-gated at the ROUTER, so a route added later inherits the restriction.
// The roster read below was previously reachable by ANY member: writes were
// requireOwner, but nothing gated the GET, so an invited BARBER could list every
// colleague's name, email and avatar plus every pending invite's email address.
// Nothing surfaced it because barbers 403'd on every other dashboard route, so
// nobody had a session that could reach this one. A barber has no business
// reading the roster; accepting an invite is a different router (teamJoin.ts)
// and is unaffected.
teamRouter.use(requireUser, requireShop, requireManager, requireActiveAccess);

/**
 * GET /api/team — everyone who can sign in, plus outstanding invitations.
 *
 * Managers can see the roster (they work with these people); only the owner can
 * change it, which the mutating routes below enforce individually.
 */
teamRouter.get("/", async (req, res) => {
  const shopId = req.shop!.id;
  const [members, invites, staff, shop] = await Promise.all([
    // Plain prisma: ShopMember carries a tenant policy, but the joined User is
    // a NON-tenant table that returns NULL inside runWithShop (the documented
    // Shop/User RLS default-deny gotcha). The explicit shopId keeps it scoped.
    // A MENTOR seat is not on the team: the student sees and ends it in
    // Mentoring (routes/mentorship.ts), never here.
    prisma.shopMember.findMany({
      where: { shopId, mentorSince: null },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        role: true,
        staffId: true,
        offerServiceIds: true,
        createdAt: true,
        user: { select: { id: true, name: true, email: true, avatarUrl: true } },
      },
    }),
    prisma.teamInvite.findMany({
      where: { shopId, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: "desc" },
      select: { id: true, email: true, role: true, staffId: true, expiresAt: true },
    }),
    forShop(shopId).staff.findMany({
      where: { active: true },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      select: { id: true, name: true },
    }),
    // Shop is default-deny inside a tenant transaction: plain prisma.
    prisma.shop.findUnique({ where: { id: shopId }, select: { offersEnabled: true } }),
  ]);
  const offerServices = shop?.offersEnabled
    ? await forShop(shopId).service.findMany({
        where: { active: true },
        orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
        select: { id: true, name: true },
      })
    : null;

  res.json({
    // The caller's own role, so the UI can hide owner-only controls rather
    // than offering buttons that will 403.
    role: req.shopRole,
    ownerUserId: req.shop!.ownerId,
    members: members.map((m) => ({
      id: m.id,
      role: m.role,
      staffId: m.staffId,
      // The services this seat may make offers for (Offers & codes).
      offerServiceIds: m.offerServiceIds,
      joinedAt: m.createdAt.toISOString(),
      user: m.user,
    })),
    invites: invites.map((i) => ({
      id: i.id,
      email: i.email,
      role: i.role,
      staffId: i.staffId,
      expiresAt: i.expiresAt.toISOString(),
    })),
    // Chairs available to link a seat to (an unlinked, active staff row).
    staff,
    // Invitations can't be sent at all without transactional email.
    inviteAvailable: emailEnabled(),
    // Offers & codes: what a seat's offer permission picks from. Null while
    // the shop has it switched off - there is nothing to give permission for.
    offerServices,
  });
});

const inviteSchema = z
  .object({
    email: z.string().trim().email().max(200),
    // OWNER is deliberately not invitable: there is exactly one owner, and
    // transferring a shop is a different (unbuilt) operation.
    role: z.enum(["MANAGER", "BARBER"]),
    staffId: z.string().min(1).optional(),
  })
  .strict();

/** POST /api/team/invites — email someone a link that grants them a seat. */
teamRouter.post("/invites", accountLimiter, requireOwner, async (req, res) => {
  const parsed = inviteSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "invalid_input", issues: parsed.error.issues });
    return;
  }
  if (!emailEnabled()) {
    res.status(503).json({ error: "email_unavailable" });
    return;
  }
  const shopId = req.shop!.id;
  const email = parsed.data.email.toLowerCase();

  // Already on the team? Answer plainly — this is the owner's own roster, so
  // there's no enumeration concern, and "invite sent" for someone who already
  // has access would be a lie.
  const existing = await prisma.shopMember.findFirst({
    where: { shopId, user: { email } },
    select: { id: true },
  });
  if (existing) {
    res.status(409).json({ error: "already_member" });
    return;
  }

  // Linking a seat to a chair: the chair must belong to THIS shop, and can't
  // already be claimed (ShopMember.staffId is unique, but failing here gives a
  // real error instead of a constraint violation at accept time).
  const staffId = parsed.data.staffId;
  if (staffId) {
    const chair = await forShop(shopId).staff.findFirst({
      where: { id: staffId, active: true },
      select: { id: true },
    });
    if (!chair) {
      res.status(400).json({ error: "invalid_staff" });
      return;
    }
    const claimed = await prisma.shopMember.findFirst({
      where: { staffId },
      select: { id: true },
    });
    if (claimed) {
      res.status(409).json({ error: "staff_taken" });
      return;
    }
  }

  // The token, the row and the email: services/teamInvite.ts, shared with
  // first-time setup so the two can never mint different invitations.
  const outcome = await sendTeamInvite({
    shopId,
    shopName: req.shop!.name,
    email,
    role: parsed.data.role,
    staffId: staffId ?? null,
    invitedById: req.userId!,
  });
  if (outcome === "email_failed") {
    // The invite row is already written; surface the send failure so the owner
    // can retry rather than believing an email went out.
    res.status(502).json({ error: "email_failed" });
    return;
  }
  res.status(201).json({ ok: true });
});

/** DELETE /api/team/invites/:id — revoke a pending invitation. */
teamRouter.delete("/invites/:id", requireOwner, async (req, res) => {
  const { count } = await prisma.teamInvite.updateMany({
    // shopId scopes it: an owner can't revoke another shop's invite by id.
    where: { id: req.params.id, shopId: req.shop!.id, acceptedAt: null, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  if (count === 0) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  res.json({ ok: true });
});

const memberPatchSchema = z
  .object({
    role: z.enum(["MANAGER", "BARBER"]).optional(),
    // null clears the chair link.
    staffId: z.string().min(1).nullable().optional(),
    // The services this seat may make offers for, on its own chair only
    // (routes/offers.ts). Empty = none. Owners and managers need none.
    offerServiceIds: z.array(z.string().min(1)).max(100).optional(),
  })
  .strict();

/** PATCH /api/team/members/:id — change a seat's role, linked chair or offer permission. */
teamRouter.patch("/members/:id", requireOwner, async (req, res) => {
  const parsed = memberPatchSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "invalid_input", issues: parsed.error.issues });
    return;
  }
  const shopId = req.shop!.id;
  const member = await prisma.shopMember.findFirst({
    where: { id: req.params.id, shopId, mentorSince: null },
    // staffId: the chair they hold NOW, needed to release it when the link moves.
    select: { id: true, userId: true, role: true, staffId: true },
  });
  if (!member) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  // The owner's own seat is not editable: demoting it would strand the shop
  // with no owner, and it wouldn't take effect anyway (ownership is read from
  // Shop.ownerId, not from this row).
  if (member.userId === req.shop!.ownerId) {
    res.status(409).json({ error: "cannot_modify_owner" });
    return;
  }

  // Offer permission names only this shop's active services.
  const offerServiceIds = parsed.data.offerServiceIds ? [...new Set(parsed.data.offerServiceIds)] : undefined;
  if (offerServiceIds && offerServiceIds.length > 0) {
    const found = await forShop(shopId).service.count({ where: { id: { in: offerServiceIds }, active: true } });
    if (found !== offerServiceIds.length) {
      res.status(400).json({ error: "invalid_service" });
      return;
    }
  }

  const staffId = parsed.data.staffId;
  if (staffId) {
    const chair = await forShop(shopId).staff.findFirst({
      where: { id: staffId, active: true },
      select: { id: true },
    });
    if (!chair) {
      res.status(400).json({ error: "invalid_staff" });
      return;
    }
    const claimed = await prisma.shopMember.findFirst({
      where: { staffId, id: { not: member.id } },
      select: { id: true },
    });
    if (claimed) {
      res.status(409).json({ error: "staff_taken" });
      return;
    }
  }

  await prisma.$transaction(async (tx) => {
    await tx.shopMember.update({
      where: { id: member.id },
      data: {
        ...(parsed.data.role ? { role: parsed.data.role } : {}),
        ...(staffId !== undefined ? { staffId } : {}),
        ...(offerServiceIds !== undefined ? { offerServiceIds } : {}),
      },
    });
    // Re-point Staff.userId whenever the chair link moves, so this seat's
    // bookings alert THIS person instead of falling back to the owner. Skipped
    // when the request didn't touch staffId (a role-only edit). Same
    // transaction as the seat write: the two must never disagree.
    if (staffId !== undefined) {
      await applyChairLink(tx, {
        shopId,
        userId: member.userId,
        previousStaffId: member.staffId,
        nextStaffId: staffId,
      });
    }
  });
  res.json({ ok: true });
});

const ownerChairSchema = z
  .object({
    // null = "I don't work a chair".
    staffId: z.string().min(1).nullable(),
  })
  .strict();

/**
 * PUT /api/team/owner/staff — the owner says which chair they work themselves.
 *
 * 🔴 ITS OWN ROUTE, NOT A HOLE IN `cannot_modify_owner`. The owner's seat is
 * refused by PATCH /members/:id because that route can change a ROLE, and the
 * owner's must never move. This one carries a chair id and nothing else (the
 * schema is strict), so there is no body that could reach the role: lifting
 * the guard for "just the chair field" would have left that to a conditional
 * somebody later gets wrong.
 *
 * Why it exists at all: an owner who takes clients was the one person in the
 * shop the product could not place. Every barber's seat names a chair; the
 * owner's session always said "no chair", so nothing could default to theirs.
 *
 * The seat row is created if the shop predates team seats and never got one.
 * It is written with role OWNER, and ownership is still read from
 * Shop.ownerId everywhere (middleware/auth.ts) - the row grants nothing.
 */
teamRouter.put("/owner/staff", requireOwner, async (req, res) => {
  const parsed = ownerChairSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "invalid_input", issues: parsed.error.issues });
    return;
  }
  const shopId = req.shop!.id;
  const userId = req.userId!;
  // requireOwner already admits the owner alone; this is the same fact read
  // from the one place ownership lives, so the route cannot drift from it.
  if (userId !== req.shop!.ownerId) {
    res.status(403).json({ error: "forbidden_role" });
    return;
  }

  const staffId = parsed.data.staffId;
  if (staffId) {
    const chair = await forShop(shopId).staff.findFirst({
      where: { id: staffId, active: true },
      select: { id: true },
    });
    if (!chair) {
      res.status(400).json({ error: "invalid_staff" });
      return;
    }
    const claimed = await prisma.shopMember.findFirst({
      where: { staffId, userId: { not: userId } },
      select: { id: true },
    });
    if (claimed) {
      res.status(409).json({ error: "staff_taken" });
      return;
    }
  }

  try {
    await prisma.$transaction(async (tx) => {
      const seat = await tx.shopMember.findUnique({
        where: { shopId_userId: { shopId, userId } },
        select: { id: true, staffId: true },
      });
      if (seat) {
        // The chair and only the chair. `role` is not in this write.
        await tx.shopMember.update({ where: { id: seat.id }, data: { staffId } });
      } else {
        await tx.shopMember.create({ data: { shopId, userId, role: "OWNER", staffId } });
      }
      // Same transaction as the seat, like every other chair link: Staff.userId
      // mirrors the seat and the two must never disagree.
      await applyChairLink(tx, {
        shopId,
        userId,
        previousStaffId: seat?.staffId ?? null,
        nextStaffId: staffId,
      });
    });
  } catch (err) {
    // ShopMember.staffId is unique: somebody else was linked to this chair
    // between the check above and the write.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      res.status(409).json({ error: "staff_taken" });
      return;
    }
    throw err;
  }
  res.json({ ok: true, staffId });
});

/**
 * POST /api/team/members/:id/staff — give someone on the team a chair of their own.
 *
 * The dead end this closes: a barber who joined without a chair is told "Ask the
 * shop owner to link your login to your chair on the Team page", and the Team
 * page could only link chairs that already existed - so an owner onboarding a
 * whole team had to leave for Booking → Staff, create each chair, and come back.
 * Here it is one step: a new active chair named after them, offered for every
 * "offered by all" service, linked to their seat. Their hours are set the same
 * way as any new chair's.
 */
teamRouter.post("/members/:id/staff", requireOwner, async (req, res) => {
  const shopId = req.shop!.id;
  const member = await prisma.shopMember.findFirst({
    where: { id: req.params.id, shopId, mentorSince: null },
    select: {
      id: true,
      userId: true,
      staffId: true,
      user: { select: { name: true, avatarUrl: true } },
    },
  });
  if (!member) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  if (member.userId === req.shop!.ownerId) {
    res.status(409).json({ error: "cannot_modify_owner" });
    return;
  }
  if (member.staffId) {
    res.status(409).json({ error: "already_has_chair" });
    return;
  }

  let staffId: string;
  try {
    staffId = await prisma.$transaction(async (tx) => {
      // The name and photo rules live in services/memberChair.ts, shared with
      // accepting an invitation.
      const chairId = await createChairForPerson(tx, {
        shopId,
        shop: req.shop!,
        person: member.user,
      });
      // Conditional on the seat STILL having no chair, so a double-tap can't
      // leave a second, orphaned chair behind: the loser matches nothing and
      // its chair is rolled back with it.
      const linked = await tx.shopMember.updateMany({
        where: { id: member.id, shopId, staffId: null },
        data: { staffId: chairId },
      });
      if (linked.count === 0) throw new Error("already_has_chair");
      await applyChairLink(tx, {
        shopId,
        userId: member.userId,
        previousStaffId: null,
        nextStaffId: chairId,
      });
      return chairId;
    });
  } catch (err) {
    if (err instanceof Error && err.message === "already_has_chair") {
      res.status(409).json({ error: "already_has_chair" });
      return;
    }
    throw err;
  }
  // After the commit, like the staff editor's create: a chair is real without
  // its services, it just isn't offered for "all" of them until this lands.
  await linkStaffToOfferedByAllServices(shopId, staffId);
  res.status(201).json({ ok: true, staffId });
});

/**
 * DELETE /api/team/members/:id — take away someone's access.
 *
 * Removes the SEAT, never the Staff row: their chair, hours and appointment
 * history stay exactly as they are, so revoking access can't quietly rewrite
 * the calendar. (Deactivating the chair is a separate, existing action.)
 */
teamRouter.delete("/members/:id", requireOwner, async (req, res) => {
  const shopId = req.shop!.id;
  const member = await prisma.shopMember.findFirst({
    where: { id: req.params.id, shopId, mentorSince: null },
    select: { id: true, userId: true, staffId: true },
  });
  if (!member) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  if (member.userId === req.shop!.ownerId) {
    res.status(409).json({ error: "cannot_remove_owner" });
    return;
  }
  await prisma.$transaction(async (tx) => {
    await tx.shopMember.delete({ where: { id: member.id } });
    // Their chair, hours and history stay exactly as they are (see above) -
    // but the LOGIN link goes with the seat, so alerts for that chair fall
    // back to the owner rather than pinging someone who no longer has access.
    await releaseChairLink(tx, {
      shopId,
      userId: member.userId,
      staffId: member.staffId,
    });
  });
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// INDEPENDENT BUSINESSES on this shop's team (TeamLink). The owner shares one
// link, approves who joins, and sees each member's numbers - only the ones
// that member shares (services/teamLinks.ts decides; this never widens it).
// Owner-only: the members share with the shop's OWNER, not with its managers.
// ---------------------------------------------------------------------------

/** GET /api/team/links - the team link to share, requests waiting, and the team. */
teamRouter.get("/links", requireOwner, async (req, res) => {
  const shop = req.shop!;
  const links = await linksForTeam(shop.id);
  const now = new Date();
  // ?period=7d|30d|90d - an Insights preset; anything else is the 30 days.
  const period = teamPeriodOf(req.query.period);
  const card = (l: (typeof links)[number]) => ({
    id: l.id,
    business: { name: l.memberShop.name, logoUrl: l.memberShop.logoUrl },
    ownerName: l.memberShop.owner.name,
  });
  const active = await Promise.all(
    links
      .filter((l) => l.status === "ACTIVE")
      .map(async (l) => ({
        ...card(l),
        approvedAt: l.approvedAt?.toISOString() ?? null,
        sharing: sharingOf(l),
        numbers: await teamNumbers(l.memberShop, sharingOf(l), now, period),
        // How far their setup is - yes/no per step, never a count or a
        // client - unless they've hidden it. On to start (Eric, 2026-10-16).
        setup: l.shareSetup ? setupProgress(await onboardingFactsFor(l.memberShop.id)) : null,
        // A student business of THIS school: free and private until the
        // school confirms the licence. Another school's student is not ours
        // to describe, so it reads as an ordinary member.
        student:
          l.memberShop.studentSchoolShopId === shop.id && studentStatusOf(l.memberShop.studentStatus)
            ? {
                status: studentStatusOf(l.memberShop.studentStatus)!,
                enrolledAt: l.memberShop.studentEnrolledAt?.toISOString() ?? null,
                licensedAt: l.memberShop.studentLicensedAt?.toISOString() ?? null,
              }
            : null,
        // Booth rent is the owner's own ledger with this member, not one of
        // the member's numbers - so it's always shown to the owner.
        rent: await runAsOwner((tx) => rentSummary(tx, l.id, shop.timezone, now)),
      })),
  );
  // Rent "paid up": members with rent in effect who owe nothing right now.
  const withRent = active.filter((m) => m.rent.rate !== null || m.rent.balanceCents > 0);
  res.json({
    // A school partner can mark members as student businesses. Read fresh:
    // an operator's switch shows on the next load, not the next sign-in.
    school: await prisma.shop
      .findUnique({ where: { id: shop.id }, select: { schoolPartner: true } })
      .then((s) => s?.schoolPartner === true),
    graduateFreeDays: GRADUATE_FREE_DAYS,
    period: { key: period, label: PERIODS[period].label, options: TEAM_PERIODS },
    // Summed only over members who share each number - see teamTotals.
    totals: {
      ...teamTotals(active),
      rent: { paidUp: withRent.filter((m) => m.rent.balanceCents === 0).length, of: withRent.length },
    },
    // The shop's id, never its web address: an address can be changed and
    // then taken by another shop, and an old link would ask to join THAT one.
    joinUrl: `${env.APP_BASE_URL}/team/link/${encodeURIComponent(shop.id)}`,
    pending: links
      .filter((l) => l.status === "PENDING")
      .map((l) => ({ ...card(l), requestedAt: l.requestedAt.toISOString() })),
    active,
    // Who mentors whom - names and dates only. What a student shares with a
    // mentor is between them; the owner sees only what's shared with THEM.
    mentorships: await pairingsForTeam(shop.id),
    // Rent with members who left (or are asking to come back): the record
    // stays, read-only - and nothing else of their business comes with it.
    past: await runAsOwner(async (tx) => {
      const ended = await tx.teamLink.findMany({
        where: { teamShopId: shop.id, status: { in: ["PENDING", "ENDED"] }, ...HAS_RENT_RECORDS },
        orderBy: { updatedAt: "desc" },
        select: { id: true, status: true, endedAt: true, memberShop: { select: { name: true } } },
      });
      return Promise.all(
        ended.map(async (l) => ({
          id: l.id,
          status: l.status,
          endedAt: l.endedAt?.toISOString() ?? null,
          business: { name: l.memberShop.name },
          rent: await rentSummary(tx, l.id, shop.timezone, now),
        })),
      );
    }),
  });
});

/**
 * GET /api/team/activity - what happened on the team, newest first: who asked,
 * joined, left or was removed, which number someone shared or hid, and the
 * rent payments the owner recorded. Never a member's numbers. Owner-only, like
 * everything the members share.
 */
teamRouter.get("/activity", requireOwner, async (req, res) => {
  res.json({ items: await teamActivity(req.shop!.id) });
});

/**
 * GET /api/team/schedule?day=YYYY-MM-DD - each member's day: when they work,
 * when they're off, when they're booked (times only), and where they are now.
 *
 * Only members who share their schedule are read (services/teamSchedule.ts);
 * everyone else is listed by name as hidden. `day` is one of the next seven
 * days in the TEAM's calendar - anything else is today. Owner-only, like
 * everything a member shares.
 */
teamRouter.get("/schedule", requireOwner, async (req, res) => {
  const shop = req.shop!;
  const now = new Date();
  const days = scheduleDays(now, shop.timezone);
  const day = typeof req.query.day === "string" && days.includes(req.query.day) ? req.query.day : days[0]!;
  const window = dayWindow(day, shop.timezone);
  const links = (await linksForTeam(shop.id)).filter((l) => l.status === "ACTIVE");
  const members = await Promise.all(
    links.map(async (l) => ({
      linkId: l.id,
      business: { name: l.memberShop.name },
      shared: l.shareSchedule,
      chairs: l.shareSchedule ? await memberDay(l.memberShop, window, now) : null,
    })),
  );
  res.json({ timezone: shop.timezone, day, days, now: now.toISOString(), members });
});

/**
 * GET /api/team/walk-ins - the front desk: whether it's running, who takes
 * its walk-ins (and why not, for anyone who doesn't), and its line - first
 * names, who they're waiting for, and the wait. Read-only: each business
 * runs its own line from its own Walk-ins board. Owner-only.
 *
 * Walk-In Mode off for the whole platform: `available: false` and nothing
 * else, so the page shows nothing.
 */
teamRouter.get("/walk-ins", requireOwner, async (req, res) => {
  if (!apiEnv().WALK_IN_MODE_ENABLED) {
    res.json({ available: false });
    return;
  }
  const shop = await prisma.shop.findUniqueOrThrow({
    where: { id: req.shop!.id },
    select: { walkInEnabled: true, walkInAcceptingNow: true, walkInKioskTokenHash: true },
  });
  res.json({
    available: true,
    desk: {
      on: shop.walkInEnabled,
      acceptingNow: shop.walkInAcceptingNow,
      // Whether a tablet link exists - never the link (only its hash is kept).
      hasKiosk: shop.walkInKioskTokenHash !== null,
    },
    members: await deskMembers(req.shop!.id),
    line: await deskLine(req.shop!.id),
  });
});

const pairSchema = z
  .object({ mentorLinkId: z.string().min(1).max(64), studentLinkId: z.string().min(1).max(64) })
  .strict();

/**
 * POST /api/team/mentorships - pair a mentor with a student. Both must be on
 * this team now. The student starts sharing NOTHING with the mentor; they
 * choose on their Teams page. Owner-only.
 */
teamRouter.post("/mentorships", accountLimiter, requireOwner, async (req, res) => {
  const parsed = pairSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "invalid_input" });
    return;
  }
  const result = await pairMentor({ teamShopId: req.shop!.id, ...parsed.data });
  if (result.ok) {
    res.status(201).json({ ok: true, id: result.id });
    return;
  }
  const status = result.error === "not_found" ? 404 : result.error === "already_paired" ? 409 : 400;
  res.status(status).json({ error: result.error });
});

/** POST /api/team/mentorships/:id/end - end a pairing on this team. Owner-only. */
teamRouter.post("/mentorships/:id/end", accountLimiter, requireOwner, async (req, res) => {
  const { count } = await runAsOwner((tx) =>
    tx.teamMentorship.updateMany({
      where: { id: req.params.id, teamShopId: req.shop!.id, status: "ACTIVE" },
      data: { status: "ENDED", endedAt: new Date(), ...NOTHING_SHARED },
    }),
  );
  if (count === 0) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  res.json({ ok: true });
});

/** POST /api/team/links/:id/approve - let a business that asked onto the team. */
teamRouter.post("/links/:id/approve", accountLimiter, requireOwner, async (req, res) => {
  const shop = req.shop!;
  const approved = await runAsOwner(async (tx) => {
    // Only a link to THIS shop, and only while it is still waiting: a double
    // tap, or a request withdrawn a moment ago, matches nothing.
    const { count } = await tx.teamLink.updateMany({
      where: { id: req.params.id, teamShopId: shop.id, status: "PENDING" },
      data: { status: "ACTIVE", approvedAt: new Date() },
    });
    if (count === 0) return null;
    await recordTeamEvent(tx, { id: req.params.id!, teamShopId: shop.id }, "approved");
    return tx.teamLink.findUnique({
      where: { id: req.params.id },
      select: { memberShop: { select: { name: true, owner: { select: { email: true } } } } },
    });
  });
  if (!approved) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  if (emailEnabled()) {
    try {
      await sendEmail({
        to: approved.memberShop.owner.email,
        subject: `You're on ${shop.name}'s team`,
        text: [
          `${shop.name} approved ${approved.memberShop.name} for their team on ${APP_NAME}.`,
          "",
          // Not "they see nothing": a barber can turn sharing on while waiting.
          "Your clients, bookings and payments stay yours. They see only what you choose to share - check or change it here:",
          `${env.APP_BASE_URL}/dashboard/teams`,
        ].join("\n"),
      });
    } catch (err) {
      logger.warn({ err, teamShopId: shop.id }, "team approval email failed");
    }
  }
  res.json({ ok: true });
});

/**
 * POST /api/team/links/:id/end - decline a request, or take someone off the
 * team. Their business is untouched; their share switches go back to off,
 * and booth rent stops at the next period boundary (what's owed stays).
 */
teamRouter.post("/links/:id/end", accountLimiter, requireOwner, async (req, res) => {
  const shop = req.shop!;
  const count = await runAsOwner(async (tx) => {
    // Read first: declining a request and removing a member are different
    // lines in the feed.
    const was = await tx.teamLink.findFirst({
      where: { id: req.params.id, teamShopId: shop.id, status: { in: ["PENDING", "ACTIVE"] } },
      select: { id: true, status: true, teamShopId: true },
    });
    if (!was) return 0;
    const { count } = await tx.teamLink.updateMany({
      where: { id: was.id, status: was.status },
      data: { status: "ENDED", endedAt: new Date(), ...LINK_NOTHING_SHARED },
    });
    if (count > 0) {
      await recordTeamEvent(tx, was, was.status === "ACTIVE" ? "removed" : "declined");
      await stopRentOnLeave(tx, req.params.id!, shop.timezone, req.userId!);
      // Off the team: every mentor pairing they were in ends with it.
      await endMentorshipsForLink(tx, was.id);
      // ...and so does a student business that was not licensed yet.
      await endStudentOnLeave(tx, was.id);
    }
    return count;
  });
  if (count === 0) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  res.json({ ok: true });
});

// ---- STUDENT BUSINESSES: a school's free, private accounts for its students
// (services/studentBusiness.ts has the rules).

const studentSchema = z.object({ action: z.enum(STUDENT_ACTIONS) }).strict();

/**
 * POST /api/team/links/:id/student - the school's owner makes a member a
 * student business ("enroll"), confirms their licence ("license"), or takes
 * the student business back off ("unenroll").
 */
teamRouter.post("/links/:id/student", accountLimiter, requireOwner, async (req, res) => {
  const shop = req.shop!;
  const parsed = studentSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid_input" });
    return;
  }
  const { action } = parsed.data;
  const result = await runAsOwner((tx) =>
    changeStudent(tx, { teamShopId: shop.id, linkId: req.params.id!, action }),
  );
  if (!result.ok) {
    res.status(result.error === "not_found" ? 404 : 409).json({ error: result.error });
    return;
  }
  // The student hears what changed for them. A failed send never undoes it:
  // their dashboard says the same thing.
  if (emailEnabled()) {
    const until = result.freeUntil?.toLocaleDateString("en-US", {
      month: "long",
      day: "numeric",
      year: "numeric",
      timeZone: shop.timezone,
    });
    const mail =
      action === "enroll"
        ? {
            subject: `${result.member.name} is now a free student business`,
            text: [
              `${shop.name} made ${result.member.name} a student business on ${APP_NAME}.`,
              "",
              "It's free while you're a student there. Set up your services, prices, hours and your page - everything is yours to build.",
              "",
              `Your page stays private until ${shop.name} confirms you're licensed. Then you open it with one switch.`,
              `${env.APP_BASE_URL}/dashboard`,
            ],
          }
        : action === "license"
          ? {
              subject: `You're licensed - ${result.member.name} can open`,
              text: [
                `${shop.name} confirmed your license. Congratulations.`,
                "",
                `Your page is yours to open: Site, then switch it to Live.`,
                `${env.APP_BASE_URL}/dashboard/site`,
                "",
                `Premium is free until ${until}. You'll hear from us before it ends, and you pick a plan only if you want to keep going.`,
              ],
            }
          : {
              subject: `${result.member.name} is no longer a student business`,
              text: [
                `${shop.name} took the student business off ${result.member.name} on ${APP_NAME}.`,
                "",
                "Nothing you built changed, and your page is yours to switch on. The free student access has ended, so you may be asked to pick a plan.",
                `${env.APP_BASE_URL}/dashboard/billing`,
              ],
            };
    try {
      await sendEmail({ to: result.member.ownerEmail, subject: mail.subject, text: mail.text.join("\n") });
    } catch (err) {
      logger.warn({ err, teamShopId: shop.id, action }, "student business email failed");
    }
  }
  res.json({ ok: true, freeUntil: result.freeUntil?.toISOString() ?? null });
});

// ---- BOOTH RENT: a manual tracker (services/boothRent.ts has the rules).

/** An ACTIVE member of THIS shop's team - the only kind rent can start or change for. */
function activeMember(tx: Prisma.TransactionClient, shopId: string, linkId: string) {
  return tx.teamLink.findFirst({
    where: { id: linkId, teamShopId: shopId, status: "ACTIVE" },
    select: { id: true },
  });
}

/**
 * A rental of THIS shop's team that can be SETTLED: an active member, or one
 * who left (or is asking to come back) with rent already recorded. Settling -
 * recording a late payment, voiding a mistake - never starts rent again,
 * never changes who is on the team, and returns only the rent.
 */
function rentalToSettle(tx: Prisma.TransactionClient, shopId: string, linkId: string) {
  return tx.teamLink.findFirst({
    where: { id: linkId, teamShopId: shopId, OR: [{ status: "ACTIVE" }, HAS_RENT_RECORDS] },
    select: { id: true },
  });
}

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** A real calendar day as a UTC midnight, or null. */
function parseDay(s: string): Date | null {
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s ? null : d;
}

const rentSchema = z
  .object({
    // Null stops rent.
    amountCents: z.number().int().min(1).max(10_000_000).nullable(),
    period: z.enum(["WEEKLY", "MONTHLY"]).optional(),
    // Only used when no rent is in effect yet; a change always waits for the
    // next period.
    startsOn: day.optional(),
  })
  .strict()
  .refine((v) => v.amountCents === null || v.period !== undefined);

/** PUT /api/team/links/:id/rent - start, change or stop a member's rent. */
teamRouter.put("/links/:id/rent", accountLimiter, requireOwner, async (req, res) => {
  const parsed = rentSchema.safeParse(req.body ?? {});
  const startsOn = parsed.success && parsed.data.startsOn ? parseDay(parsed.data.startsOn) : null;
  if (!parsed.success || (parsed.data.startsOn && !startsOn)) {
    res.status(400).json({ error: "invalid_input" });
    return;
  }
  const shop = req.shop!;
  const result = await runAsOwner(async (tx) => {
    const link = await activeMember(tx, shop.id, req.params.id!);
    if (!link) return null;
    const set = await setRent(
      tx,
      {
        linkId: link.id,
        amountCents: parsed.data.amountCents,
        period: parsed.data.period ?? null,
        startsOn,
        userId: req.userId!,
      },
      shop.timezone,
    );
    return set.ok ? { ok: true as const, rent: await rentSummary(tx, link.id, shop.timezone) } : set;
  });
  if (!result) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  if (!result.ok) {
    res.status(400).json({ error: result.error });
    return;
  }
  res.json(result);
});

const paymentSchema = z
  .object({
    amountCents: z.number().int().min(1).max(10_000_000),
    date: day,
    method: z.enum(PAYMENT_METHODS),
    note: z.string().trim().max(200).optional(),
    // The form's one-time id: a retried submit records one payment.
    clientRef: z.string().min(8).max(64),
  })
  .strict();

/**
 * POST /api/team/links/:id/rent/payments - record rent the owner received,
 * including a late payment from a member who has left (rentalToSettle).
 */
teamRouter.post("/links/:id/rent/payments", accountLimiter, requireOwner, async (req, res) => {
  const parsed = paymentSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "invalid_input" });
    return;
  }
  const shop = req.shop!;
  const paidOn = parseDay(parsed.data.date);
  // A real day, and not one that hasn't happened yet in the shop.
  if (!paidOn || paidOn > shopLocalDay(new Date(), shop.timezone)) {
    res.status(400).json({ error: "invalid_date" });
    return;
  }
  const rent = await runAsOwner(async (tx) => {
    const link = await rentalToSettle(tx, shop.id, req.params.id!);
    if (!link) return null;
    await tx.boothRentPayment.createMany({
      data: [
        {
          linkId: link.id,
          amountCents: parsed.data.amountCents,
          paidOn,
          method: parsed.data.method,
          note: parsed.data.note || null,
          recordedById: req.userId!,
          clientRef: parsed.data.clientRef,
        },
      ],
      skipDuplicates: true, // same clientRef = the same payment, sent again
    });
    return rentSummary(tx, link.id, shop.timezone);
  });
  if (!rent) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  res.status(201).json({ ok: true, rent });
});

/**
 * POST /api/team/links/:id/rent/payments/:paymentId/void - a payment recorded
 * by mistake stops counting. It stays in the history, marked void; voiding
 * twice is a no-op.
 */
teamRouter.post("/links/:id/rent/payments/:paymentId/void", accountLimiter, requireOwner, async (req, res) => {
  const shop = req.shop!;
  const rent = await runAsOwner(async (tx) => {
    const link = await rentalToSettle(tx, shop.id, req.params.id!);
    if (!link) return null;
    const payment = await tx.boothRentPayment.findFirst({
      where: { id: req.params.paymentId, linkId: link.id },
      select: { id: true },
    });
    if (!payment) return null;
    await tx.boothRentPayment.updateMany({
      where: { id: payment.id, voidedAt: null },
      data: { voidedAt: new Date(), voidedById: req.userId! },
    });
    return rentSummary(tx, link.id, shop.timezone);
  });
  if (!rent) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  res.json({ ok: true, rent });
});

/**
 * POST /api/team/links/:id/rent/rates/:rateId/void - undo the latest rent
 * entry made by mistake (a wrong amount or start date). It stays in the
 * history, marked void; the periods it covered go back to the entry before.
 */
teamRouter.post("/links/:id/rent/rates/:rateId/void", accountLimiter, requireOwner, async (req, res) => {
  const shop = req.shop!;
  const result = await runAsOwner(async (tx) => {
    const link = await rentalToSettle(tx, shop.id, req.params.id!);
    if (!link) return { ok: false as const, error: "not_found" as const };
    const voided = await voidRate(tx, link.id, req.params.rateId!, req.userId!);
    return voided.ok ? { ok: true as const, rent: await rentSummary(tx, link.id, shop.timezone) } : voided;
  });
  if (!result.ok) {
    res.status(result.error === "not_found" ? 404 : 409).json({ error: result.error });
    return;
  }
  res.json(result);
});

/** GET /api/team/links/:id/rent - one member's rent: summary, payments, rate history. */
teamRouter.get("/links/:id/rent", requireOwner, async (req, res) => {
  const shop = req.shop!;
  const result = await runAsOwner(async (tx) => {
    const link = await tx.teamLink.findFirst({
      where: { id: req.params.id, teamShopId: shop.id },
      select: { id: true },
    });
    if (!link) return null;
    return {
      summary: await rentSummary(tx, link.id, shop.timezone),
      payments: await rentPayments(tx, link.id),
      rates: await rateHistory(tx, link.id),
    };
  });
  if (!result) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  res.json(result);
});
