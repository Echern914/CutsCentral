import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@chairback/db";
import { ACTIVE_SHOP_COOKIE_NAME, __resetEnvCacheForTests, randomToken } from "@chairback/config";
import { MENTORSHIP_TERMS_VERSION } from "@chairback/config/mentorship";
import { createApp } from "../app.js";
import { resolveMcpSeat } from "../mcp/seat.js";

/**
 * MENTORING (Eric, 2026-12-15): a mentor gets into a student's shop only after
 * BOTH accept, can change the shop like a manager, can NOT touch money,
 * billing or people, and is gone the moment the student removes them.
 */
const app = createApp();
const password = "correct horse battery staple";
const emails: string[] = [];

async function person(label: string, shopName: string): Promise<{ cookie: string; shopId: string; userId: string }> {
  const email = `${label}-${randomToken(6)}@test.chairback`.toLowerCase();
  emails.push(email);
  const res = await request(app)
    .post("/api/auth/signup")
    .send({ email, password, name: label, smsAttested: true, acceptTerms: true });
  expect(res.status).toBe(201);
  const cookie = (res.headers["set-cookie"] as unknown as string[])[0]!.split(";")[0]!;
  await request(app).post("/api/shops").set("Cookie", cookie).send({ name: shopName, smsAttested: true });
  const me = await request(app).get("/api/shops/me").set("Cookie", cookie);
  const user = await prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } });
  return { cookie, shopId: me.body.id as string, userId: user.id };
}

/** The mentor's cookie, acting inside `shopId` (the switcher's cookie). */
const inShop = (cookie: string, shopId: string) => `${cookie}; ${ACTIVE_SHOP_COOKIE_NAME}=${shopId}`;

const tokenOf = (url: string) => decodeURIComponent(/token=([^&]+)/.exec(url)![1]!);

let mentor: { cookie: string; shopId: string; userId: string };
let student: { cookie: string; shopId: string; userId: string };

async function acceptMentorTerms(cookie: string) {
  const res = await request(app).post("/api/mentorship/terms").set("Cookie", cookie).send({ termsVersion: MENTORSHIP_TERMS_VERSION });
  expect(res.status).toBe(200);
}

async function newLink(cookie: string): Promise<string> {
  const res = await request(app).post("/api/mentorship/invites").set("Cookie", cookie).send({});
  expect(res.status).toBe(201);
  return tokenOf(res.body.url as string);
}

async function studentAccepts(cookie: string, token: string) {
  return request(app).post("/api/mentorship/join").set("Cookie", cookie).send({ token, termsVersion: MENTORSHIP_TERMS_VERSION });
}

beforeAll(async () => {
  mentor = await person("Mentor", "Mentor Cuts");
  student = await person("Student", "Student Cuts");
});

afterAll(async () => {
  for (const email of emails) {
    const user = await prisma.user.findUnique({ where: { email }, select: { id: true } });
    if (user) {
      await prisma.shop.deleteMany({ where: { ownerId: user.id } });
      await prisma.user.delete({ where: { id: user.id } });
    }
  }
  await prisma.$disconnect();
});

