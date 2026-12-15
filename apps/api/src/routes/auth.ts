import { Router } from "express";
import { z } from "zod";
import {
  apiEnv,
  ACTIVE_SHOP_COOKIE_NAME,
  serviceNounForShop,
  vocabularyForShop,
  WHATS_NEW,
  TERMS_VERSION,
  termsAcceptanceRequired,
} from "@chairback/config";
import { prisma, Prisma } from "@chairback/db";
import { signOutEverywhere } from "../services/userDevice.js";
import { hashPassword, verifyPassword } from "../auth/password.js";
import {
  SESSION_COOKIE_NAME,
  clearSessionCookie,
  sessionFromToken,
  setSessionCookie,
} from "../auth/session.js";
import {
  GOOGLE_STATE_COOKIE,
  buildGoogleAuthorizeUrl,
  createGoogleState,
  createHandoffCode,
  exchangeGoogleCode,
  googleConfigured,
  verifyGoogleState,
  verifyHandoffCode,
} from "../auth/google.js";
import {
  NativeAuthError,
  appleNativeEnabled,
  googleNativeEnabled,
  linkProviderToUser,
  signInWithProfile,
  verifyApple,
  verifyGoogle,
} from "../auth/native.js";
import { requireUser, resolveShopAccess } from "../middleware/auth.js";
import { effectiveSeatRole } from "../auth/roles.js";
import { accountLimiter, authLimiter } from "../middleware/rateLimit.js";
import { billingEnabled, stripeClient } from "../billing/stripe.js";
import { logger } from "../logger.js";

const env = apiEnv();
export const authRouter: Router = Router();

// Acquisition attribution captured on landing (see apps/web/src/middleware.ts),
// forwarded from the signup action. A bounded, string-only map of known
// marketing params + landingPath; unknown keys are dropped and values capped so
// a crafted cookie can't bloat the row. All optional - a signup with no
// attribution simply omits it.
const attributionSchema = z
  .object({
    utm_source: z.string().max(200).optional(),
    utm_medium: z.string().max(200).optional(),
    utm_campaign: z.string().max(200).optional(),
    utm_term: z.string().max(200).optional(),
    utm_content: z.string().max(200).optional(),
    gclid: z.string().max(200).optional(),
    fbclid: z.string().max(200).optional(),
    ref: z.string().max(200).optional(),
    landingPath: z.string().max(200).optional(),
  })
  .strip(); // drop any unknown keys rather than reject the whole signup

const signupSchema = z
  .object({
    email: z.string().email(),
    password: z.string().min(8).max(200),
    name: z.string().min(1).max(120),
    // SMS attestation: must be literally true. The barber affirms they'll only
    // add/text consented clients and are authorized to send on their behalf.
    smsAttested: z.literal(true),
    // The Terms + Privacy clickwrap. Optional in the SHAPE so a missing tick
    // gets its own answer (terms_required) instead of a generic invalid_input;
    // anything but `true` is refused below.
    acceptTerms: z.boolean().optional(),
    // Optional marketing attribution + the referral code (persisted separately).
    acquisition: attributionSchema.optional(),
    referralCode: z.string().max(200).optional(),
  })
  .strict();

/**
 * Normalize attribution into the User create fields. An empty acquisition blob
 * becomes null (nothing to store); the referral code is stored on its own
 * indexed column. Shared by the password + Google signup paths.
 */
function attributionData(input: {
  acquisition?: Record<string, string | undefined>;
  referralCode?: string;
}): { acquisition?: Prisma.InputJsonValue; referralCode?: string } {
  const clean = Object.fromEntries(
    Object.entries(input.acquisition ?? {}).filter(([, v]) => v != null && v !== ""),
  );
  return {
    ...(Object.keys(clean).length > 0 ? { acquisition: clean } : {}),
    ...(input.referralCode ? { referralCode: input.referralCode } : {}),
  };
}

const loginSchema = z
  .object({
    email: z.string().email(),
    password: z.string().min(1).max(200),
  })
  .strict();

