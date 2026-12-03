import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@chairback/db";
import { randomToken } from "@chairback/config";
import { GRADUATE_FREE_DAYS } from "@chairback/config/studentBusiness";
import { createApp } from "../app.js";
import { hasActiveAccess } from "../billing/stripe.js";
import { __setSendEmailForTests } from "../messaging/email.js";

/**
 * STUDENT BUSINESS ACCOUNTS - a school's free, private accounts for students.
 *
 * What has to be true for a school to hand these out:
 *  - only a business an OPERATOR marked a school can do any of it;
 *  - an enrolled student is free however long the course runs, and their
 *    public page cannot be turned on by anyone but the school licensing them;
 *  - licensing opens the page to the graduate and starts their free months;
 *  - a business that already pays, or is already free, is never touched;
 *  - leaving the team before a license ends the free access with it.
 */
const app = createApp();
const password = "correct horse battery staple";
const emails: string[] = [];
const sent: { to: string; subject: string }[] = [];
const tag = randomToken(6).toLowerCase();

async function signup(email: string, name: string): Promise<string> {
  emails.push(email);
  const res = await request(app)
    .post("/api/auth/signup")
    .send({ email, password, name, smsAttested: true, acceptTerms: true });
  expect(res.status).toBe(201);
  return (res.headers["set-cookie"] as unknown as string[])[0]!.split(";")[0]!;
}

async function createShop(cookie: string, name: string): Promise<string> {
  const res = await request(app).post("/api/shops").set("Cookie", cookie).send({ name, smsAttested: true });
  expect(res.status).toBe(201);
  return res.body.id as string;
}

/** A new business that asked to join `teamId` and was approved. Returns its link. */
async function member(
  ownerCookie: string,
  teamId: string,
  who: string,
): Promise<{ cookie: string; shopId: string; linkId: string }> {
  const cookie = await signup(`${who}-${tag}@test.chairback`, who);
  const shopId = await createShop(cookie, `${who} Studio ${tag}`);
  const join = await request(app).post("/api/teams/join").set("Cookie", cookie).send({ team: teamId });
  expect(join.status).toBeLessThan(300);
  const link = await prisma.teamLink.findFirstOrThrow({
    where: { teamShopId: teamId, memberShopId: shopId },
    select: { id: true },
  });
  const ok = await request(app).post(`/api/team/links/${link.id}/approve`).set("Cookie", ownerCookie);
  expect(ok.status).toBe(200);
  return { cookie, shopId, linkId: link.id };
}

const change = (cookie: string, linkId: string, action: string) =>
  request(app).post(`/api/team/links/${linkId}/student`).set("Cookie", cookie).send({ action });

const row = (id: string) =>
  prisma.shop.findUniqueOrThrow({
    where: { id },
    select: {
      compAccess: true,
      publicPageEnabled: true,
      studentStatus: true,
      studentSchoolShopId: true,
      studentLicensedAt: true,
      subscriptionStatus: true,
      trialEndsAt: true,
      trialReminderStage: true,
      stripeSubscriptionId: true,
      plan: true,
    },
  });

let adminCookie: string;
let schoolCookie: string;
let schoolId: string;
let shopCookie: string; // an ordinary team owner, not a school
let shopId: string;

beforeAll(async () => {
  __setSendEmailForTests(async (input) => {
    sent.push({ to: input.to, subject: input.subject });
    return { id: "TEST", status: "sent" as const };
  });
  adminCookie = await signup(`operator-${tag}@test.chairback`, "Operator");
  await createShop(adminCookie, `Operator ${tag}`);
  await prisma.user.update({ where: { email: `operator-${tag}@test.chairback` }, data: { isAdmin: true } });

  schoolCookie = await signup(`school-${tag}@test.chairback`, "School");
  schoolId = await createShop(schoolCookie, `Beauty Academy ${tag}`);
  shopCookie = await signup(`plainteam-${tag}@test.chairback`, "Plain");
  shopId = await createShop(shopCookie, `Plain Team ${tag}`);
});

afterAll(async () => {
  __setSendEmailForTests(undefined);
  // Members first: a student row points at its school.
  for (const email of [...emails].reverse()) {
    const user = await prisma.user.findUnique({ where: { email }, select: { id: true } });
    if (user) {
      await prisma.shop.deleteMany({ where: { ownerId: user.id } });
      await prisma.user.delete({ where: { id: user.id } });
    }
  }
  await prisma.$disconnect();
});