describe("both sides accept", () => {
  it("🔴 a mentor cannot make a link before accepting the mentor terms", async () => {
    const fresh = await person("Fresh", "Fresh Cuts");
    const res = await request(app).post("/api/mentorship/invites").set("Cookie", fresh.cookie).send({});
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("terms_required");
  });

  it("refuses an accept of terms the screen didn't show (old version)", async () => {
    const res = await request(app).post("/api/mentorship/terms").set("Cookie", mentor.cookie).send({ termsVersion: "2000-01-01" });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("terms_changed");
  });

  it("the student reads who and what before accepting, then the mentor is in", async () => {
    await acceptMentorTerms(mentor.cookie);
    const token = await newLink(mentor.cookie);

    const preview = await request(app).get(`/api/mentorship/join?token=${encodeURIComponent(token)}`).set("Cookie", student.cookie);
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({ mentorName: "Mentor", shopName: "Student Cuts", canAccept: true, self: false });
    expect(preview.body.cannot.length).toBeGreaterThan(0);

    // Old terms on the student side are refused too.
    const stale = await request(app)
      .post("/api/mentorship/join")
      .set("Cookie", student.cookie)
      .send({ token, termsVersion: "2000-01-01" });
    expect(stale.status).toBe(409);

    const joined = await studentAccepts(student.cookie, token);
    expect(joined.status).toBe(201);

    const seat = await prisma.shopMember.findUniqueOrThrow({
      where: { shopId_userId: { shopId: student.shopId, userId: mentor.userId } },
      select: { role: true, mentorSince: true, mentorTermsVersion: true },
    });
    expect(seat).toMatchObject({ role: "MANAGER", mentorTermsVersion: MENTORSHIP_TERMS_VERSION });
    expect(seat.mentorSince).not.toBeNull();

    const mine = await request(app).get("/api/mentorship/me").set("Cookie", mentor.cookie);
    expect(mine.body.students).toEqual([expect.objectContaining({ shopId: student.shopId, name: "Student Cuts" })]);

    const me = await request(app).get("/api/auth/me").set("Cookie", mentor.cookie);
    expect(me.body.teams).toEqual([expect.objectContaining({ id: student.shopId, mentor: true })]);

    // 🔴 Single use: the same link can't let the mentor into a second shop.
    const other = await person("Other", "Other Cuts");
    const again = await studentAccepts(other.cookie, token);
    expect(again.status).toBe(410);
    expect(again.body.error).toBe("used");
  });

  it("a mentor can't accept their own link", async () => {
    const token = await newLink(mentor.cookie);
    const preview = await request(app).get(`/api/mentorship/join?token=${encodeURIComponent(token)}`).set("Cookie", mentor.cookie);
    expect(preview.body).toMatchObject({ self: true, canAccept: false });
    const res = await studentAccepts(mentor.cookie, token);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("self");
  });

  it("a revoked link lets nobody in", async () => {
    const res = await request(app).post("/api/mentorship/invites").set("Cookie", mentor.cookie).send({});
    await request(app).delete(`/api/mentorship/invites/${res.body.id}`).set("Cookie", mentor.cookie).expect(200);
    const other = await person("Late", "Late Cuts");
    const join = await studentAccepts(other.cookie, tokenOf(res.body.url));
    expect(join.status).toBe(410);
  });
});