authRouter.post("/signup", authLimiter, async (req, res) => {
  const parsed = signupSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid_input", issues: parsed.error.issues });
    return;
  }
  // No account without the Terms + Privacy agreement on record. Checked before
  // anything is looked up or written, so a refusal creates nothing.
  if (parsed.data.acceptTerms !== true) {
    res.status(400).json({ error: "terms_required" });
    return;
  }
  const { email, password, name, acquisition, referralCode } = parsed.data;
  const normalizedEmail = email.trim().toLowerCase();

  const existing = await prisma.user.findUnique({ where: { email: normalizedEmail } });
  if (existing) {
    // 409 without leaking which field; generic message.
    res.status(409).json({ error: "email_taken" });
    return;
  }

  const passwordHash = await hashPassword(password);
  const now = new Date();
  const user = await prisma.user.create({
    data: {
      email: normalizedEmail,
      passwordHash,
      name: name.trim(),
      smsAttestedAt: now, // schema requires smsAttested === true to reach here
      // The clickwrap record, in the same write as the account itself.
      termsAcceptedAt: now,
      termsAcceptedVersion: TERMS_VERSION,
      ...attributionData({ acquisition, referralCode }),
    },
  });

  const token = setSessionCookie(res, user.id, user.tokenVersion);
  // token is also returned for native clients (Authorization: Bearer); web uses the cookie.
  res.status(201).json({ id: user.id, email: user.email, name: user.name, token });
});

authRouter.post("/login", authLimiter, async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid_input" });
    return;
  }
  const normalizedEmail = parsed.data.email.trim().toLowerCase();
  const user = await prisma.user.findUnique({ where: { email: normalizedEmail } });

  // Always run a verify to keep timing roughly constant (no user-enumeration).
  // A Google-only account has no passwordHash -> verify against the dummy hash so
  // the response is a generic 401 (and timing stays constant).
  const DUMMY_HASH =
    "$argon2id$v=19$m=65536,t=3,p=4$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const ok = await verifyPassword(
    user?.passwordHash ?? DUMMY_HASH,
    parsed.data.password,
  );

  if (!user || !user.passwordHash || !ok) {
    res.status(401).json({ error: "invalid_credentials" });
    return;
  }

  const token = setSessionCookie(res, user.id, user.tokenVersion);
  res.json({ id: user.id, email: user.email, name: user.name, token });
});

authRouter.post("/logout", async (req, res) => {
  // Server-side revocation, not just a cookie clear: session tokens are
  // stateless 30-day bearers (also handed to native clients), so bump
  // tokenVersion to kill every copy. Only when the presented token is
  // currently valid - an already-revoked token must not be able to keep
  // bumping the version and lock the real user out of live sessions.
  const cookie = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const authHeader = req.header("Authorization");
  const bearer = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : undefined;
  const payload = sessionFromToken(cookie) ?? sessionFromToken(bearer);
  // Read-only demo sessions share ONE account (the demo tenant's owner): a
  // version bump here would revoke every other prospect's live demo session.
  // Their logout is just a cookie clear.
  if (payload && payload.demo !== true) {
    const user = await prisma.user.findUnique({
      where: { id: payload.userId },
      select: { tokenVersion: true },
    });
    if (user && (payload.v ?? 0) === user.tokenVersion) {
      // Signing out revokes every session, so no device should keep getting
      // this user's booking alerts, with clients' names in them - a shared
      // front-desk phone did. The app's Sign out is a client-side navigation
      // that never reaches the native layer, so this is the one place that
      // sees it. A device registers again as soon as someone signs in on it
      // (apps/mobile/app/barber.tsx). One transaction with the version bump,
      // so a registration racing it can't put the device back.
      await signOutEverywhere(payload.userId);
    }
  }
  clearSessionCookie(res);
  res.json({ ok: true });
});