describe("who is a school", () => {
  it("is decided by an operator, never by the business itself", async () => {
    const self = await request(app)
      .post(`/api/admin-portal/shops/${schoolId}/school`)
      .set("Cookie", schoolCookie)
      .send({ schoolPartner: true });
    expect(self.status).toBe(404);
    expect((await prisma.shop.findUniqueOrThrow({ where: { id: schoolId } })).schoolPartner).toBe(false);

    const op = await request(app)
      .post(`/api/admin-portal/shops/${schoolId}/school`)
      .set("Cookie", adminCookie)
      .send({ schoolPartner: true });
    expect(op.status).toBe(200);
    expect((await prisma.shop.findUniqueOrThrow({ where: { id: schoolId } })).schoolPartner).toBe(true);

    const view = await request(app).get("/api/team/links").set("Cookie", schoolCookie);
    expect(view.body.school).toBe(true);
    expect(view.body.graduateFreeDays).toBe(GRADUATE_FREE_DAYS);
  });

  it("a team that is not a school cannot make student businesses", async () => {
    const m = await member(shopCookie, shopId, "notstudent");
    const res = await change(shopCookie, m.linkId, "enroll");
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("not_school");
    const after = await row(m.shopId);
    expect(after.studentStatus).toBeNull();
    expect(after.compAccess).toBe(false);
  });
});

describe("a student business, start to finish", () => {
  let s: { cookie: string; shopId: string; linkId: string };

  beforeAll(async () => {
    s = await member(schoolCookie, schoolId, "ava");
    // Their page was live and their first trial is long over.
    await prisma.shop.update({
      where: { id: s.shopId },
      data: { publicPageEnabled: true, trialEndsAt: new Date(Date.now() - 30 * 86_400_000), trialReminderStage: 2 },
    });
  });

  it("only the school's owner can enroll, and only its own member", async () => {
    expect((await change(s.cookie, s.linkId, "enroll")).status).not.toBe(200);
    expect((await change(shopCookie, s.linkId, "enroll")).status).toBe(404);
    expect((await change(schoolCookie, s.linkId, "graduate")).status).toBe(400);
    expect((await row(s.shopId)).studentStatus).toBeNull();
  });

  it("enrolling makes it free and hides the page", async () => {
    expect(hasActiveAccess(await prisma.shop.findUniqueOrThrow({ where: { id: s.shopId } }), { enabled: true })).toBe(false);
    const res = await change(schoolCookie, s.linkId, "enroll");
    expect(res.status).toBe(200);
    const after = await row(s.shopId);
    expect(after.studentStatus).toBe("enrolled");
    expect(after.studentSchoolShopId).toBe(schoolId);
    expect(after.compAccess).toBe(true);
    expect(after.publicPageEnabled).toBe(false);
    expect(hasActiveAccess(await prisma.shop.findUniqueOrThrow({ where: { id: s.shopId } }), { enabled: true })).toBe(true);
    expect(sent.some((m) => m.to === `ava-${tag}@test.chairback`)).toBe(true);

    const view = await request(app).get("/api/team/links").set("Cookie", schoolCookie);
    const mine = (view.body.active as { id: string; student: { status: string } | null }[]).find(
      (m) => m.id === s.linkId,
    );
    expect(mine?.student?.status).toBe("enrolled");
  });

  it("a second enroll changes nothing", async () => {
    const res = await change(schoolCookie, s.linkId, "enroll");
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("already_student");
  });

  it("the student cannot turn their own page on, and is told why", async () => {
    const me = await request(app).get("/api/shops/me").set("Cookie", s.cookie);
    expect(me.body.studentStatus).toBe("enrolled");
    const res = await request(app).patch("/api/shops/me").set("Cookie", s.cookie).send({ publicPageEnabled: true });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("student_page_locked");
    expect((await row(s.shopId)).publicPageEnabled).toBe(false);
    // Everything else about the page is still theirs to build.
    const bio = await request(app).patch("/api/shops/me").set("Cookie", s.cookie).send({ bio: "Student stylist" });
    expect(bio.status).toBe(200);
  });

  it("an operator's comp switch leaves an enrolled student alone", async () => {
    const res = await request(app)
      .post(`/api/admin-portal/shops/${s.shopId}/comp`)
      .set("Cookie", adminCookie)
      .send({ compAccess: false });
    expect(res.status).toBe(409);
    expect((await row(s.shopId)).compAccess).toBe(true);
  });

  it("licensing ends the lock and starts the free months", async () => {
    const before = Date.now();
    const res = await change(schoolCookie, s.linkId, "license");
    expect(res.status).toBe(200);
    const after = await row(s.shopId);
    expect(after.studentStatus).toBe("licensed");
    expect(after.studentLicensedAt).not.toBeNull();
    expect(after.compAccess).toBe(false);
    expect(after.trialReminderStage).toBe(0);
    const days = (after.trialEndsAt!.getTime() - before) / 86_400_000;
    expect(days).toBeGreaterThan(GRADUATE_FREE_DAYS - 0.01);
    expect(days).toBeLessThan(GRADUATE_FREE_DAYS + 0.01);
    expect(new Date(res.body.freeUntil).getTime()).toBe(after.trialEndsAt!.getTime());
    expect(hasActiveAccess(await prisma.shop.findUniqueOrThrow({ where: { id: s.shopId } }), { enabled: true })).toBe(true);
    // Opening the page is the graduate's own tap - and now it works.
    expect(after.publicPageEnabled).toBe(false);
    const open = await request(app).patch("/api/shops/me").set("Cookie", s.cookie).send({ publicPageEnabled: true });
    expect(open.status).toBe(200);
    expect((await row(s.shopId)).publicPageEnabled).toBe(true);
  });

  it("a graduate cannot be made a student again, licensed twice, or un-enrolled", async () => {
    const again = await change(schoolCookie, s.linkId, "enroll");
    expect(again.status).toBe(409);
    expect(again.body.error).toBe("already_licensed");
    expect((await change(schoolCookie, s.linkId, "license")).body.error).toBe("not_enrolled");
    expect((await change(schoolCookie, s.linkId, "unenroll")).body.error).toBe("not_enrolled");
    const after = await row(s.shopId);
    expect(after.studentStatus).toBe("licensed");
    expect(after.publicPageEnabled).toBe(true);
  });

  it("a graduate who leaves the team keeps their free months", async () => {
    const until = (await row(s.shopId)).trialEndsAt!.getTime();
    const end = await request(app).post(`/api/team/links/${s.linkId}/end`).set("Cookie", schoolCookie);
    expect(end.status).toBe(200);
    const after = await row(s.shopId);
    expect(after.studentStatus).toBe("licensed");
    expect(after.trialEndsAt!.getTime()).toBe(until);
  });
});

