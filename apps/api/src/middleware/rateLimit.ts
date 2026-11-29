import rateLimit, { type RateLimitRequestHandler } from "express-rate-limit";
import type { Request, Response } from "express";
import { createHash, timingSafeEqual } from "node:crypto";
import { apiEnv, SESSION_COOKIE_NAME } from "@chairback/config";
import { credentialKey } from "../mcp/bearer.js";
import { PgRateStore } from "./pgRateStore.js";
import { logger } from "../logger.js";
import { redactUrl, requestUrl } from "../logRedaction.js";

/**
 * Reusable rate limiters. Default key is the client IP; some limiters key on the
 * session cookie or admin token so the limit is per-account, not per-IP (a shared
 * NAT shouldn't punish everyone, and a per-user SMS cap should follow the user).
 *
 * STORE: a shared Postgres store (pgRateStore.ts) so limits hold ACROSS API
 * replicas - the default in-memory MemoryStore fragments every limit once we run
 * more than one replica, and resets on each deploy. Each limiter gets its own
 * `name` prefix so their key spaces don't collide in the shared table.
 *
 * In tests (VITEST) we skip the DB entirely - the in-memory store is used and
 * the limit is bumped so suites aren't throttled and don't touch the test DB on
 * every request.
 */
const TEST = process.env.VITEST === "true";

/**
 * 429 handler shared by every limiter. Two jobs: (1) answer JSON, not the
 * library's plain-text default — web/mobile clients parse every API response
 * as JSON, and a plain-text 429 fell through their error mapping (the login
 * form showed "Invalid email or password" for a rate limit); (2) log a warn
 * with the limiter name so 429 storms are VISIBLE in Railway logs instead of
 * surfacing only as user complaints.
 */
export function rateLimitedHandler(name: string, code?: string) {
  return (req: Request, res: Response): void => {
    logger.warn(
      // 🔴 REDACTED. rewardsLimiter, bookingWriteLimiter and
      // waitlistLimiter all guard routes whose PATH IS THE CREDENTIAL,
      // and a 429 warning is exactly the sort of line that gets
      // forwarded out of the log stream to an alerts channel.
      { limiter: name, path: redactUrl(requestUrl(req)), ip: req.ip },
      "rate limit exceeded",
    );
    // A limiter may carry a CODE from its surface's own vocabulary - the public
    // booking limiter answers `RATE_LIMITED` from packages/config's booking
    // codes, so the booking page can classify a 429 the same way it classifies
    // every other refusal instead of matching on a string.
    //
    // 🔴 Opt-in, not global. Most limiters guard surfaces with nothing to do
    // with booking (MCP speaks its own protocol and pins this body shape), and
    // stamping a booking code onto their 429s would be both meaningless and a
    // silent change to a contract someone else depends on.
    res.status(429).json(code ? { error: "rate_limited", code } : { error: "rate_limited" });
  };
}

function make(opts: {
  name: string;
  /** A machine-readable code for THIS limiter's surface. See rateLimitedHandler. */
  code?: string;
  windowMs: number;
  limit: number;
  keyGenerator?: (req: Request) => string;
  /** Count in this process's memory instead of Postgres. See baselineLimiter. */
  memoryStore?: boolean;
}): RateLimitRequestHandler {
  return rateLimit({
    windowMs: opts.windowMs,
    limit: TEST ? 100000 : opts.limit,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: opts.keyGenerator,
    handler: rateLimitedHandler(opts.name, opts.code),
    // Postgres store in real envs; MemoryStore (default) in tests.
    ...(TEST || opts.memoryStore ? {} : { store: new PgRateStore(`${opts.name}:`) }),
  });
}