authRouter.get("/me", requireUser, async (req, res) => {
  const user = await prisma.user.findUnique({
    where: { id: req.userId },
    select: {
      id: true,
      email: true,
      name: true,
      avatarUrl: true,
      isAdmin: true,
      welcomeSeenAt: true,
      smsAttestedAt: true,
      // "What's new" in the bell: the last entry seen, and when the account
      // began (a new account is not greeted with the whole history).
      whatsNewSeenId: true,
      createdAt: true,
      theme: true,
      // Exposed only as the hasPassword boolean below - lets the account card
      // say "Set a password" instead of asking a social-only (Apple/Google)
      // account for a current password it doesn't have.
      passwordHash: true,
      // Exposed only as hasGoogle/hasApple booleans - the account page shows
      // which sign-in methods are connected, never the provider subs.
      googleId: true,
      appleId: true,
    },
  });
  if (!user) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }
  // Owned shops + the currently active one, so the dashboard can render a shop
  // switcher for a multi-shop manager (single-shop owners get a 1-item list).
  const shops = await prisma.shop.findMany({
    where: { ownerId: req.userId },
    orderBy: { createdAt: "asc" },
    select: { id: true, name: true },
  });
  // Teams: seats in shops this person does NOT own. Without these the switcher
  // offered only owned shops, so a barber with their own business who joined a
  // team had no way to reach it.
  const seats = await prisma.shopMember.findMany({
    where: { userId: req.userId, shop: { ownerId: { not: req.userId } } },
    orderBy: { createdAt: "asc" },
    select: { role: true, mentorSince: true, shop: { select: { id: true, name: true } } },
  });
  const teams = seats.map((s) => ({
    id: s.shop.id,
    name: s.shop.name,
    role: effectiveSeatRole(s.role, false),
    // A student's shop this person mentors: the switcher labels it "Student".
    // Present only when true, so every other seat's entry is unchanged.
    ...(s.mentorSince !== null ? { mentor: true as const } : {}),
  }));
  // Resolve the ACTIVE shop exactly as requireShop does, so the switcher
  // highlights the shop every other route acts on.
  const access = await resolveShopAccess(
    req.userId!,
    req.cookies?.[ACTIVE_SHOP_COOKIE_NAME] as string | undefined,
  );
  const activeShop = access?.shop ?? null;
  const { welcomeSeenAt, passwordHash, googleId, appleId, whatsNewSeenId, createdAt, smsAttestedAt, ...rest } = user;
  // Whether the ACTIVE shop has rewards on - the dashboard chrome hides every
  // rewards surface (nav tab etc.) for a rewards-off shop. industry/serviceNoun
  // ride the same read so /me can hand the dashboard its resolved visit-noun.
  const activeShopRewards = activeShop
    ? await prisma.shop.findUnique({
        where: { id: activeShop.id },
        select: {
          rewardsEnabled: true,
          industry: true,
          serviceNoun: true,
          businessTypeSelectedAt: true,
        },
      })
    : null;
  res.json({
    ...rest,
    welcomeSeen: welcomeSeenAt !== null,
    // Already agreed to the texting terms (at signup): setup does not ask again.
    smsAttested: smsAttestedAt !== null,
    whatsNew: { seenId: whatsNewSeenId, accountCreatedAt: createdAt.toISOString() },
    hasPassword: passwordHash !== null,
    hasGoogle: googleId !== null,
    hasApple: appleId !== null,
    shops,
    teams,
    activeShopId: activeShop?.id ?? null,
    // The signed-in user's role in the ACTIVE shop, and the chair their seat
    // works. The web chrome branches on these: a BARBER gets the own-chair
    // dashboard and a reduced nav, never the manager surfaces. Null role = no
    // shop at all (pre-onboarding), which the dashboard already redirects on.
    shopRole: access?.role ?? null,
    // Acting in a student's shop as their mentor: the dashboard shows the
    // mentor banner and hides what auth/mentorGate.ts refuses.
    shopMentor: access?.mentor ?? false,
    staffId: access?.staffId ?? null,
    // Members see the shop they work in; owners see the ones they own. Without
    // this a barber's chrome had no shop name to render at all.
    activeShopName: activeShop?.name ?? null,
    rewardsEnabled: activeShopRewards?.rewardsEnabled ?? false,
    // The affiliate program's master flag, so the dashboard chrome can hide
    // the Affiliates tab while the program is dark (its page would 404).
    affiliateProgramEnabled: apiEnv().AFFILIATE_PROGRAM_ENABLED,
    // The ACTIVE shop's singular visit-noun ("cut"/"twist"), custom-first with
    // the industry fallback resolved HERE so the web never re-derives it.
    serviceNoun: activeShopRewards ? serviceNounForShop(activeShopRewards) : "visit",
    // The ACTIVE shop's business type, fully resolved server-side for the same
    // reason: one resolver, and the web never re-derives vocabulary.
    //   selected=false => nobody has chosen yet, so `vocabulary` is the NEUTRAL
    //   set and the dashboard offers a one-time picker. `id` is still reported so
    //   that picker can pre-highlight the stored guess without SPEAKING as if it
    //   were an answer.
    businessType: activeShopRewards
      ? {
          id: activeShopRewards.industry,
          selected: activeShopRewards.businessTypeSelectedAt !== null,
          vocabulary: vocabularyForShop(activeShopRewards),
        }
      : null,
    // Read-only demo session (the public dashboard tour) — the web chrome
    // shows the demo banner + signup CTA and hides account-level actions.
    demo: req.demoSession === true,
  });
});