describe("what enrolling refuses", () => {
  it("a business that already pays", async () => {
    const m = await member(schoolCookie, schoolId, "payer");
    await prisma.shop.update({ where: { id: m.shopId }, data: { subscriptionStatus: "active" } });
    const res = await change(schoolCookie, m.linkId, "enroll");
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("already_subscribed");
    expect((await row(m.shopId)).compAccess).toBe(false);
  });

  it("a business ChairBack already made free - licensing would strip it", async () => {
    const m = await member(schoolCookie, schoolId, "comped");
    await prisma.shop.update({ where: { id: m.shopId }, data: { compAccess: true, publicPageEnabled: true } });
    const res = await change(schoolCookie, m.linkId, "enroll");
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("already_free");
    const after = await row(m.shopId);
    expect(after.studentStatus).toBeNull();
    expect(after.publicPageEnabled).toBe(true);
    expect(after.compAccess).toBe(true);
  });

  it("a request the school has not approved", async () => {
    const cookie = await signup(`pending-${tag}@test.chairback`, "Pending");
    const id = await createShop(cookie, `Pending Studio ${tag}`);
    await request(app).post("/api/teams/join").set("Cookie", cookie).send({ team: schoolId });
    const link = await prisma.teamLink.findFirstOrThrow({ where: { teamShopId: schoolId, memberShopId: id } });
    expect((await change(schoolCookie, link.id, "enroll")).status).toBe(404);
    expect((await row(id)).studentStatus).toBeNull();
  });
});

describe("a student business that ends before a license", () => {
  it("un-enrolling ends the free access and gives the page switch back", async () => {
    const m = await member(schoolCookie, schoolId, "dropped");
    expect((await change(schoolCookie, m.linkId, "enroll")).status).toBe(200);
    expect((await change(schoolCookie, m.linkId, "unenroll")).status).toBe(200);
    const after = await row(m.shopId);
    expect(after.studentStatus).toBeNull();
    expect(after.studentSchoolShopId).toBeNull();
    expect(after.compAccess).toBe(false);
    const open = await request(app).patch("/api/shops/me").set("Cookie", m.cookie).send({ publicPageEnabled: true });
    expect(open.status).toBe(200);
  });

  it("the student leaving the team ends it", async () => {
    const m = await member(schoolCookie, schoolId, "leaver");
    expect((await change(schoolCookie, m.linkId, "enroll")).status).toBe(200);
    const leave = await request(app).post(`/api/teams/${m.linkId}/leave`).set("Cookie", m.cookie);
    expect(leave.status).toBe(200);
    const after = await row(m.shopId);
    expect(after.studentStatus).toBeNull();
    expect(after.compAccess).toBe(false);
  });

  it("the school removing them ends it", async () => {
    const m = await member(schoolCookie, schoolId, "removed");
    expect((await change(schoolCookie, m.linkId, "enroll")).status).toBe(200);
    const end = await request(app).post(`/api/team/links/${m.linkId}/end`).set("Cookie", schoolCookie);
    expect(end.status).toBe(200);
    const after = await row(m.shopId);
    expect(after.studentStatus).toBeNull();
    expect(after.compAccess).toBe(false);
  });

  it("switching the school off stops new students but not the ones it has", async () => {
    const kept = await member(schoolCookie, schoolId, "kept");
    const late = await member(schoolCookie, schoolId, "late");
    expect((await change(schoolCookie, kept.linkId, "enroll")).status).toBe(200);
    const off = await request(app)
      .post(`/api/admin-portal/shops/${schoolId}/school`)
      .set("Cookie", adminCookie)
      .send({ schoolPartner: false });
    expect(off.status).toBe(200);
    expect((await change(schoolCookie, late.linkId, "enroll")).body.error).toBe("not_school");
    expect((await row(kept.shopId)).studentStatus).toBe("enrolled");
    // ...and the school can still license the student it already has.
    expect((await change(schoolCookie, kept.linkId, "license")).status).toBe(200);
  });
});