describe("inside the student's shop", () => {
  it("the mentor acts as a manager: reads and ordinary changes work", async () => {
    const cookie = inShop(mentor.cookie, student.shopId);
    const me = await request(app).get("/api/auth/me").set("Cookie", cookie);
    expect(me.body.activeShopId).toBe(student.shopId);
    expect(me.body.shopRole).toBe("MANAGER");
    expect(me.body.shopMentor).toBe(true);

    const staff = await request(app).post("/api/booking/staff").set("Cookie", cookie).send({ name: "Sam" });
    expect(staff.status).toBe(201);
  });

  it.each([
    ["POST", "/api/checkout/appointments/x/charge-card", {}],
    ["POST", "/api/checkout/appointments/x/refund", {}],
    ["POST", "/api/booking/appointments/x/checkout", {}],
    ["POST", "/api/booking/appointments/x/terminal-intent", {}],
    ["POST", "/api/acuity/oauth/disconnect", {}],
    ["POST", "/api/booking/appointments/x/no-show", {}],
    ["POST", "/api/booking/appointments/x/deposit-refund", {}],
    ["POST", "/api/booking/appointments/x/cancel", { lateCancelFee: true }],
    ["PATCH", "/api/payments/tips", {}],
    ["POST", "/api/payments/connect/dashboard", {}],
    ["POST", "/api/team/invites", { email: "x@test.chairback", role: "BARBER" }],
  ])("🔴 %s %s is refused to the mentor", async (method, path, body) => {
    const cookie = inShop(mentor.cookie, student.shopId);
    // Checkout is on for every shop in production; its own switch would
    // otherwise answer 404 before the shop - and the wall - is reached.
    const before = process.env.SERVICE_CHECKOUT_ENABLED;
    process.env.SERVICE_CHECKOUT_ENABLED = "true";
    __resetEnvCacheForTests();
    try {
      const res = await request(app)[method.toLowerCase() as "post" | "patch"](path).set("Cookie", cookie).send(body);
      expect(res.status).toBe(403);
      expect(res.body.error).toBe("mentor_blocked");
    } finally {
      if (before === undefined) delete process.env.SERVICE_CHECKOUT_ENABLED;
      else process.env.SERVICE_CHECKOUT_ENABLED = before;
      __resetEnvCacheForTests();
    }
  });

  it("an ordinary cancel is calendar work and is NOT walled (it reaches the route)", async () => {
    const cookie = inShop(mentor.cookie, student.shopId);
    const res = await request(app).post("/api/booking/appointments/nope/cancel").set("Cookie", cookie).send({});
    expect(res.body.error).not.toBe("mentor_blocked");
  });

  it("the same calls from the student (the owner) are not walled", async () => {
    const res = await request(app).patch("/api/payments/tips").set("Cookie", student.cookie).send({});
    expect(res.body.error).not.toBe("mentor_blocked");
  });

  it("the mentor can't make links or see mentors from inside the student's shop", async () => {
    const cookie = inShop(mentor.cookie, student.shopId);
    expect((await request(app).post("/api/mentorship/invites").set("Cookie", cookie).send({})).status).toBe(403);
    expect((await request(app).get("/api/mentorship/mentors").set("Cookie", cookie)).status).toBe(403);
  });

  it("🔒 the mentor seat never reaches the assistant connector", async () => {
    expect(await resolveMcpSeat(mentor.userId, student.shopId)).toBeNull();
  });

  it("the mentor is not on the student's Team page and can't be edited there", async () => {
    const team = await request(app).get("/api/team").set("Cookie", student.cookie);
    const ids = (team.body.members as { user: { id: string } }[]).map((m) => m.user.id);
    expect(ids).not.toContain(mentor.userId);
    const seat = await prisma.shopMember.findUniqueOrThrow({
      where: { shopId_userId: { shopId: student.shopId, userId: mentor.userId } },
      select: { id: true },
    });
    const patch = await request(app).patch(`/api/team/members/${seat.id}`).set("Cookie", student.cookie).send({ role: "BARBER" });
    expect(patch.status).toBe(404);
  });
});

describe("the student stays in control", () => {
  it("🔴 removing the mentor ends their access on the very next request", async () => {
    const list = await request(app).get("/api/mentorship/mentors").set("Cookie", student.cookie);
    expect(list.body.mentors).toEqual([expect.objectContaining({ name: "Mentor" })]);
    const id = list.body.mentors[0].id as string;

    await request(app).delete(`/api/mentorship/mentors/${id}`).set("Cookie", student.cookie).expect(200);

    // The switcher cookie still names the student's shop - it is only a hint.
    const me = await request(app).get("/api/auth/me").set("Cookie", inShop(mentor.cookie, student.shopId));
    expect(me.body.activeShopId).toBe(mentor.shopId);
    const write = await request(app)
      .post("/api/booking/staff")
      .set("Cookie", inShop(mentor.cookie, student.shopId))
      .send({ name: "Not in the student's shop" });
    const landed = await prisma.staff.findFirst({ where: { id: write.body.id as string }, select: { shopId: true } });
    expect(landed?.shopId).not.toBe(student.shopId);
  });

  it("the mentor can also step away themselves", async () => {
    const s2 = await person("Student2", "Second Cuts");
    expect((await studentAccepts(s2.cookie, await newLink(mentor.cookie))).status).toBe(201);
    await request(app).delete(`/api/mentorship/students/${s2.shopId}`).set("Cookie", mentor.cookie).expect(200);
    const seat = await prisma.shopMember.findFirst({ where: { shopId: s2.shopId, userId: mentor.userId } });
    expect(seat).toBeNull();
  });

  it("a team seat is never turned into a mentor seat", async () => {
    const s3 = await person("Student3", "Third Cuts");
    await prisma.shopMember.create({ data: { shopId: s3.shopId, userId: mentor.userId, role: "BARBER" } });
    const res = await studentAccepts(s3.cookie, await newLink(mentor.cookie));
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("already_on_shop");
    const seat = await prisma.shopMember.findFirstOrThrow({ where: { shopId: s3.shopId, userId: mentor.userId } });
    expect(seat.mentorSince).toBeNull();
  });
});