// Mark the first-run welcome tour as seen so it stops auto-opening. Idempotent:
// updateMany on the still-null row stamps it once; replays from the account card
// don't call this (they pass it the flag), so the timestamp reflects first sight.
authRouter.post("/welcome-seen", requireUser, async (req, res) => {
  await prisma.user.updateMany({
    where: { id: req.userId, welcomeSeenAt: null },
    data: { welcomeSeenAt: new Date() },
  });
  res.json({ ok: true });
});

// "What's new" was opened: remember the newest entry this person has now seen,
// so the bell stops marking it new - on every device, since it is stored here.
// Only an id the changelog actually contains is accepted (a stale or invented
// one would make the bell count the wrong things), and it only ever moves
// FORWARD: a tab left open on an older deploy cannot un-see newer entries.
const whatsNewSeenSchema = z.object({ id: z.string().min(1).max(120) });
authRouter.post("/whats-new-seen", requireUser, async (req, res) => {
  const parsed = whatsNewSeenSchema.safeParse(req.body);
  const at = parsed.success ? WHATS_NEW.findIndex((e) => e.id === parsed.data.id) : -1;
  if (!parsed.success || at < 0) {
    res.status(400).json({ error: "unknown_entry" });
    return;
  }
  const user = await prisma.user.findUnique({ where: { id: req.userId }, select: { whatsNewSeenId: true } });
  const current = user?.whatsNewSeenId ? WHATS_NEW.findIndex((e) => e.id === user.whatsNewSeenId) : -1;
  // Newest first: a SMALLER index is newer. Unknown current = accept.
  if (current < 0 || at < current) {
    await prisma.user.update({ where: { id: req.userId }, data: { whatsNewSeenId: parsed.data.id } });
  }
  res.json({ ok: true });
});

// Terms + Privacy agreement, for the dashboard's "Before you continue" screen.
//
// Its own read, NOT a field on /me: /me is the read every dashboard page
// waits on, and a column read there that the database does not have yet
// would take the whole dashboard down (the 2026-06-24 appleId outage). Here a
// failure costs the gate only, and the web shows the dashboard when this read
// fails (a missed prompt is a nuisance; a barber locked out mid-day is harm).
//
// The API decides `required`, never the web: the version stamped by
// /accept-terms and the version compared against are then the same constant,
// so a web deploy ahead of the API cannot ask the same person forever.
authRouter.get("/terms", requireUser, async (req, res) => {
  // The read-only demo is one shared account and cannot write the answer.
  if (req.demoSession === true) {
    res.json({ currentVersion: TERMS_VERSION, acceptedVersion: null, acceptedAt: null, required: false });
    return;
  }
  const user = await prisma.user.findUnique({
    where: { id: req.userId },
    select: { termsAcceptedAt: true, termsAcceptedVersion: true },
  });
  if (!user) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }
  res.json({
    currentVersion: TERMS_VERSION,
    acceptedVersion: user.termsAcceptedVersion,
    acceptedAt: user.termsAcceptedAt?.toISOString() ?? null,
    required: termsAcceptanceRequired(user.termsAcceptedVersion),
  });
});

// "Agree and continue": stamp the current version. The body must carry the
// tick itself (`acceptTerms: true`), so a stray POST is not an agreement.
// Idempotent - agreeing again to the same version keeps the first timestamp.
// Demo sessions never reach here: requireUser refuses their writes.
const acceptTermsSchema = z.object({ acceptTerms: z.literal(true) }).strict();
authRouter.post("/accept-terms", accountLimiter, requireUser, async (req, res) => {
  const parsed = acceptTermsSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "terms_required" });
    return;
  }
  await prisma.user.updateMany({
    where: {
      id: req.userId,
      OR: [{ termsAcceptedVersion: null }, { termsAcceptedVersion: { not: TERMS_VERSION } }],
    },
    data: { termsAcceptedAt: new Date(), termsAcceptedVersion: TERMS_VERSION },
  });
  res.json({ ok: true, version: TERMS_VERSION });
});