function sessionKey(req: Request): string {
  const cookie = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  return cookie ?? req.ip ?? "anon";
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/**
 * Key for PUBLIC endpoints. All public booking traffic reaches us server-side
 * from the Vercel web app, so `req.ip` is Vercel's egress IP — every visitor
 * lands in ONE shared bucket and a handful of simultaneous customers can 429
 * the whole platform. The web server forwards the real visitor IP in
 * `x-cb-client-ip`, authenticated by `x-cb-proxy-secret` (WEB_PROXY_SECRET on
 * both sides), and we key on that instead. The secret matters: without it,
 * anyone hitting the API directly could rotate the header to mint fresh
 * buckets and bypass per-IP limits entirely. Unset (or mismatched) secret
 * falls back to `req.ip`, i.e. exactly the old behavior.
 *
 * 🔴 ROTATION: `WEB_PROXY_SECRET_PREVIOUS` is accepted too. The secret lives on
 * two hosts that deploy separately (Railway, Vercel), so changing it is never
 * one atomic step, and a mismatch in between drops every visitor into ONE
 * bucket - which 429s the platform and turns shop pages into 404s. Set the new
 * value + PREVIOUS here first, then change Vercel, then remove PREVIOUS
 * (docs/runbook/secret-rotation.md).
 */
export function publicIpKey(req: Request): string {
  const secrets = [process.env.WEB_PROXY_SECRET, process.env.WEB_PROXY_SECRET_PREVIOUS].filter(
    (s): s is string => typeof s === "string" && s.trim() !== "",
  );
  if (secrets.length > 0) {
    const supplied = req.header("x-cb-proxy-secret");
    const forwarded = req.header("x-cb-client-ip");
    if (supplied && forwarded && secrets.some((s) => safeEqual(supplied, s))) {
      return `fwd:${forwarded.slice(0, 64)}`;
    }
  }
  return req.ip ?? "anon";
}

/**
 * Key a limiter by the caller's credential.
 *
 * Delegates to `mcp/bearer.ts`, which is also what `requireMcpAuth` uses to read
 * the token - see the note there for why sharing it is load-bearing rather than
 * tidy, and why the value is hashed before it reaches the persisted store.
 */
function bearerKey(req: Request): string {
  return credentialKey(req.header("Authorization"), req.ip ?? "anon");
}

/**
 * Auth (signup/login): blunt credential stuffing. Per VISITOR via publicIpKey,
 * not raw req.ip — login/signup arrive as server actions from the Vercel web
 * app, so req.ip is Vercel's egress IP and 20/15min was a PLATFORM-WIDE login
 * budget: a handful of users signing in the same evening 429'd everyone (and
 * the login form reported it as "Invalid email or password"). The web app
 * forwards the real visitor IP (x-cb-client-ip + WEB_PROXY_SECRET); direct
 * traffic (OAuth redirects, mobile, attackers) still keys on its own real IP.
 */
export const authLimiter = make({
  name: "auth",
  windowMs: 15 * 60 * 1000,
  limit: 20,
  keyGenerator: publicIpKey,
});

/** Public rewards lookup: blunt magic-token enumeration. Per visitor. */
export const rewardsLimiter = make({
  name: "rewards",
  windowMs: 60 * 1000,
  limit: 30,
  keyGenerator: publicIpKey,
});

/**
 * The booking page's "Have a code?" check: bounds guessing a shop's codes.
 * Per visitor. (A personal offer is refused online whatever is guessed.)
 */
export const offerCodeLimiter = make({
  name: "offercode",
  windowMs: 60 * 1000,
  limit: 10,
  keyGenerator: publicIpKey,
});

/** Public lead-form submissions: spam-bounded. Per visitor, tight. */
export const leadLimiter = make({
  name: "lead",
  windowMs: 60 * 1000,
  limit: 5,
  keyGenerator: publicIpKey,
});

/**
 * Public booking READS (shell, slots, day, open-days). Split from the rewards
 * bucket: a booking page load fires several of these and must never compete
 * with magic-token lookups. Generous — every real visitor behind one un-keyed
 * proxy IP shares this until WEB_PROXY_SECRET is live, and /day is cached +
 * fan-out-bounded so the ceiling is a cost bound, not a UX bound.
 */
export const bookingReadLimiter = make({
  name: "bookread",
  windowMs: 60 * 1000,
  limit: 120,
  keyGenerator: publicIpKey,
});

/**
 * Public booking WRITES (create, cancel, reschedule, check-in). Split from the
 * lead form's 5/min: bookings are the product, the lead form is the spam
 * magnet — sharing a bucket meant ~6 bookings/minute platform-wide 429'd
 * every customer. Junk-write spam stays bounded: creates burn real open slots
 * (409 past the first) and manage/* routes need an unguessable 256-bit token.
 */
export const bookingWriteLimiter = make({
  name: "bookwrite",
  // The public booking page classifies every refusal by code; a 429 is one of
  // them (packages/config/src/bookingErrors.ts).
  code: "RATE_LIMITED",
  windowMs: 60 * 1000,
  limit: 20,
  keyGenerator: publicIpKey,
});

/** Public waitlist joins: one-tap CTA, own bucket so it can't eat lead-form budget (or vice versa). */
export const waitlistLimiter = make({
  name: "waitlist",
  windowMs: 60 * 1000,
  limit: 10,
  keyGenerator: publicIpKey,
});

/**
 * Walk-In Mode kiosk, three buckets by cost. The OUTER per-IP ceiling every
 * kiosk request passes; finer per-shop / per-phone / per-challenge controls
 * live in engines/walkInVerify.ts against the challenge table itself, so no
 * phone number (raw or otherwise) ever becomes a rate-limit key here.
 * publicIpKey already refuses a spoofed x-cb-client-ip without the proxy
 * secret, so rotating headers does not rotate buckets.
 */
export const kioskReadLimiter = make({
  name: "kioskRead",
  windowMs: 60 * 1000,
  limit: 60,
  keyGenerator: publicIpKey,
});
/** Challenge + verify: each may cost an SMS or a guess. Tight. */
export const kioskSmsLimiter = make({
  name: "kioskSms",
  windowMs: 60 * 1000,
  limit: 6,
  keyGenerator: publicIpKey,
});
/** Check-in / leave: state writes, one SMS each at most. */
export const kioskWriteLimiter = make({
  name: "kioskWrite",
  windowMs: 60 * 1000,
  limit: 10,
  keyGenerator: publicIpKey,
});

/**
 * The bucket for "I have an appointment" at the kiosk: ONE PER SHOP, keyed by
 * a hash of the kiosk credential in the body - never by IP.
 *
 * That check-in matches a first name plus the last four digits of a phone,
 * which is guessable in a way a texted code is not, so the number of tries a
 * shop's tablet link gets has to be bounded whatever address they come from.
 * A per-IP bucket would do the opposite of what is needed on both counts: all
 * kiosk traffic arrives from the web app's servers, so one busy shop could
 * spend every other shop's allowance, while someone holding a leaked tablet
 * link could rotate addresses for a fresh allowance each time.
 *
 * The credential is hashed before it becomes a key: the limiter store is a
 * database table, and the kiosk token is hash-only everywhere else at rest.
 * A request with no usable credential falls back to the IP bucket (it is
 * about to be refused with the generic 404 anyway).
 */
export function kioskShopKey(req: Request): string {
  const token = (req.body as { token?: unknown } | undefined)?.token;
  if (typeof token !== "string" || token.length < 20 || token.length > 512) {
    return `ip:${publicIpKey(req)}`;
  }
  return `k:${createHash("sha256").update(token, "utf8").digest("hex").slice(0, 40)}`;
}
/** A real front desk checks in a handful of people a minute at its busiest. */
export const kioskFindLimiter = make({
  name: "kioskFind",
  windowMs: 60 * 1000,
  limit: 12,
  keyGenerator: kioskShopKey,
});
/** The slow belt: what a whole busy hour needs, far short of 10,000 guesses. */
export const kioskFindHourLimiter = make({
  name: "kioskFindHour",
  windowMs: 60 * 60 * 1000,
  limit: 120,
  keyGenerator: kioskShopKey,
});

/** Acuity OAuth callback: blunt code-exchange replay. Per IP. */
/**
 * Rewards recovery, two buckets by cost - the OUTER per-IP belt. The
 * deterministic platform ceilings (per-phone sendCount/cooldown, per-ipHash
 * windowed cap) live in services/rewardsRecovery.ts against the challenge
 * table itself, so no phone number - raw or hashed - is ever a key HERE, and
 * the brakes hold across replicas even where this store is memory.
 */
export const recoverySmsLimiter = make({
  name: "recoverySms",
  windowMs: 60 * 1000,
  limit: 6,
  keyGenerator: publicIpKey,
});
/**
 * "Text me a code to use my saved card" - each call can text a real phone.
 * Per IP here; the per-card cooldown and hourly cap live on SavedCardCode
 * (billing/savedCard.ts), so they hold across replicas.
 */
export const savedCardCodeLimiter = make({
  name: "savedCardCode",
  windowMs: 60 * 1000,
  limit: 6,
  keyGenerator: publicIpKey,
});
export const recoveryReadLimiter = make({
  name: "recoveryRead",
  windowMs: 60 * 1000,
  limit: 30,
  keyGenerator: publicIpKey,
});

/**
 * My ChairBack sign-in (send a code, check a code): the OUTER per-IP belt, the
 * same shape as recovery. The deterministic ceilings - per phone/email, per
 * IP digest, the platform text budget - live in services/customerSignIn.ts
 * against its own table, so no contact detail is ever a key here.
 */
export const customerAuthLimiter = make({
  name: "customerAuth",
  windowMs: 60 * 1000,
  limit: 10,
  keyGenerator: publicIpKey,
});

/**
 * My ChairBack reads and writes, keyed by the SESSION rather than the IP: a
 * signed-in customer on cellular shares a carrier NAT with strangers, and one
 * busy tower must not 429 everyone's home screen. The session value is hashed
 * before it reaches the store (credentialKey).
 */
export const customerApiLimiter = make({
  name: "customerApi",
  windowMs: 60 * 1000,
  limit: 120,
  keyGenerator: bearerKey,
});

export const oauthLimiter = make({ name: "oauth", windowMs: 60 * 1000, limit: 15 });

/** Webhook receivers: generous (legit bursts happen) but bounded. Per IP. */
export const webhookLimiter = make({ name: "webhook", windowMs: 60 * 1000, limit: 120 });

/** SMS-sending dashboard actions: per-user, tight (real money). */
export const smsLimiter = make({
  name: "sms",
  windowMs: 60 * 1000,
  limit: 10,
  keyGenerator: sessionKey,
});

/** Photo uploads: per-user, moderate (each call hits external storage). */
export const uploadLimiter = make({
  name: "upload",
  windowMs: 60 * 1000,
  limit: 30,
  keyGenerator: sessionKey,
});

/**
 * Referral-link capture: per VISITOR (publicIpKey), the outer bound on anyone
 * probing the claim endpoint for valid codes. Codes are 72-bit random so
 * enumeration is hopeless anyway; this keeps the attempt cheap to refuse and
 * stops the daily click counters being trivially inflated.
 */
export const affiliateClaimLimiter = make({
  name: "affClaim",
  windowMs: 60 * 1000,
  limit: 20,
  keyGenerator: publicIpKey,
});

/**
 * Affiliate application submissions: per-session, tight. Applying is a
 * once-ever action and the double-submit failure mode is the whole reason a
 * limiter sits here at all - the real guard is the partial unique index on
 * PENDING applications; this just keeps a stuck retry loop from hammering it.
 */
export const affiliateApplyLimiter = make({
  name: "affApply",
  windowMs: 15 * 60 * 1000,
  limit: 5,
  keyGenerator: sessionKey,
});

/**
 * Authenticated account mutations (name/avatar, change password/email, delete).
 * Per-SESSION, not per-IP: sharing authLimiter's per-IP bucket would couple a
 * shop's shared Wi-Fi to the login brute-force budget, and the brute-force
 * surface here (a stolen session guessing the current password) is keyed by
 * the session anyway.
 */
export const accountLimiter = make({
  name: "account",
  windowMs: 15 * 60 * 1000,
  limit: 20,
  keyGenerator: sessionKey,
});

/**
 * The booking chat: per CUSTOMER SESSION. Its calls carry a Bearer token and
 * no dashboard cookie, and they all reach the API from the web server - so
 * dashboardLimiter (cookie, else IP) would put every customer on the platform
 * in ONE bucket. Keyed on a digest of the bearer; otherwise the forwarded
 * visitor IP (publicIpKey). The route adds its own per-person budget on top.
 */
export function assistantRateKey(req: Request): string {
  if (req.header("Authorization")) return `b:${credentialKey(req.header("Authorization"), "none")}`;
  return `ip:${publicIpKey(req)}`;
}
export const assistantLimiter = make({
  name: "assistant",
  windowMs: 60 * 1000,
  limit: 60,
  keyGenerator: assistantRateKey,
});
/** For the test that pins why the chat has its own key. */
export const __dashboardKeyForTests = sessionKey;

/**
 * What ONE full dashboard render costs in API requests, rounded up. The web
 * server turns a single page view into many calls with the same session: the
 * layout reads identity, terms, billing, setup, notices and eight bell signals
 * (13), and the busiest pages (Home, Calendar) add about a dozen more.
 *
 * 🔴 A SAVE costs a full render too. Almost every dashboard server action ends
 * in revalidatePath, and Next answers that by re-rendering the layout AND the
 * page - so one tap on a switch is 1 write + ~25 reads, not 1 request.
 */
export const DASHBOARD_RENDER_COST = 25;

/**
 * The per-session dashboard budget, per minute.
 *
 * 🔴 Denominated in RENDERS, not requests. This was 120, which reads as "two a
 * second" but was really under five page renders a minute: a barber who made
 * five quick saves (five switches on a settings screen, five check-ins at a
 * busy desk) spent the lot, and every dashboard page then answered 429 until
 * the minute ran out. Insights is where they saw it, because Insights is the
 * page that names a 429 instead of rendering with pieces missing.
 *
 * 600 is 24 full renders a minute - one every 2.5 seconds, sustained. A person
 * does not outrun that; a script still does. Per session, so one account
 * cannot spend another's budget.
 */
export const DASHBOARD_LIMIT_PER_MIN = 600;

/** General authenticated dashboard reads and writes: per session. */
export const dashboardLimiter = make({
  name: "dashboard",
  windowMs: 60 * 1000,
  limit: DASHBOARD_LIMIT_PER_MIN,
  keyGenerator: sessionKey,
});

/**
 * The MCP endpoint: per-BEARER, so one connected assistant cannot spend another
 * shop's budget.
 *
 * 🔴 Keyed on the Authorization header rather than the IP, because every request
 * from a hosted assistant (ChatGPT, Claude) arrives from that provider's egress
 * range - an IP key would make one busy shop rate-limit every other ChairBack
 * customer using the same provider. This is the same lesson the auth limiter
 * learned when one Vercel egress IP became a platform-wide login budget.
 *
 * 120/min: an assistant is a person asking questions, not a crawler, and one
 * question is one tool call. (The dashboard budget is higher only because one
 * page view there fans out into ~25 requests - see DASHBOARD_RENDER_COST.)
 */
export const mcpLimiter = make({
  name: "mcp",
  windowMs: 60 * 1000,
  limit: 120,
  keyGenerator: bearerKey,
});

/**
 * 🔴 THE OUTER BOUND on the MCP endpoint, and the one that actually stops an
 * attacker. Mounted BEFORE `mcpLimiter` and before any authentication, so a
 * rejected request never reaches bearer hashing or the database token lookup.
 *
 * Keyed with `publicIpKey`, the same proxy-aware keying every other public
 * surface uses: a forwarded client IP is honoured ONLY when accompanied by a
 * matching `x-cb-proxy-secret`, so a caller cannot mint fresh buckets by
 * inventing a header. Without the secret it falls back to `req.ip`, which
 * Express derives under `trust proxy: 1` from the platform's own hop.
 *
 * Set deliberately HIGHER than the per-connection limit: a shop may legitimately
 * run several assistants, and hosted providers egress from shared addresses, so
 * this is a ceiling on abuse rather than a fair-share rule. `mcpLimiter` does
 * the fair-sharing underneath it.
 */
export const mcpIpLimiter = make({
  name: "mcp-ip",
  windowMs: 60 * 1000,
  limit: apiEnv().MCP_IP_RATE_LIMIT,
  keyGenerator: publicIpKey,
});

/**
 * Key for the platform-wide backstop: the caller's credential when it carries
 * one (hashed, never stored raw), otherwise the visitor (publicIpKey).
 *
 * Why not the IP for everyone: dashboard calls reach us from the web server
 * WITHOUT a forwarded visitor IP, so an IP key would put every signed-in barber
 * in Vercel's one egress bucket - the platform-wide-login-budget mistake
 * authLimiter already made once.
 *
 * Known gap, same as dashboardLimiter's sessionKey: a caller inventing a new
 * token per request gets a new bucket. Such a request is refused at its route's
 * auth check before doing any work, and every public route has its own
 * IP-keyed limiter underneath.
 */
export function baselineKey(req: Request): string {
  const cookie = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  if (cookie) return `s:${credentialKey(`Bearer ${cookie}`, "none")}`;
  const auth = req.header("Authorization");
  if (auth) return `b:${credentialKey(auth, "none")}`;
  return `ip:${publicIpKey(req)}`;
}

/**
 * 🔴 THE BACKSTOP: every /api route, before its own limiter. Each surface keeps
 * its tighter, purpose-built limit; this exists so a route added later without
 * one is never unlimited.
 *
 * Deliberately loose (1200/min, ~20/s per caller) - a ceiling on floods, not a
 * fair-share rule. Counted in MEMORY, not Postgres: it runs on every request,
 * and a database write per request on a 10-connection pool would cost more
 * than the abuse it bounds. Per replica and reset by a deploy, which is fine for
 * a backstop.
 *
 * 🔴 MUST stay above DASHBOARD_LIMIT_PER_MIN. A signed-in barber's requests
 * count here AND in dashboardLimiter under the same session, plus the calls
 * that never reach the dashboard bucket (/api/auth/me on every render). Set
 * level with it and the backstop becomes the limit that fires first.
 */
export const BASELINE_LIMIT_PER_MIN = 1200;
export const baselineLimiter = make({
  name: "baseline",
  windowMs: 60 * 1000,
  limit: BASELINE_LIMIT_PER_MIN,
  keyGenerator: baselineKey,
  memoryStore: true,
});

/** Admin endpoints: per-token, tight (expensive ops; contain a leaked token). */
export const adminLimiter = make({
  name: "admin",
  windowMs: 60 * 1000,
  limit: 10,
  keyGenerator: bearerKey,
});