// Update profile: display name and/or avatar. Both optional so the name form
// and the avatar picker can each PATCH just their own field; an empty body is
// rejected. avatarUrl is http(s)-only (it renders as an <img src> in the
// dashboard chrome) and "" / null clears it.
const patchMeSchema = z
  .object({
    name: z.string().min(1).max(120).optional(),
    avatarUrl: z
      .string()
      .max(500)
      .url()
      .refine((u) => /^https?:\/\//i.test(u), "Must be an http(s) URL")
      .nullish()
      .or(z.literal("")),
    // Dashboard appearance. An enum, not a free string - the web sets
    // data-theme from this value, so junk here would be a styling injection.
    theme: z.enum(["dark", "light"]).optional(),
  })
  .strict();

authRouter.patch("/me", accountLimiter, requireUser, async (req, res) => {
  const parsed = patchMeSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid_input" });
    return;
  }
  const data: { name?: string; avatarUrl?: string | null; theme?: string } = {};
  if (parsed.data.name !== undefined) data.name = parsed.data.name.trim();
  if (parsed.data.avatarUrl !== undefined) data.avatarUrl = parsed.data.avatarUrl || null;
  if (parsed.data.theme !== undefined) data.theme = parsed.data.theme;
  if (Object.keys(data).length === 0) {
    res.status(400).json({ error: "invalid_input" });
    return;
  }
  const user = await prisma.user.update({
    where: { id: req.userId },
    data,
    select: { id: true, email: true, name: true, avatarUrl: true },
  });
  res.json(user);
});

// Change password (requires the current password unless the account is Google-only).
authRouter.post("/change-password", accountLimiter, requireUser, async (req, res) => {
  const parsed = z
    .object({
      currentPassword: z.string().optional(),
      newPassword: z.string().min(8).max(200),
    })
    .strict()
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid_input" });
    return;
  }
  const user = await prisma.user.findUnique({ where: { id: req.userId } });
  if (!user) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }
  // If a password is already set, verify the current one first.
  if (user.passwordHash) {
    const ok = await verifyPassword(user.passwordHash, parsed.data.currentPassword ?? "");
    if (!ok) {
      res.status(403).json({ error: "wrong_password" });
      return;
    }
  }
  // Bump tokenVersion: every session issued before this moment (any device,
  // any leaked token) is revoked. Then mint a fresh cookie for THIS browser
  // so the user changing their password stays signed in. Pending email-change
  // tokens die in the same transaction: "change your password" is the
  // documented intruder-recovery step, and a live emailed token is a
  // session-INDEPENDENT way back in that a version bump alone can't revoke.
  const [updated] = await prisma.$transaction([
    prisma.user.update({
      where: { id: user.id },
      data: {
        passwordHash: await hashPassword(parsed.data.newPassword),
        tokenVersion: { increment: 1 },
      },
    }),
    prisma.emailChangeToken.deleteMany({ where: { userId: user.id, usedAt: null } }),
  ]);
  const token = setSessionCookie(res, updated.id, updated.tokenVersion);
  res.json({ ok: true, token });
});

// Danger zone: delete the ACCOUNT - the User row plus every shop it owns (each
// shop's clients/visits/punches/nudges cascade at the DB level, same as the
// delete-shop route). This is App Store guideline 5.1.1(v): an account that can
// be created in the app must be deletable in the app - deleting only the shop
// would leave the login identity (email + Apple/Google ids) behind. Requires
// the account email as a typed confirmation, mirroring delete-shop's typed name.
authRouter.delete("/me", accountLimiter, requireUser, async (req, res) => {
  const user = await prisma.user.findUnique({
    where: { id: req.userId },
    select: { id: true, email: true },
  });
  if (!user) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }
  const confirm = String(req.body?.confirm ?? "").trim().toLowerCase();
  if (confirm !== user.email.toLowerCase()) {
    res.status(400).json({ error: "confirm_mismatch" });
    return;
  }

  // Stop billing FIRST: the Stripe webhook that normally syncs subscription
  // state has no Shop row left to update after the delete, so an uncanceled
  // subscription would silently keep charging a deleted account. Best-effort -
  // a Stripe hiccup must not make the account undeletable; log and continue.
  if (billingEnabled()) {
    const billedShops = await prisma.shop.findMany({
      where: { ownerId: user.id, stripeSubscriptionId: { not: null } },
      select: { id: true, stripeSubscriptionId: true },
    });
    for (const shop of billedShops) {
      try {
        await stripeClient().subscriptions.cancel(shop.stripeSubscriptionId!);
      } catch (err) {
        logger.error(
          { err, shopId: shop.id },
          "account delete: subscription cancel failed",
        );
      }
    }
  }

  // Shops first (their FK to User has no cascade), then the user. One
  // transaction so a failure can't leave an orphaned half-deleted account.
  await prisma.$transaction([
    prisma.shop.deleteMany({ where: { ownerId: user.id } }),
    prisma.user.delete({ where: { id: user.id } }),
  ]);
  clearSessionCookie(res);
  res.json({ ok: true });
});

// Google sign-in

function nowSeconds() {
  return Math.floor(Date.now() / 1000);
}

// Tells the web app whether to show the Google button.
authRouter.get("/google/available", (_req, res) => {
  res.json({ available: googleConfigured() });
});

// Start: redirect to Google's consent screen with a signed CSRF state.
authRouter.get("/google/start", authLimiter, (_req, res) => {
  if (!googleConfigured()) {
    res.status(503).json({ error: "google_not_configured" });
    return;
  }
  const state = createGoogleState(nowSeconds());
  res.cookie(GOOGLE_STATE_COOKIE, state, {
    httpOnly: true,
    secure: env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 10 * 60 * 1000,
    path: "/",
  });
  res.redirect(buildGoogleAuthorizeUrl(state));
});

// Callback: validate state -> exchange code -> find-or-link user -> session -> web.
authRouter.get("/google/callback", authLimiter, async (req, res) => {
  const cookieState = req.cookies?.[GOOGLE_STATE_COOKIE] as string | undefined;
  const queryState = req.query.state as string | undefined;
  const code = req.query.code as string | undefined;

  if (!code || !queryState || queryState !== cookieState || !verifyGoogleState(cookieState, nowSeconds())) {
    res.redirect(`${env.APP_BASE_URL}/login?error=google_state`);
    return;
  }
  res.clearCookie(GOOGLE_STATE_COOKIE, { path: "/" });

  try {
    const profile = await exchangeGoogleCode(code);

    // 1) Existing Google user. 2) Existing email user -> link googleId.
    // 3) New user -> create (no password).
    // Steps 2 and 3 require a VERIFIED provider email: an unverified email
    // must never link into (take over) the account that owns that address,
    // nor squat it as a new account.
    let user = await prisma.user.findUnique({ where: { googleId: profile.sub } });
    if (!user) {
      if (!profile.emailVerified) {
        res.redirect(`${env.APP_BASE_URL}/login?error=google_email_unverified`);
        return;
      }
      const byEmail = await prisma.user.findUnique({ where: { email: profile.email } });
      if (byEmail) {
        user = await prisma.user.update({
          where: { id: byEmail.id },
          data: { googleId: profile.sub },
        });
      } else {
        // NOTE: no acquisition attribution on the Google path yet. The cb_attn
        // cookie lives on the WEB origin (Vercel); this callback runs on the API
        // origin (Railway), so the cookie isn't readable here. Capturing it would
        // mean threading attribution through the OAuth `state` round-trip - a
        // follow-up. Password signup (the majority) is attributed via the web
        // action. See apps/web/src/app/(auth)/actions.ts.
        user = await prisma.user.create({
          data: { email: profile.email, name: profile.name, googleId: profile.sub },
        });
      }
    }

    // The API (Railway) and web (Vercel) are DIFFERENT origins: a cookie set
    // here never reaches the web app, which used to bounce Google users back
    // to /login forever. Hand off via a 60s signed code instead; the web
    // exchanges it server-side and sets the cookie on its own origin.
    const handoff = createHandoffCode(user.id, nowSeconds());
    res.redirect(
      `${env.APP_BASE_URL}/auth/google/landing?code=${encodeURIComponent(handoff)}`,
    );
  } catch {
    res.redirect(`${env.APP_BASE_URL}/login?error=google_failed`);
  }
});

// Exchange a handoff code (from the Google callback redirect) for a session
// token. Called server-to-server by the web app, never by the browser.
authRouter.post("/google/exchange", authLimiter, async (req, res) => {
  const parsed = z.object({ code: z.string().min(1).max(1000) }).strict().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid_input" });
    return;
  }
  const userId = verifyHandoffCode(parsed.data.code, nowSeconds());
  if (!userId) {
    res.status(401).json({ error: "invalid_code" });
    return;
  }
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) {
    res.status(401).json({ error: "invalid_code" });
    return;
  }
  const token = setSessionCookie(res, user.id, user.tokenVersion);
  res.json({ token });
});

// Native iOS sign-in (the mobile app). The app obtains an identity token from
// Apple/Google's native SDK and POSTs it here; we verify it against the
// provider's public keys, find the barber (LOGIN-ONLY - no account creation,
// per App Store Guideline 3.1.1; sign-up is web-only), and return a session
// token the app stores as a bearer. Distinct from the web redirect flow above
// (which needs the cross-origin handoff dance). The token is returned in JSON;
// the cookie is also set, harmlessly, for parity with the other login routes.
authRouter.get("/native/available", (_req, res) => {
  res.json({ apple: appleNativeEnabled(), google: googleNativeEnabled() });
});

authRouter.post("/apple/native", authLimiter, async (req, res) => {
  const parsed = z
    .object({
      identityToken: z.string().min(1).max(5000),
      // Apple sends the name only on the FIRST authorization; the app forwards
      // it if present so we can set it on a freshly-created account.
      name: z.string().max(120).optional(),
    })
    .strict()
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid_input" });
    return;
  }
  try {
    const profile = await verifyApple(parsed.data.identityToken, parsed.data.name);
    const { token, tokenVersion, user } = await signInWithProfile("apple", profile);
    setSessionCookie(res, user.id, tokenVersion);
    res.json({ token, ...user });
  } catch (err) {
    if (err instanceof NativeAuthError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    throw err;
  }
});

authRouter.post("/google/native", authLimiter, async (req, res) => {
  const parsed = z
    .object({ idToken: z.string().min(1).max(5000) })
    .strict()
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid_input" });
    return;
  }
  try {
    const profile = await verifyGoogle(parsed.data.idToken);
    const { token, tokenVersion, user } = await signInWithProfile("google", profile);
    setSessionCookie(res, user.id, tokenVersion);
    res.json({ token, ...user });
  } catch (err) {
    if (err instanceof NativeAuthError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    throw err;
  }
});

// Attach an Apple/Google identity to the account you are ALREADY signed in as.
//
// The app calls these when /apple/native or /google/native answered
// account_not_found and the barber then signed in with their email and
// password: the provider email didn't match (Apple's "Hide My Email" relay
// address never can), but the session now proves who they are, so the id can be
// stamped and the next tap of that button just works.
//
// requireUser accepts the app's Authorization: Bearer as well as the cookie.
// accountLimiter (not authLimiter) because this is an authenticated account
// mutation - a retry loop here must not spend the shared login budget.
// The provider token is re-verified server-side; a client-supplied sub is never
// trusted, or anyone could bind their own Apple ID to someone else's account.
authRouter.post("/apple/link", accountLimiter, requireUser, async (req, res) => {
  const parsed = z
    .object({
      identityToken: z.string().min(1).max(5000),
      name: z.string().max(120).optional(),
    })
    .strict()
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid_input" });
    return;
  }
  try {
    const profile = await verifyApple(parsed.data.identityToken, parsed.data.name);
    await linkProviderToUser(req.userId!, "apple", profile);
    res.json({ ok: true });
  } catch (err) {
    if (err instanceof NativeAuthError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    throw err;
  }
});

authRouter.post("/google/link", accountLimiter, requireUser, async (req, res) => {
  const parsed = z
    .object({ idToken: z.string().min(1).max(5000) })
    .strict()
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid_input" });
    return;
  }
  try {
    const profile = await verifyGoogle(parsed.data.idToken);
    await linkProviderToUser(req.userId!, "google", profile);
    res.json({ ok: true });
  } catch (err) {
    if (err instanceof NativeAuthError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    throw err;
  }
});
