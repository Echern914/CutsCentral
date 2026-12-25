import { createHash, randomBytes } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import {
  ACCENT_HEX_REGEX,
  BILLING,
  BOOKING_MODES,
  BUSINESS_TYPE_IDS,
  DEFAULTS,
  DEFAULT_SECTION_ORDER,
  GALLERY_CAPTION_MAX,
  GALLERY_MAX,
  LAYOUT_STYLE_KEYS,
  PAGE_DESIGN_KEYS,
  PAGE_FONT_KEYS,
  PAGE_SECTION_KEYS,
  PAGE_THEME_KEYS,
  pageDesignFor,
  REWARDS_SECTION_DEFAULT,
  REWARDS_SECTION_KEYS,
  REWARDS_WELCOME_MAX,
  SLUG_REGEX,
  apiEnv,
  businessType,
  randomToken,
  vocabularyForShop,
  type GalleryItem,
  parseTierPerks,
  TIER_PERK_MAX_LENGTH,
  TIER_MAX_VISITS,
  TIER_MIN_VISITS,
  parseTierThresholds,
  validateTierThresholds,
  parseTierRules,
  rulesFromThresholds,
  toStoredTierRules,
  validateTierRules,
  TIER_WINDOWS,
  shopSlugFromName,
  publicShopAddress,
} from "@chairback/config";
import { Prisma, prisma, runWithShop } from "@chairback/db";
import { previewLoyaltyTiers, recomputeLoyaltyTiers } from "../engines/loyaltyTierRecompute.js";
import { requireShop, requireUser } from "../middleware/auth.js";
import { requireManager, requireOwner } from "../auth/roles.js";
import { linkReferralOnShopCreate } from "../services/referral.js";
import { recordPartnerReferralInTx } from "../services/partnerProgram.js";
import { resolveTypedReferralCode } from "../services/typedReferralCode.js";
import { AFFILIATE_CLAIM_COOKIE, HEARD_ABOUT_IDS, checkTellApart, tellApartRefusal } from "@chairback/config";
import { messageBookingUrl, shareDomainOf, showsRequestForm } from "@chairback/config/bookingLinks";
import { slugFromShopSubdomain } from "@chairback/config/shopSubdomain";
import { shareSubdomainOf } from "../services/shopSubdomains.js";
import {
  BOOKING_CHECKLIST_LINE_MAX,
  BOOKING_CHECKLIST_MAX_LINES,
  BOOKING_POLICY_TEXT_MAX,
  normalizeBookingPolicy,
} from "@chairback/config/bookingPolicy";
import { CLIENT_NOTE_MAX, normalizeClientNote } from "@chairback/config/clientNote";
import {
  CLIENT_EMAIL_KINDS,
  EMAIL_MESSAGE_MAX,
  EMAIL_SUBJECT_MAX,
  normalizeEmailMessage,
  normalizeEmailSubject,
  unknownEmailTokens,
} from "@chairback/config/clientEmails";
import { previewClientEmail } from "../services/clientEmailPreview.js";
import { RESCHEDULE_CUTOFF_MAX_HOURS } from "@chairback/config/rescheduleCutoff";
import { CANCEL_CUTOFF_MAX_HOURS } from "@chairback/config/customerChangeRules";
import { BOOKING_LEAD_MAX_MINUTES, leadMinutesToLegacyHours } from "@chairback/config/bookingRuleUnits";
import { PUBLIC_SERVICE } from "../engines/serviceVisibility.js";
import { autoFillBlockers, type AutoFillGateShop } from "../engines/autoFill.js";
import { livePromotions } from "../services/livePromotions.js";
import { bookingBlockedFor, CONTACT_SHOP_ERROR } from "../services/clientBookingBlock.js";
import {
  applyAttributionInTx,
  planAttribution,
} from "../services/affiliateAttribution.js";
import { collectCapabilities, collectReadinessFacts } from "../services/readinessFacts.js";
import { buildReadiness } from "../engines/readiness.js";
import { publicAwardFor } from "../engines/providerAwards.js";
import { previewNudgeBody } from "../messaging/templates.js";
import { toE164 } from "../acuity/clientKey.js";
import { getMessageProvider, smsEnabled } from "../messaging/twilio.js";
import { sendPushToUser } from "../messaging/push.js";
import { enqueueReviewNotifications } from "../services/reviewNotify.js";
import { kickReviewNotifications } from "../engines/reviewNotifyOutbox.js";
import { trackBackgroundWork } from "../backgroundWork.js";
import { leadLimiter, waitlistLimiter } from "../middleware/rateLimit.js";
import {
  hasReceptionistPlan,
  receptionistEnabledForShop,
} from "../receptionist/config.js";
import { logger } from "../logger.js";

import { requireActiveAccess } from "../middleware/billing.js";
import {
  ANY_DATE_HORIZON_DAYS,
  ANY_WINDOW,
  MAX_WINDOWS,
  isValidTimezone,
  shopLocalDate,
  validateWindows,
} from "../engines/waitlistWindows.js";
import { addDaysToDateKey } from "../engines/waitlistMatch.js";
import {
  ACTIVE_WAITLIST_STATUSES,
  consentFields,
  joinFingerprint,
  mintCancelToken,
  sha256Hex,
} from "../engines/waitlistJoin.js";
import { resolveWaitlistClient } from "../engines/waitlistClientLink.js";
import { leaveWaitlistEntry } from "../engines/waitlistOffer.js";
import { sendWaitlistConfirmation } from "../messaging/waitlistEmail.js";
import { isFrontDesk } from "../services/teamWalkIns.js";
import {
  CUSTOMER_ACTOR,
  recordWaitlistEvent,
  recordWaitlistEventBestEffort,
} from "../engines/waitlistAudit.js";
export const shopsRouter: Router = Router();

/**
 * URL handle for the public page.
 *
 * 🔴 THE SHARED TRANSFORM, not a second copy of it. This used to be its own
 * local regex and the shop FINDER had another, subtly different one - which is
 * how typing a shop's own name came to 404 while its handle worked. One
 * function now mints handles and reads them. See shopSlugFromName.
 */
function slugify(name: string): string {
  return shopSlugFromName(name) || "shop";
}

/** First free slug: base, base-2, base-3... (unique index is the backstop). */
async function availableSlug(name: string): Promise<string> {
  const base = slugify(name).slice(0, 40);
  const taken = new Set(
    (
      await prisma.shop.findMany({
        where: { slug: { startsWith: base } },
        select: { slug: true },
      })
    ).map((s) => s.slug),
  );
  if (!taken.has(base)) return base;
  for (let n = 2; n < 100; n++) {
    const candidate = `${base}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
  // 🔴 The slug minted here MUST be legal and lowercase. This branch used to
  // call randomToken(), which is base64url and can contain UPPERCASE - and
  // every public resolver looks the slug up as `req.params.slug.toLowerCase()`
  // (routes/shops.ts x4, routes/booking.public.ts). A slug carrying a capital
  // therefore matches NOTHING: the mini-site, booking page, lead form and
  // waitlist all 404 forever, silently, and the barber cannot fix it by hand
  // either because SLUG_REGEX (`^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$`) rejects
  // what we minted.
  //
  // Only reachable once 98 shops share a name, which is why it hid for so long
  // - but the API suite reaches it routinely (it was the real cause of 16
  // failures across three unrelated files), and a popular real name would get
  // there eventually. See routes/shopSlugFallback.test.ts.
  return `${base}-${slugToken(6)}`;
}

/**
 * The random suffix for that fallback slug: strictly [a-z0-9], by construction.
 *
 * Lowercasing randomToken() is NOT enough. It is base64url, and that alphabet
 * also carries "-" and "_". "_" is illegal in a slug outright, and a "-" that
 * happens to land last fails SLUG_REGEX's final-character rule - so either one
 * mints exactly the unreachable page this fix exists to prevent, just less
 * often than uppercase did. Drawing from base36 makes an illegal slug
 * unrepresentable instead of unlikely.
 *
 * Rejecting bytes at or above 252 (36 x 7) keeps every character equally
 * likely; a plain modulo would quietly favour the first four letters.
 *
 * Exported ONLY so routes/shopSlugFallback.test.ts can assert the property
 * directly. The integration test mints one slug per run, so it can only catch
 * an illegal character when chance hands it one.
 */
export function slugToken(len: number): string {
  const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";
  let out = "";
  while (out.length < len) {
    for (const b of randomBytes(len * 2)) {
      if (b >= 252) continue;
      out += ALPHABET[b % ALPHABET.length];
      if (out.length === len) break;
    }
  }
  return out;
}

// http(s) only: these URLs are rendered as <a href>/<img src> on the PUBLIC
// rewards page, so a javascript:/data: scheme would be stored XSS for clients.
const httpUrl = (max: number) =>
  z
    .string()
    .max(max)
    .url()
    .refine((u) => /^https?:\/\//i.test(u), "Must be an http(s) URL");

// A gallery photo: http(s) image URL + optional caption. Same XSS guard on the
// URL as everywhere else; caption is plain text rendered as textContent.
// serviceId / staffId say what the photo shows and who did it; the PATCH keeps
// them only when they name this shop's own service or team member. `addedAt`
// is not accepted at all - the server dates a photo (see the PATCH).
const galleryItemSchema = z.object({
  url: httpUrl(500),
  caption: z.string().trim().max(GALLERY_CAPTION_MAX).optional().or(z.literal("")),
  serviceId: z.string().trim().max(64).nullish(),
  staffId: z.string().trim().max(64).nullish(),
});

const createShopSchema = z
  .object({
    name: z.string().min(1).max(120),
    // Optional: a shop may have no external booking link. "" / omitted => null,
    // and "Book" CTAs fall back to the rewards page. A provided value must still
    // be a real http(s) URL (XSS guard - it's rendered as <a href>).
    bookingUrl: httpUrl(500).nullish().or(z.literal("")),
    // A real IANA zone: hours, reminders and quiet hours all run on it, and a
    // zone Intl can't read would break every one of them.
    timezone: z.string().min(1).refine(isValidTimezone, "invalid_timezone").default(DEFAULTS.timezone),
    // Vertical: flavors the seeded reward + copy, nothing structural.
    //
    // 🔴 Deliberately `.optional()` with NO default. A default would erase the
    // difference between "this owner chose Barbershop" and "nobody said", and
    // that difference is the whole legacy design - see businessTypeSelectedAt.
    // An omitted value creates an honestly UNSELECTED shop (neutral wording plus
    // a one-time picker), which is a stronger guarantee than a 400: a 400 only
    // stops well-behaved clients, whereas this makes silent classification
    // impossible for any caller. The signup form itself requires a choice.
    industry: z.enum(BUSINESS_TYPE_IDS as [string, ...string[]]).optional(),
    // Seeds the FIRST reward on the shop's menu (the Reward table is the
    // source of truth; the legacy field names keep onboarding compatible).
    // rewardLabel falls back to the industry's default when omitted.
    rewardThreshold: z.number().int().min(1).max(100).default(DEFAULTS.rewardThreshold),
    rewardLabel: z.string().min(1).max(80).optional(),
    nudgeBufferDays: z.number().int().min(0).max(90).default(DEFAULTS.nudgeBufferDays),
    dailySendCap: z.number().int().min(1).max(1000).default(DEFAULTS.dailySendCap),
    smsTemplate: z.string().max(480).nullish(),
    rebookWindowDays: z.number().int().min(1).max(90).default(14),
    logoUrl: httpUrl(500).nullish().or(z.literal("")),
    accentColor: z
      .string()
      .regex(ACCENT_HEX_REGEX, "Use a hex color like #D4AF37")
      .nullish()
      .or(z.literal("")),
    // SMS attestation captured here too: the Google sign-in path skips the
    // signup form, so onboarding (shop creation) is where those users first
    // affirm it. Must be literally true. (Form-signup users already attested.)
    smsAttested: z.literal(true),
    // Optional referral code typed at signup, from any of the three programs.
    // Checked before the business exists; see services/typedReferralCode.ts.
    partnerCode: z.string().max(64).optional(),
    // "How did you hear about us?" Optional here so an older page can still
    // create a business; the form itself requires an answer.
    heardAbout: z.enum(HEARD_ABOUT_IDS).optional(),
  })
  .strict();

/** One tier's rule, shape only. See validateTierRules for what makes it valid. */
const tierWindowSchema = z
  .number()
  .int()
  .refine((d) => (TIER_WINDOWS as readonly number[]).includes(d), "Pick one of the offered windows");
const tierRuleSchema = z
  .object({
    visits: z.object({ min: z.number().int(), windowDays: tierWindowSchema }).strict().nullable(),
    spend: z.object({ minCents: z.number().int(), windowDays: tierWindowSchema }).strict().nullable(),
    // Optional as well as nullable: a page loaded before this measure existed
    // sends rules without the key, and must still save.
    avgTicket: z
      .object({ minCents: z.number().int(), windowDays: tierWindowSchema })
      .strict()
      .nullable()
      .optional(),
    match: z.enum(["all", "any"]),
  })
  .strict();
const tierRulesSchema = z
  .object({
    BRONZE: tierRuleSchema,
    SILVER: tierRuleSchema,
    GOLD: tierRuleSchema,
  })
  .strict();

// The single-reward fields moved to the loyalty designer (/api/loyalty); the
// rest of the shop settings remain editable here, plus the public page fields.
const updateShopSchema = createShopSchema
  // smsAttested is a create-time gate only; settings updates never carry it.
  //
  // 🔴 `industry` is omitted too, and that is a FIX, not a tidy-up. It reached
  // this schema by inheritance, so any seat that could save settings - including
  // a BARBER - could change the shop's vertical, ungated and untested, which
  // silently changes the visit-noun in every client's SMS. Business type now has
  // its own OWNER/MANAGER endpoint (PATCH /me/business-type) which also stamps
  // `businessTypeSelectedAt`; a generic settings save is not an answer to
  // "what kind of business is this?".
  .omit({
    rewardThreshold: true,
    rewardLabel: true,
    partnerCode: true,
    heardAbout: true,
    smsAttested: true,
    industry: true,
  })
  .extend({
    slug: z
      .string()
      .trim()
      .toLowerCase()
      .regex(
        SLUG_REGEX,
        "3-40 chars: letters, numbers, dashes (start and end with a letter or number)",
      ),
    publicPageEnabled: z.boolean(),
    theme: z.enum(PAGE_THEME_KEYS as [string, ...string[]]),
    // The whole-page layout. "classic" is the page shops already have.
    pageDesign: z.enum(PAGE_DESIGN_KEYS as [string, ...string[]]),
    bio: z.string().trim().max(500).nullish().or(z.literal("")),
    heroImageUrl: httpUrl(500).nullish().or(z.literal("")),
    instagramHandle: z
      .string()
      .trim()
      .transform((s) => s.replace(/^@/, ""))
      .pipe(z.string().regex(/^[A-Za-z0-9._]{0,30}$/, "Letters, numbers, dots, underscores"))
      .nullish()
      .or(z.literal("")),
    // Where "Post it on Google" sends a reviewer. Any https URL: barbers paste
    // whatever their Google Business profile hands them (g.page/..., a maps
    // share link, the ?placeid= form), and we must not reject a valid one.
    googleReviewUrl: httpUrl(500).nullish().or(z.literal("")),
    hoursText: z.string().trim().max(400).nullish().or(z.literal("")),
    // Street address for the public page + LocalBusiness structured data.
    // Free-text on purpose (no geocoding dependency); "" clears a field.
    addressStreet: z.string().trim().max(200).nullish().or(z.literal("")),
    addressCity: z.string().trim().max(120).nullish().or(z.literal("")),
    addressRegion: z.string().trim().max(60).nullish().or(z.literal("")),
    addressPostal: z.string().trim().max(20).nullish().or(z.literal("")),
    // Keep the street (and ZIP) off every public surface - the page payload,
    // its JSON-LD, the SMS receptionist - while booked clients still get it
    // (see publicShopAddress). Ungated, like the address fields themselves:
    // whoever may set the street may decide who sees it.
    addressPrivate: z.boolean(),
    // Legacy bare-URL gallery (still accepted from old clients). New clients send
    // `gallery` (items with captions); when present it wins, see the PATCH below.
    galleryUrls: z.array(httpUrl(500)).max(GALLERY_MAX),
    gallery: z.array(galleryItemSchema).max(GALLERY_MAX),
    // Per-shop styling (all optional; null/unset = the page default).
    fontKey: z.enum(PAGE_FONT_KEYS as [string, ...string[]]).nullish().or(z.literal("")),
    layoutStyle: z.enum(LAYOUT_STYLE_KEYS as [string, ...string[]]).nullish().or(z.literal("")),
    // Section render order/visibility. De-duped, known keys only, capped to the
    // number of real sections. [] = "use the default order" (handled on render).
    sectionOrder: z.array(z.enum(PAGE_SECTION_KEYS as [string, ...string[]])).max(PAGE_SECTION_KEYS.length),
    // The services menu on the public page (off = Book under the header instead).
    pageShowsServices: z.boolean(),
    // The Directions button (off by default; needs a public street to show).
    pageShowsDirections: z.boolean(),
    // The page's look: the new page (false, every shop) or the original one.
    pageOriginalLayout: z.boolean(),
    // Lead form: when on, the public page shows "Request an appointment".
    // notifyPhone is texted on each new lead (normalized to E.164 below); ""/null
    // = inbox only.
    takesRequests: z.boolean(),
    // Waitlist: when on, the public booking page offers "Join the waitlist".
    waitlistEnabled: z.boolean(),
    // Walk-In Mode (same-day kiosk queue - NOT the waitlist). The master
    // per-shop switch, and the "accepting walk-ins right now" pause lever.
    // Both are role-gated to managers in the handler below: PATCH /me itself
    // has no role gate (a barber seat may edit some settings), but turning a
    // whole customer-facing intake surface on or off is a manager decision.
    walkInEnabled: z.boolean(),
    walkInAcceptingNow: z.boolean(),
    // "A slot just opened" auto-notify to matching waitlisters (push + email).
    // Off by default; the barber's own alert doesn't need this. See slotOpened.ts.
    slotOpenedTextsEnabled: z.boolean(),
    // "Fill cancellations automatically" (engines/autoFill.ts): Gold head
    // start, then a push to everyone with the app. Off by default. A manager
    // decision - PATCH /me already refuses every field to a barber seat.
    autoFillEnabled: z.boolean(),
    // Request-before-booking: public native bookings land PENDING until approved.
    requireBookingApproval: z.boolean(),
    // "Join shop" in the customer app waits for the shop's OK (a request on the
    // Clients page) instead of making a client at once.
    approveNewClients: z.boolean(),
    // Automatic appointment reminder PUSHES, per tier (24h / 2h before start).
    // Default ON (push is free; reminders are expected) - see pushReminders.ts.
    pushReminder24hEnabled: z.boolean(),
    pushReminder2hEnabled: z.boolean(),
    notifyPhone: z.string().max(40).nullish().or(z.literal("")),
    // Master rewards/loyalty switch (pure gate - balances survive toggling).
    // Default false for NEW shops; existing shops were backfilled true.
    rewardsEnabled: z.boolean(),
    // What this shop gives at each loyalty tier, in its own words. Every key
    // optional; "" clears one. NOTHING ENFORCES THESE - a tier perk is a
    // promise the shop makes and the barber honours, so the only rule here is
    // that it fits under a badge on a phone.
    tierPerks: z
      .object({
        BRONZE: z.string().max(TIER_PERK_MAX_LENGTH).optional(),
        SILVER: z.string().max(TIER_PERK_MAX_LENGTH).optional(),
        GOLD: z.string().max(TIER_PERK_MAX_LENGTH).optional(),
      })
      .strict(),
    // What it takes to reach each tier here. Shape only at this layer - the
    // ORDER rule (strictly increasing) is validateTierThresholds in config, so
    // one function decides it for the API, the page and the recompute.
    tierThresholds: z
      .object({
        BRONZE: z.number().int().min(TIER_MIN_VISITS).max(TIER_MAX_VISITS),
        SILVER: z.number().int().min(TIER_MIN_VISITS).max(TIER_MAX_VISITS),
        GOLD: z.number().int().min(TIER_MIN_VISITS).max(TIER_MAX_VISITS),
      })
      .strict(),
    // Custom tier rules: visits and/or money per tier, each over its own
    // window, all or any. Shape only here - ranges and the order rule are
    // validateTierRules in config, the one function the page runs too.
    tierRules: tierRulesSchema,
    // Transactional loyalty SMS to clients (earn/redeem confirmations). Off by
    // default; gated by client consent + quiet hours regardless. See
    // services/loyaltyNotify.ts.
    loyaltyTextsEnabled: z.boolean(),
    // Native booking engine. bookingMode picks the ONE active source; the bounds
    // shape the public slot picker (all interpreted in the shop's timezone).
    bookingMode: z.enum(BOOKING_MODES),
    // Minimum notice, in MINUTES (config/bookingRuleUnits.ts): 15 minutes is
    // a real choice. bookingLeadHours is the LEGACY spelling - still accepted
    // so a settings page loaded before the deploy keeps saving; the handler
    // converts it, and minutes wins when both arrive.
    bookingLeadMinutes: z.number().int().min(0).max(BOOKING_LEAD_MAX_MINUTES),
    bookingLeadHours: z.number().int().min(0).max(720),
    bookingMaxDays: z.number().int().min(1).max(365),
    bookingBufferMin: z.number().int().min(0).max(240),
    // How close to the start a CLIENT may still move a booking themselves
    // (config/rescheduleCutoff.ts). 0 = no cutoff; the DB CHECK holds the same range.
    rescheduleCutoffHours: z.number().int().min(0).max(RESCHEDULE_CUTOFF_MAX_HOURS),
    // Whether a CLIENT may move / cancel a booking themselves at all, and how
    // close to the start they may still cancel (config/customerChangeRules.ts).
    // 0 = until it starts; the DB CHECK holds the same range. The barber's
    // own changes are never limited; the late-cancel FEE is a Payments setting.
    customerCanReschedule: z.boolean(),
    customerCanCancel: z.boolean(),
    cancelCutoffHours: z.number().int().min(0).max(CANCEL_CUTOFF_MAX_HOURS),
    // Public booking menu: group cards first (only meaningful with groups).
    bookingGroupsFirst: z.boolean(),
    // The shop's own policies + the checklist a customer ticks before booking
    // (config/bookingPolicy.ts). Over-long input is REFUSED, never cut: half a
    // sentence is a different policy. Blank lines are dropped in the handler.
    bookingPolicyText: z.string().max(BOOKING_POLICY_TEXT_MAX).nullish(),
    bookingPolicyChecklist: z
      .array(z.string().max(BOOKING_CHECKLIST_LINE_MAX))
      .max(BOOKING_CHECKLIST_MAX_LINES),
    // The note every confirmation carries (config/clientNote.ts). Refused over
    // the limit, never cut; blank clears it.
    clientNote: z.string().max(CLIENT_NOTE_MAX).nullish(),
    // The shop's own subject and message on the confirmation and reminder
    // emails (config/clientEmails.ts). Refused over the limit, never cut; a
    // {token} we can't fill in is refused in the handler; blank = our wording.
    confirmEmailSubject: z.string().max(EMAIL_SUBJECT_MAX).nullish(),
    confirmEmailMessage: z.string().max(EMAIL_MESSAGE_MAX).nullish(),
    reminderEmailSubject: z.string().max(EMAIL_SUBJECT_MAX).nullish(),
    reminderEmailMessage: z.string().max(EMAIL_MESSAGE_MAX).nullish(),
    emailShowPrice: z.boolean(),
    // Client rewards page content. rewardsWelcome: optional short greeting
    // ("" clears it). rewardsSections: visible REWARDS_SECTIONS keys (de-duped,
    // known keys only); [] = show all.
    rewardsWelcome: z.string().trim().max(REWARDS_WELCOME_MAX).nullish().or(z.literal("")),
    rewardsSections: z
      .array(z.enum(REWARDS_SECTION_KEYS as [string, ...string[]]))
      .max(REWARDS_SECTION_KEYS.length),
    // AI receptionist (paid add-on). Turning it ON the first time REQUIRES the
    // liability acknowledgment (acceptReceptionistTerms) - the barber accepts
    // that the AI can make scheduling mistakes and ChairBack isn't liable; the
    // acceptance is stamped once (receptionistTermsAcceptedAt) and enforced
    // again at runtime by receptionist/config.ts.
    receptionistEnabled: z.boolean(),
    receptionistTone: z.string().trim().max(120).nullish().or(z.literal("")),
    acceptReceptionistTerms: z.boolean(),
    // Custom singular visit-noun ("twist"); ""/null clears back to the industry
    // default. Lowercased - it reads mid-sentence in SMS copy; labels re-cap.
    serviceNoun: z.string().trim().toLowerCase().max(24).nullish().or(z.literal("")),
  })
  .partial();

/** Every field PATCH /me accepts - all of them the shop's own settings. */
export const SHOP_SETTINGS_FIELDS = updateShopSchema.keyof().options;

/**
 * 🔴 What a BARBER seat may change through PATCH /me: an explicit allowlist,
 * and it is EMPTY on purpose. Every field above belongs to the business - its
 * name, public page, booking, review link, messages, loyalty, walk-ins, the
 * owner's alerts - so only an owner or a manager changes it. A barber's own
 * settings (profile, theme, their own alerts) live on PATCH /api/auth/me and
 * PUT /api/notifications.
 *
 * Audited 2026-09-24: no screen an employee seat can open sends this request
 * (their app is Home, Assistant and Account). Add a field here only when a
 * barber screen genuinely needs it.
 */
export const BARBER_SETTINGS_ALLOWED: ReadonlySet<string> = new Set<string>([]);

/** The four wording columns the PATCH cleans and checks (config/clientEmails.ts). */
const EMAIL_WORDING_FIELDS = [
  "confirmEmailSubject",
  "confirmEmailMessage",
  "reminderEmailSubject",
  "reminderEmailMessage",
] as const;

/**
 * Resolve a shop's gallery to the canonical {url, caption?} shape for any client
 * (editor + public page). Prefers galleryItems (Json, with captions); falls back
 * to the legacy galleryUrls for shops not yet migrated. Defensive about the Json
 * blob since Prisma types it as `unknown`.
 */
function readGallery(shop: {
  galleryItems: unknown;
  galleryUrls: string[];
}): GalleryItem[] {
  const raw = shop.galleryItems;
  if (Array.isArray(raw)) {
    const items = raw
      .map((it): GalleryItem | null => {
        if (it && typeof it === "object" && typeof (it as { url?: unknown }).url === "string") {
          const row = it as { url: string; caption?: unknown; serviceId?: unknown; staffId?: unknown; addedAt?: unknown };
          const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
          const caption = text(row.caption);
          const serviceId = text(row.serviceId);
          const staffId = text(row.staffId);
          const addedAt = text(row.addedAt);
          return {
            url: row.url,
            ...(caption ? { caption } : {}),
            ...(serviceId ? { serviceId } : {}),
            ...(staffId ? { staffId } : {}),
            ...(addedAt ? { addedAt } : {}),
          };
        }
        return null;
      })
      .filter((x): x is GalleryItem => x !== null);
    if (items.length > 0 || (shop.galleryUrls?.length ?? 0) === 0) return items;
  }
  // Fall back to legacy bare URLs.
  return (shop.galleryUrls ?? []).map((url) => ({ url }));
}

/**
 * A gallery photo as a STRANGER may see it: its tags only while they still
 * name a service a client may book (active, not hidden) and someone still on
 * the team. The photo itself always shows - a hidden service's photo just stops
 * offering to book that service.
 */
function publicGalleryItem(
  item: GalleryItem,
  publicServiceIds: ReadonlySet<string>,
  activeStaffIds: ReadonlySet<string>,
): GalleryItem {
  const { serviceId, staffId, ...rest } = item;
  return {
    ...rest,
    ...(serviceId && publicServiceIds.has(serviceId) ? { serviceId } : {}),
    ...(staffId && activeStaffIds.has(staffId) ? { staffId } : {}),
  };
}

/** Section order for the public page: stored order if set, else the default. */
function readSectionOrder(order: string[] | null | undefined): string[] {
  return order && order.length > 0 ? order : DEFAULT_SECTION_ORDER;
}

/** Visible rewards-page sections: stored list if set, else all (the default). */
function readRewardsSections(sections: string[] | null | undefined): string[] {
  return sections && sections.length > 0 ? sections : REWARDS_SECTION_DEFAULT;
}

// Create the barber's shop (one per barber for now).
shopsRouter.post("/", requireUser, async (req, res) => {
  const parsed = createShopSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid_input", issues: parsed.error.issues });
    return;
  }
  // smsAttested is a gate, not a Shop column - pull it out before the spread.
  const {
    rewardLabel,
    rewardThreshold,
    smsAttested: _smsAttested,
    partnerCode,
    ...shopData
  } = parsed.data;
  // Normalize an omitted/empty booking link to null (no external booking source).
  shopData.bookingUrl = shopData.bookingUrl?.trim() ? shopData.bookingUrl.trim() : null;
  // Did a human actually pick a vertical, or did the caller just not say? Only an
  // explicit choice gets stamped; everything else stays unselected and renders
  // neutral wording until an owner or manager answers the question.
  const chose = shopData.industry !== undefined;
  // Store "other" (not the column's "barber" default) when unstated, so the row
  // never *reads* as a barbershop nobody claimed. This is what shipped before.
  const industryKey = shopData.industry ?? "other";
  const type = businessType(industryKey);
  const slug = await availableSlug(parsed.data.name);
  // A typed code is checked BEFORE the business exists, so a typo is an answer
  // the form can show rather than a business created without it.
  const typed = partnerCode?.trim()
    ? await resolveTypedReferralCode(partnerCode, req.userId!)
    : null;
  if (typed && !typed.ok) {
    res.status(400).json({ error: typed.error });
    return;
  }
  // 🔴 ONE referral program per business. A code the owner typed is the most
  // deliberate signal there is, so it wins whichever program it belongs to: the
  // affiliate cookie and the legacy share link are not applied on top of it (each
  // would pay someone else for the same signup).
  const claimToken = typed
    ? undefined
    : (req.cookies as Record<string, string> | undefined)?.[AFFILIATE_CLAIM_COOKIE];

  /**
   * 🔴 ONE TRANSACTION, ONE LOCK, IN THIS ORDER:
   *   1. pg_advisory_xact_lock(hashtext("shopcreate:<ownerId>"))
   *   2. does this owner already have a shop?
   *   3. create Shop (+ first reward, owner seat, attestation)
   *   4. validate the affiliate claim
   *   5. write the attribution outcome (or its durable rejection)
   *   6. commit - which is also what releases the lock
   *
   * The lock comes FIRST because the "one shop per owner" rule had no database
   * constraint behind it: the check and the insert were two statements, so two
   * simultaneous requests from the same owner both saw "no shop" and both
   * created one. An advisory lock keyed on the owner serializes the whole
   * decision across API replicas (an in-process mutex would not), and it is
   * the house primitive for exactly this - see engines/bookingWrite.ts.
   *
   * A transaction-scoped lock rather than a unique index on Shop.ownerId
   * deliberately: multi-location ownership is a live possibility and a unique
   * index would foreclose it. The lock enforces today's one-shop contract
   * without writing that contract into the schema.
   *
   * Because claim validation now runs INSIDE the transaction, a genuine
   * database fault while resolving it rolls back the shop too. That is the
   * honest outcome - nothing committed, the caller retries - and it is
   * different from "this affiliate is not eligible", which is recorded as a
   * durable rejection and never costs anyone their shop.
   */
  const result = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw(
      Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`shopcreate:${req.userId}`}))`,
    );
    const existing = await tx.shop.findFirst({ where: { ownerId: req.userId } });
    if (existing) return { conflict: existing.id } as const;

    const created = await tx.shop.create({
      data: {
        ownerId: req.userId!,
        webhookSecret: randomToken(),
        slug,
        // The free trial starts the moment the shop exists. Enforcement only
        // kicks in once Stripe is configured (see billing/stripe.ts).
        trialEndsAt: new Date(Date.now() + BILLING.trialDays * 86_400_000),
        ...shopData,
        industry: industryKey,
        businessTypeSelectedAt: chose ? new Date() : null,
      },
    });
    await tx.reward.create({
      data: {
        shopId: created.id,
        name: rewardLabel ?? type.defaultReward.name,
        emoji: type.defaultReward.emoji,
        punchCost: rewardThreshold,
        sortOrder: 0,
      },
    });
    // The owner's team seat. Ownership itself still comes from Shop.ownerId —
    // this row is what makes the owner appear on the Team roster alongside the
    // people they invite. Created here so a NEW shop matches what the
    // team-members migration backfilled for existing ones.
    await tx.shopMember.create({
      data: { shopId: created.id, userId: req.userId!, role: "OWNER" },
    });
    // Record the attestation on the owner if not already set (Google-path users
    // attest here; form-signup users were stamped at signup - don't overwrite).
    await tx.user.updateMany({
      where: { id: req.userId!, smsAttestedAt: null },
      data: { smsAttestedAt: new Date() },
    });
    // Affiliate attribution, decided and written inside the same transaction:
    // a committed shop always carries its outcome, and there is no window in
    // which a shop exists without one.
    const attribution = await planAttribution({
      tx,
      claimToken,
      typedCode: typed?.ok && typed.kind === "affiliate" ? typed.code : undefined,
      ownerId: req.userId!,
    });
    if (attribution) {
      await applyAttributionInTx(tx, attribution, created.id);
    }
    // Partner attribution: the LAST statement, as recordPartnerReferralInTx
    // requires.
    if (typed?.ok && typed.kind === "partner") {
      await recordPartnerReferralInTx(tx, {
        partnerId: typed.partnerId,
        referredShopId: created.id,
        codeUsed: typed.codeUsed,
      });
    }
    return { created } as const;
  });

  if ("conflict" in result) {
    res.status(409).json({ error: "shop_exists", shopId: result.conflict });
    return;
  }
  const shop = result.created;
  // Referral attribution, AFTER the shop transaction commits. Deliberately not
  // inside it: a referral is a growth nicety and must never be able to fail
  // shop creation. It reads User.referralCode (the code this owner arrived
  // with, captured at signup) and, when that resolves to a real referrer,
  // records the referral and extends THIS shop's trial by a month. The referrer
  // is not paid until this shop's first invoice actually clears.
  const owner = await prisma.user.findUnique({
    where: { id: req.userId! },
    select: { referralCode: true },
  });
  const referred =
    typed?.ok && typed.kind !== "legacy"
      ? false
      : await linkReferralOnShopCreate({
          shopId: shop.id,
          ownerId: req.userId!,
          // A legacy code they typed beats one they arrived with.
          code: typed?.ok ? typed.code : owner?.referralCode,
        });
  // Re-read only when a referral actually landed, so the response carries the
  // extended trialEndsAt instead of the pre-referral value.
  const fresh = referred
    ? await prisma.shop.findUnique({ where: { id: shop.id } })
    : null;
  res.status(201).json(serializeShop(fresh ?? shop));
});

// Current shop + connection / progress status for the onboarding wizard.
shopsRouter.get("/me", requireUser, requireShop, async (req, res) => {
  const shop = req.shop!;
  const [connection, visitCount, clientCount] = await Promise.all([
    prisma.acuityConnection.findUnique({ where: { shopId: shop.id } }),
    prisma.visit.count({ where: { shopId: shop.id } }),
    prisma.client.count({ where: { shopId: shop.id } }),
  ]);
  res.json({
    ...serializeShop(shop),
    connected: Boolean(connection),
    acuityAccountId: connection?.acuityAccountId ?? null,
    visitCount,
    clientCount,
  });
});

/**
 * The readiness items a kiosk genuinely cannot open without. Deliberately the
 * two that make a check-in possible at all - not the whole launch checklist,
 * which covers a public booking page this surface does not use.
 */
const KIOSK_REQUIRED_ITEMS = new Set(["shop.staff.active", "shop.service.active"]);

/** "a service" / "a service and a barber" - a list a person would say aloud. */
function sentenceList(parts: string[]): string {
  if (parts.length <= 1) return parts[0] ?? "";
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]!}`;
}

/** What's missing, phrased as the thing to add rather than the check that failed. */
function needOf(b: { id: string }): string {
  return b.id === "shop.service.active" ? "at least one active service" : "at least one active barber";
}

/**
 * Mint (or ROTATE) the shop's kiosk URL credential. Manager-only, and the raw
 * token appears exactly once - in this response - because only its hash is
 * stored. Rotation overwrites the hash, which kills every tablet holding the
 * old URL at once: that is the "the tablet walked out the door" lever, so a
 * rotate deliberately needs no extra confirmation step server-side.
 *
 * The URL carries the credential in its FRAGMENT (#k=...), which browsers
 * never send over the wire - it cannot land in access logs or referrers.
 */
shopsRouter.post(
  "/me/walk-in-kiosk-token",
  requireUser,
  requireShop,
  requireManager,
  requireActiveAccess,
  async (req, res) => {
    if (!apiEnv().WALK_IN_MODE_ENABLED) {
      res.status(404).json({ error: "not_found" });
      return;
    }

    // Is this shop able to serve a walk-in at all? Asked of the readiness
    // engine rather than re-counted here, so the kiosk and the launch
    // checklist can never disagree about what "set up" means.
    //
    // Only these two. NOT shop.offering.pair: walkInEstimate deliberately
    // falls back to every active barber for a combination nobody formally
    // offers, so an unpaired shop is degraded, not broken - refusing it here
    // would be stricter than the engine that serves it.
    const existing = await prisma.shop.findUnique({
      where: { id: req.shop!.id },
      select: { walkInKioskTokenHash: true },
    });
    const facts = await collectReadinessFacts(req.shop!.id);
    const blockers = facts
      ? buildReadiness(facts, collectCapabilities())
          .items.filter((i) => KIOSK_REQUIRED_ITEMS.has(i.id) && !i.done)
          .map((i) => ({
            id: i.id,
            title: i.title,
            // Safe by contract: evidence "NEVER contains customer data".
            evidence: i.evidence,
            ...(i.cta ? { action: i.cta.label, featureId: i.cta.featureId } : {}),
          }))
      : [];

    // 🔴 A ROTATE is still allowed while unready, on purpose. This endpoint is
    // also the "the tablet walked out the door" lever: rotating is how a leaked
    // kiosk URL gets revoked, and a shop that has just deactivated its last
    // service must not be locked out of revoking a live credential. Blocking
    // the FIRST mint is what stops a barber handing out a dead kiosk; the
    // kiosk's own "not set up yet" screen covers the shop that breaks later.
    //
    // A TEAM front desk needs no chairs of its own: its members take the
    // walk-ins (services/teamWalkIns.ts), and the kiosk says "not set up"
    // itself while none of them can.
    if (blockers.length > 0 && !existing?.walkInKioskTokenHash && !(await isFrontDesk(req.shop!.id))) {
      res.status(409).json({
        error: "shop_not_ready",
        message: `Walk-in check-in needs ${sentenceList(
          blockers.map(needOf),
        )} before the kiosk can take anyone.`,
        blockers,
      });
      return;
    }

    const token = randomToken(32);
    const hash = createHash("sha256").update(token, "utf8").digest("hex");
    await prisma.shop.update({
      where: { id: req.shop!.id },
      data: { walkInKioskTokenHash: hash },
    });
    const base = apiEnv().APP_BASE_URL.replace(/\/$/, "");
    res.json({
      ok: true,
      url: `${base}/kiosk#k=${token}`,
      // A rotate that went through while the shop cannot serve says so, rather
      // than handing back a URL that looks healthy.
      ...(blockers.length > 0 ? { warning: "shop_not_ready", blockers } : {}),
    });
  },
);

/**
 * Choose or change the shop's business type.
 *
 * Its own endpoint rather than a field on PATCH /me, for three reasons that all
 * matter: the role gate is stated ONCE at the router (OWNER/MANAGER, never a
 * BARBER seat), stamping `businessTypeSelectedAt` is the entire point and would
 * be invisible folded into a generic settings save, and this is the one write
 * that has to be provably non-destructive.
 *
 * 🔴 IT WRITES EXACTLY TWO COLUMNS. No service renamed, no reward re-seeded, no
 * appointment, client, staff row, integration or payment setting touched. A shop
 * that opened as a barbershop and later says "nail studio" keeps every "Beard
 * Trim" it ever sold - those are the owner's words, not ours.
 *
 * Deliberately NOT behind `requireActiveAccess`: a lapsed shop being asked to
 * answer a question we should have asked earlier must still be able to answer.
 */
shopsRouter.patch(
  "/me/business-type",
  requireUser,
  requireShop,
  requireManager,
  async (req, res) => {
    const parsed = z
      .object({ industry: z.enum(BUSINESS_TYPE_IDS as [string, ...string[]]) })
      .strict()
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_input", issues: parsed.error.issues });
      return;
    }
    const shop = await prisma.shop.update({
      where: { id: req.shop!.id },
      data: {
        industry: parsed.data.industry,
        // The answer, and the moment a human gave it. Once set the shop stops
        // rendering neutral wording, and stops being asked.
        businessTypeSelectedAt: new Date(),
      },
      select: { industry: true, serviceNoun: true, businessTypeSelectedAt: true },
    });
    res.json({
      industry: shop.industry,
      selected: true,
      vocabulary: vocabularyForShop(shop),
    });
  },
);

shopsRouter.patch("/me", requireUser, requireShop, requireActiveAccess, async (req, res) => {
  // A barber seat: any field outside the allowlist refuses the WHOLE request,
  // before validation, so nothing in it is half-saved and no value - valid or
  // not - gets a different answer.
  if (req.shopRole === "BARBER") {
    const fields = req.body && typeof req.body === "object" ? Object.keys(req.body as object) : [];
    if (fields.some((f) => !BARBER_SETTINGS_ALLOWED.has(f))) {
      res.status(403).json({ error: "forbidden_role", required: ["OWNER", "MANAGER"] });
      return;
    }
  }
  const parsed = updateShopSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid_input", issues: parsed.error.issues });
    return;
  }
  // 🔴 A STUDENT BUSINESS'S PAGE STAYS HIDDEN until its school confirms the
  // licence (services/studentBusiness.ts). This PATCH is the only writer of
  // publicPageEnabled a shop can reach, so this is the whole lock. Read fresh,
  // not from the request's shop: the school may have licensed them a moment
  // ago, or enrolled them a moment ago.
  if (parsed.data.publicPageEnabled === true) {
    const fresh = await prisma.shop.findUnique({
      where: { id: req.shop!.id },
      select: { studentStatus: true },
    });
    if (fresh?.studentStatus === "enrolled") {
      res.status(409).json({ error: "student_page_locked" });
      return;
    }
  }
  // `gallery` (items-with-captions) isn't a Shop column - it maps to galleryItems
  // (Json) and supersedes the legacy galleryUrls. Pull it out before the spread.
  const { gallery, ...rest } = parsed.data;
  // Normalize empty strings on optional branding/page fields to null.
  const data: Record<string, unknown> = { ...rest };
  // Minimum notice: minutes is the rule every reader uses. Legacy hours from
  // an older page become minutes; whichever arrived, the legacy hours column
  // is written alongside as ceil(minutes / 60) so code deployed before the
  // minutes column never reads a SHORTER notice than the shop chose.
  if (data.bookingLeadMinutes === undefined && typeof data.bookingLeadHours === "number") {
    data.bookingLeadMinutes = data.bookingLeadHours * 60;
  }
  if (typeof data.bookingLeadMinutes === "number") {
    data.bookingLeadHours = leadMinutesToLegacyHours(data.bookingLeadMinutes);
  }
  // Booking link is optional: blank/whitespace clears it (no external booking
  // source; "Book" CTAs fall back to the rewards page).
  if (typeof data.bookingUrl === "string" && !data.bookingUrl.trim()) {
    data.bookingUrl = null;
  }
  if (data.logoUrl === "") data.logoUrl = null;
  if (data.accentColor === "") data.accentColor = null;
  if (data.bio === "") data.bio = null;
  if (data.heroImageUrl === "") data.heroImageUrl = null;
  if (data.instagramHandle === "") data.instagramHandle = null;
  if (data.googleReviewUrl === "") data.googleReviewUrl = null;
  if (data.hoursText === "") data.hoursText = null;
  if (data.addressStreet === "") data.addressStreet = null;
  if (data.addressCity === "") data.addressCity = null;
  if (data.addressRegion === "") data.addressRegion = null;
  if (data.addressPostal === "") data.addressPostal = null;
  // Optional style keys: "" means "clear it" (fall back to the page default).
  if (data.fontKey === "") data.fontKey = null;
  if (data.layoutStyle === "") data.layoutStyle = null;
  // Rewards welcome: blank clears the custom line.
  if (data.rewardsWelcome === "") data.rewardsWelcome = null;
  // Custom visit-noun: blank clears back to the industry default.
  if (data.serviceNoun === "") data.serviceNoun = null;
  // Booking policy: trimmed, blank text -> null, blank lines dropped. Blank
  // everything is OFF (nothing shown, nothing enforced).
  if (data.bookingPolicyText !== undefined) {
    data.bookingPolicyText = normalizeBookingPolicy({
      text: data.bookingPolicyText as string | null,
    }).text;
  }
  if (data.bookingPolicyChecklist !== undefined) {
    data.bookingPolicyChecklist = normalizeBookingPolicy({
      checklist: data.bookingPolicyChecklist as string[],
    }).checklist;
  }
  // Client note: trimmed, blank lines collapsed, blank -> null (shown nowhere).
  if (data.clientNote !== undefined) {
    data.clientNote = normalizeClientNote(data.clientNote as string | null);
  }
  // Email wording: the same cleaning, and no {token} we can't fill in - it
  // would reach every client as typed ("Hi {name}").
  for (const field of EMAIL_WORDING_FIELDS) {
    if (data[field] === undefined) continue;
    const raw = data[field] as string | null;
    const unknown = unknownEmailTokens(raw);
    if (unknown.length > 0) {
      res.status(400).json({ error: "unknown_email_token", field, tokens: unknown });
      return;
    }
    data[field] = field.endsWith("Subject") ? normalizeEmailSubject(raw) : normalizeEmailMessage(raw);
  }
  // When the new `gallery` payload is present, it's the source of truth: write
  // galleryItems (captions stripped to undefined when blank) and keep the legacy
  // galleryUrls column mirrored so a rollback still renders photos.
  if (gallery !== undefined) {
    const shopId = req.shop!.id;
    // What a photo shows and who did it: kept only when the id names THIS
    // shop's service or team member. A deleted service, or an id pasted from
    // somewhere else, just drops - it never reaches the page, let alone another
    // shop's booking link.
    const wanted = (pick: (g: NonNullable<typeof gallery>[number]) => string | null | undefined) => [
      ...new Set(gallery.map(pick).filter((v): v is string => Boolean(v))),
    ];
    const serviceIds = wanted((g) => g.serviceId);
    const staffIds = wanted((g) => g.staffId);
    const [ownServices, ownStaff] = await Promise.all([
      serviceIds.length
        ? prisma.service.findMany({ where: { shopId, id: { in: serviceIds } }, select: { id: true } })
        : Promise.resolve([]),
      staffIds.length
        ? prisma.staff.findMany({ where: { shopId, id: { in: staffIds } }, select: { id: true } })
        : Promise.resolve([]),
    ]);
    const isService = new Set(ownServices.map((s) => s.id));
    const isStaff = new Set(ownStaff.map((s) => s.id));
    // WHEN each photo went up - stamped here, never taken from the client. A
    // photo the shop already had keeps its date (or its lack of one: photos
    // from before dates existed stay undated); a new one is dated now.
    const datedBefore = new Map(readGallery(req.shop!).map((it) => [it.url, it.addedAt]));
    const now = new Date().toISOString();
    const items: GalleryItem[] = gallery.map((g) => {
      const addedAt = datedBefore.has(g.url) ? datedBefore.get(g.url) : now;
      return {
        url: g.url,
        ...(g.caption ? { caption: g.caption } : {}),
        ...(g.serviceId && isService.has(g.serviceId) ? { serviceId: g.serviceId } : {}),
        ...(g.staffId && isStaff.has(g.staffId) ? { staffId: g.staffId } : {}),
        ...(addedAt ? { addedAt } : {}),
      };
    });
    data.galleryItems = items;
    data.galleryUrls = items.map((g) => g.url);
  }
  // notifyPhone: blank clears it; otherwise it must be a valid number (it's the
  // SMS destination for lead alerts, so a bad value would silently never text).
  if (data.notifyPhone === "" || data.notifyPhone === null) {
    data.notifyPhone = null;
  } else if (data.notifyPhone !== undefined) {
    const normalized = toE164(data.notifyPhone as string);
    if (!normalized) {
      res.status(400).json({ error: "invalid_phone" });
      return;
    }
    data.notifyPhone = normalized;
  }
  // AI receptionist: acceptReceptionistTerms isn't a Shop column - it stamps
  // receptionistTermsAcceptedAt (once, first acceptance wins). Enabling without
  // an acceptance on record is rejected: the barber must acknowledge that the
  // AI can make scheduling mistakes (double-bookings, misses) and that
  // ChairBack isn't liable for them, BEFORE the AI ever touches their calendar.
  // Enabling requires the ENTITLEMENT, checked before anything is stamped: a
  // free shop could previously flip the toggle ON, the UI showed it running,
  // and nothing ever answered a text - the worst kind of broken. Disabling
  // stays always allowed, and the helper returns true when billing is off
  // (dev/self-host), so this gate is inert outside real billing.
  // The entitlement AND a base plan it may sit on (not Starter): see
  // hasReceptionistPlan.
  if (data.receptionistEnabled === true && !hasReceptionistPlan(req.shop!)) {
    res.status(409).json({ error: "receptionist_not_entitled" });
    return;
  }
  const acceptedNow = data.acceptReceptionistTerms === true;
  delete data.acceptReceptionistTerms;
  if (data.receptionistTone === "") data.receptionistTone = null;
  const alreadyAccepted = req.shop!.receptionistTermsAcceptedAt !== null;
  if (acceptedNow && !alreadyAccepted) {
    data.receptionistTermsAcceptedAt = new Date();
  }
  if (data.receptionistEnabled === true && !alreadyAccepted && !acceptedNow) {
    res.status(400).json({ error: "receptionist_terms_required" });
    return;
  }
  // Rewards switched ON from off: rewards start now, and a visit that ended
  // before this doesn't earn by itself (services/punch.ts). Saving "on" while
  // already on leaves the start where it is.
  if (data.rewardsEnabled === true && !req.shop!.rewardsEnabled) {
    data.rewardsStartedAt = new Date();
  }
  try {
    // 🔴 THE THRESHOLDS AND THE BADGES MOVE TOGETHER. Client.loyaltyTier is a
    // stored column, so writing new numbers without re-stamping every client
    // leaves badges asserting the OLD rules - silently, and on the customer's
    // own rewards page. One transaction, or neither.
    if (data.tierRules !== undefined && data.tierThresholds !== undefined) {
      // Two answers to "what does Gold take" in one request - refuse rather
      // than guess which one the owner meant.
      res.status(400).json({ error: "invalid_tier_rules", reason: "rules_and_thresholds" });
      return;
    }
    let tierRules: ReturnType<typeof rulesFromThresholds> | null = null;
    if (data.tierRules !== undefined) {
      const checked = validateTierRules(data.tierRules);
      if (!checked.ok) {
        res.status(400).json({ error: "invalid_tier_rules", reason: checked.error, tier: checked.tier });
        return;
      }
      data.tierRules = toStoredTierRules(checked.value);
      tierRules = checked.value;
    } else if (data.tierThresholds !== undefined) {
      const checked = validateTierThresholds(
        data.tierThresholds as Record<string, unknown>,
      );
      if (!checked.ok) {
        res
          .status(400)
          .json({ error: "invalid_tier_thresholds", reason: checked.error, tier: checked.tier });
        return;
      }
      data.tierThresholds = checked.value;
      // Plain visit counts replace any custom rules: the owner's latest answer
      // is the one in force, and a stale rule must not keep outranking it.
      data.tierRules = Prisma.DbNull;
      tierRules = rulesFromThresholds(checked.value);
    }
    if (tierRules) {
      const rules = tierRules;
      const shopId = req.shop!.id;
      let recompute: { clients: number; changed: number } = { clients: 0, changed: 0 };
      const updated = await runWithShop(shopId, async (tx) => {
        const row = await prisma.shop.update({ where: { id: shopId }, data });
        recompute = await recomputeLoyaltyTiers(shopId, rules, tx);
        return row;
      });
      res.json({ ...serializeShop(updated), tierRecompute: recompute });
      return;
    }

    const shop = await prisma.shop.update({
      where: { id: req.shop!.id },
      data,
    });
    res.json(serializeShop(shop));
  } catch (err) {
    // Unique violation on slug = someone else owns that handle.
    if ((err as { code?: string }).code === "P2002") {
      res.status(409).json({ error: "slug_taken" });
      return;
    }
    throw err;
  }
});

// Public shop page payload, by slug. No auth - this IS the public mini-site.
// Mounted with the rewards (public) rate limiter in app.ts.
// The "/-/" routes are registered BEFORE "/:slug" on purpose: express matches
// in order, and the "-" first segment can never be a real slug (SLUG_REGEX
// requires an alphanumeric start), so no shop handle can ever shadow them.
export const publicPageRouter: Router = Router();

// Resolve a custom domain to its shop slug - how the web app learns which
// shop's page to serve on that domain, and where its booking redirect goes.
// Looked up uncached on every visit (a cached answer outlives a renamed slug).
// Only shops with a live public page resolve; a disabled page 404s the domain
// rather than serving a dead page. Any other failure is NOT a 404 to the web:
// it shows a retry page instead of reading the domain as nobody's.
publicPageRouter.get("/-/by-domain/:host", async (req, res) => {
  const raw = String(req.params.host).toLowerCase().replace(/^www\./, "");
  // Same shape check the connect route enforces; garbage never hits the DB.
  if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(raw)) {
    res.status(400).json({ error: "invalid_host" });
    return;
  }
  // A shop subdomain (`handle.getchairback.com`) names its shop by itself, but
  // resolves only while switched on and while the shop's ATTACHED host is
  // exactly this one - a renamed shop's old name stops resolving with it.
  const subSlug = apiEnv().SHOP_SUBDOMAINS_ENABLED ? slugFromShopSubdomain(raw) : null;
  if (subSlug !== null) {
    const sub = await prisma.shop.findUnique({
      where: { subdomainHost: raw },
      select: { slug: true, publicPageEnabled: true },
    });
    if (!sub || !sub.publicPageEnabled || sub.slug !== subSlug) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    res.json({ slug: sub.slug });
    return;
  }
  const shop = await prisma.shop.findUnique({
    where: { customDomain: raw },
    select: { slug: true, publicPageEnabled: true, customDomainVerifiedAt: true },
  });
  // 🔴 UNVERIFIED MEANS NOBODY GOES ANYWHERE. Until this shop has proven it
  // controls the domain (the TXT ownership record) AND the apex points here,
  // the claim is just a row. Resolving it before that is how a domain whose
  // real owner pointed DNS at us - by following our own instructions - sent
  // their visitors to whichever shop had typed the name in first.
  if (!shop || !shop.publicPageEnabled || !shop.slug || !shop.customDomainVerifiedAt) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  res.json({ slug: shop.slug });
});

// Every live public page, for the web sitemap - the piece that makes shop
// pages DISCOVERABLE (nothing else on the crawlable web links /s/[slug], so
// without this Google may simply never find a shop). updatedAt gives crawlers
// a real lastModified signal.
publicPageRouter.get("/-/sitemap", async (_req, res) => {
  const shops = await prisma.shop.findMany({
    where: { publicPageEnabled: true, slug: { not: null } },
    select: { slug: true, updatedAt: true },
    orderBy: { createdAt: "asc" },
    // Far above the shop count for years; revisit pagination past ~40k shops
    // (the sitemap protocol's own cap is 50k URLs per file).
    take: 40_000,
  });
  res.json({
    shops: shops.map((s) => ({
      slug: s.slug,
      updatedAt: s.updatedAt.toISOString(),
    })),
  });
});

publicPageRouter.get("/:slug", async (req, res) => {
  const slug = String(req.params.slug).toLowerCase();
  const shop = await prisma.shop.findUnique({ where: { slug } });
  if (!shop) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  if (!shop.publicPageEnabled) {
    // Still a 404 - nothing of the page is served - but it says the page is
    // HIDDEN, with the shop's name, so the client holding the shop's own link
    // reads "<shop> isn't taking online bookings right now" instead of "that
    // page doesn't exist". A shop's links all died that way, and nobody could
    // tell it was one switch. The name only: no bio, no menu, no contact, and
    // only to someone who already has this exact link.
    res.status(404).json({
      error: "page_hidden",
      name: shop.name,
      booksHere: shop.bookingMode === "native",
    });
    return;
  }
  const now = new Date();
  // 🔴 A CARD NEEDS WORDS. Only APPROVED reviews are ever public, and of those
  // only the ones that say something become cards (Drick: "only show the ones
  // with words") - a star-only rating made a card with nothing to read. They
  // are still real ratings, so the average and the count below cover EVERY
  // approved one, text or not - which is why the page labels that number
  // "ratings", not "reviews".
  // Blank text never reaches the column (the submit route stores it as null),
  // so `not: null` is the whole of "has words".
  const writtenReviews = { shopId: shop.id, status: "APPROVED", body: { not: null } };
  // The menu and the team as a client may see them, for the page designs that
  // show services (Lookbook, Profile) and who did the work. Only for a shop
  // that books here: its booking page already publishes exactly these, while a
  // shop that books elsewhere may never have kept its list here up to date.
  const booksHere = shop.bookingMode === "native";
  const [rewards, approvedReviews, ratingAgg, promotions, writtenCount, services, staff] = await Promise.all([
    // Rewards off = the public page simply has no rewards section (no empty
    // card, no dead copy) - everything else renders as usual.
    shop.rewardsEnabled
      ? prisma.reward.findMany({
          where: { shopId: shop.id, active: true },
          orderBy: [{ sortOrder: "asc" }, { punchCost: "asc" }],
          select: { id: true, name: true, description: true, emoji: true, punchCost: true },
        })
      : Promise.resolve([]),
    // The cards. Newest first, capped.
    prisma.review.findMany({
      where: writtenReviews,
      orderBy: { createdAt: "desc" },
      take: 30,
      select: { id: true, rating: true, body: true, authorName: true, createdAt: true },
    }),
    // The stars: every approved rating, with or without words.
    prisma.review.aggregate({
      where: { shopId: shop.id, status: "APPROVED" },
      _avg: { rating: true },
      _count: true,
    }),
    // Live deals - the one rule every client surface shares.
    livePromotions(prisma, shop.id, now),
    // How many cards there are in all - the list above is capped.
    prisma.review.count({ where: writtenReviews }),
    booksHere
      ? prisma.service.findMany({
          where: { shopId: shop.id, ...PUBLIC_SERVICE },
          orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
          select: { id: true, name: true, description: true, imageUrl: true, durationMin: true, price: true },
        })
      : Promise.resolve([]),
    booksHere
      ? prisma.staff.findMany({
          where: { shopId: shop.id, active: true },
          orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
          select: { id: true, name: true, imageUrl: true },
        })
      : Promise.resolve([]),
  ]);
  const publicServiceIds = new Set(services.map((s) => s.id));
  const activeStaffIds = new Set(staff.map((s) => s.id));
  res.json({
    name: shop.name,
    slug: shop.slug,
    // The shop's own domain, ONLY once proven (the TXT ownership record) - null
    // before that and for every shop without one. A visit redirected from a
    // custom domain carries that domain, and the page refuses to render unless
    // the shop at this slug is the one that owns it: a slug can change hands,
    // a verified domain cannot (see web lib/customDomainGuard.ts).
    customDomain: shop.customDomainVerifiedAt ? shop.customDomain : null,
    bio: shop.bio,
    // For vertical-correct copy on the page + OG description ("book your next
    // cut" is wrong for a nail studio). serviceNoun is the shop's custom word
    // when set (see serviceNounForShop).
    industry: shop.industry,
    serviceNoun: shop.serviceNoun,
    // The shop's AI text line, for the "text us to book" block. Exposed ONLY
    // when a text would actually be answered: the same gate inbound.ts uses to
    // decide whether to reply, AND the shop owning its own number. A shop on
    // the shared platform line is deliberately excluded - inbound routing there
    // resolves the shop from the SENDER's phone, so a brand-new visitor (the
    // whole audience of this page) could not be routed and would text into
    // silence. Premium AI provisions a dedicated number on purchase.
    receptionistNumber:
      shop.twilioNumber && receptionistEnabledForShop(shop, { now })
        ? shop.twilioNumber
        : null,
    theme: shop.theme,
    logoUrl: shop.logoUrl,
    heroImageUrl: shop.heroImageUrl,
    accentColor: shop.accentColor,
    instagramHandle: shop.instagramHandle,
    googleReviewUrl: shop.googleReviewUrl,
    hoursText: shop.hoursText,
    // The address for the LocalBusiness JSON-LD (local SEO) - as a STRANGER
    // may see it. This payload is unauthenticated and feeds the indexable
    // /s/[slug] page, so a shop that keeps its address private sends its city
    // and region only: street and ZIP are null here, and stay in the columns
    // for the booked-client surfaces that read them directly.
    ...publicShopAddress(shop),
    pageDesign: pageDesignFor(shop.pageDesign),
    gallery: readGallery(shop).map((it) => publicGalleryItem(it, publicServiceIds, activeStaffIds)),
    services: services.map((s) => ({ ...s, price: s.price === null ? null : Number(s.price) })),
    staff,
    fontKey: shop.fontKey,
    layoutStyle: shop.layoutStyle,
    sectionOrder: readSectionOrder(shop.sectionOrder),
    // The barber's choice to leave the services menu off the page.
    showServices: shop.pageShowsServices,
    // The barber's choice to offer Directions (off unless turned on).
    showDirections: shop.pageShowsDirections,
    // The barber chose the original look over the new page.
    originalLayout: shop.pageOriginalLayout,
    bookingUrl: shop.bookingUrl,
    // When native booking is on, the page CTA points at /book/[slug] instead of
    // the external bookingUrl, and the lead form is hidden.
    bookingMode: shop.bookingMode,
    // notifyPhone is intentionally NOT exposed - it's the barber's private number.
    takesRequests: shop.takesRequests,
    waitlistEnabled: shop.waitlistEnabled,
    punchesPerVisit: shop.punchesPerVisit,
    rewardsEnabled: shop.rewardsEnabled,
    // Tiers are part of rewards: with rewards off this PUBLIC payload says
    // nothing about them, the same way it carries no reward menu.
    tierPerks: shop.rewardsEnabled ? parseTierPerks(shop.tierPerks) : {},
    tierThresholds: shop.rewardsEnabled ? parseTierThresholds(shop.tierThresholds) : null,
    rewards,
    promotions,
    reviews: approvedReviews.map((r) => ({
      id: r.id,
      rating: r.rating,
      body: r.body,
      authorName: r.authorName,
      createdAt: r.createdAt.toISOString(),
    })),
    // Summary for the star header. avgRating is null when there are no reviews.
    reviewSummary: {
      // Every approved RATING, star-only ones included.
      count: ratingAgg._count,
      avgRating: ratingAgg._avg.rating ?? null,
      // How many of those have words - the ones that can be cards, and what
      // the page's structured data calls reviews. Not `reviews.length`: that
      // list stops at 30.
      writtenCount,
    },
    // Provider of the Month, while it is still showing (config/providerAward):
    // who, how and why, written by ChairBack. Null almost always.
    award: await publicAwardFor(shop.id),
  });
});

// Lead from the public page's "Request an appointment" form. UNauthenticated:
// the slug resolves the shop. The insert uses plain prisma (connection owner, no
// SET ROLE) so it bypasses FORCE RLS - the same path the public rewards/Twilio
// writes use. Tighter rate limit than the page read (anti-spam).
const requestSchema = z
  .object({
    firstName: z.string().trim().min(1).max(80),
    lastName: z.string().trim().max(80).optional().or(z.literal("")),
    phone: z.string().trim().max(40).optional().or(z.literal("")),
    email: z.string().trim().email().max(200).optional().or(z.literal("")),
    message: z.string().trim().max(1000).optional().or(z.literal("")),
    preferredTime: z.string().trim().max(200).optional().or(z.literal("")),
  })
  .strict()
  // Need at least one way to reach the client back.
  .refine((d) => Boolean(d.phone?.trim()) || Boolean(d.email?.trim()), {
    message: "Provide a phone or email so they can reach you back.",
    path: ["phone"],
  });

publicPageRouter.post("/:slug/request", leadLimiter, async (req, res) => {
  const parsed = requestSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "invalid_input", issues: parsed.error.issues });
    return;
  }
  const slug = String(req.params.slug).toLowerCase();
  const shop = await prisma.shop.findUnique({ where: { slug } });
  // 404 unless the page is live AND it shows the request form - the same rule
  // the page renders by (bookingLinks.ts), so a shop with no way to book takes
  // requests even with the switch off, and a ChairBack-booking shop takes none.
  if (!shop || !shop.publicPageEnabled || !showsRequestForm(shop)) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  const d = parsed.data;
  await prisma.appointmentRequest.create({
    data: {
      shopId: shop.id,
      firstName: d.firstName,
      lastName: d.lastName || null,
      // Store E.164 when parseable, else the raw input (still useful to the barber).
      phone: toE164(d.phone) ?? (d.phone?.trim() || null),
      email: d.email || null,
      message: d.message || null,
      preferredTime: d.preferredTime || null,
    },
  });

  // Best-effort barber alerts. A failed/absent notify must never fail the lead -
  // it's already saved and will show in the dashboard inbox.
  const contact = toE164(d.phone) ?? d.email ?? "no contact info";
  const note = d.message ? `: ${d.message}` : "";
  const body = `New appointment request at ${shop.name} from ${d.firstName} (${contact})${note}`;
  // SMS leg. Honors DRY_RUN so "no SMS sends" holds for EVERY outbound path,
  // not just the nudge engine - this texts the barber's own number, but it's
  // still a real (billable) send.
  if (shop.notifyPhone) {
    if (apiEnv().DRY_RUN || !smsEnabled()) {
      logger.info(
        { shopId: shop.id, to: shop.notifyPhone },
        "lead notify SMS not sent (dry-run or texting off)",
      );
    } else {
      try {
        await getMessageProvider().send({ to: shop.notifyPhone, body });
      } catch (err) {
        logger.error({ err, shopId: shop.id }, "lead notify SMS failed");
      }
    }
  }
  // Native-app leg: every device the owner registered in the iOS dashboard app.
  // No-op when none are registered; sendPushToUser honors DRY_RUN internally
  // and never throws.
  await sendPushToUser({
    userId: shop.ownerId,
    shopId: shop.id,
    payload: {
      title: "New appointment request",
      body,
      url: `${apiEnv().APP_BASE_URL}/dashboard/requests`,
      tag: "appt-request",
    },
  });

  res.status(201).json({ ok: true });
});

// Join the waitlist from the public booking page. UNauthenticated (slug resolves
// the shop). Same trust model as the lead form: plain-prisma insert (connection
// owner, bypasses FORCE RLS). serviceId/staffId are captured when the join comes
// from a fully-booked day so the barber knows exactly what the customer wants.
//
// 🔑 PREFERENCES ARE STRUCTURED NOW. This used to take `preferredTime` as free
// text ("Sat morning") for a human to read. That is unmatchable: the matcher in
// a later phase has to ask "does this freed 10:15 slot fit anyone", and no
// parser answers "whenever really". A window is a date part and a time part
// where NULL means ANY on each half independently - exactly the shape PR A
// migrated all 118 existing entries into, so they behave as they always did.
//
// preferredTime is still accepted and still stored: it is the barber-visible
// note on those live rows, and dropping it would blank their dashboard.
const windowSchema = z
  .object({
    startDate: z.string().trim().max(10).nullable().default(null),
    endDate: z.string().trim().max(10).nullable().default(null),
    startMin: z.number().int().min(0).max(1440).nullable().default(null),
    endMin: z.number().int().min(0).max(1440).nullable().default(null),
  })
  .strict();

const waitlistSchema = z
  .object({
    firstName: z.string().trim().min(1).max(80),
    // A last name OR an Instagram handle - checkTellApart below, the rule every
    // self-signup shares. Loose here so the refusal can name the reason.
    lastName: z.string().trim().max(80).optional().or(z.literal("")),
    instagram: z.string().trim().max(200).optional().or(z.literal("")),
    phone: z.string().trim().max(40).optional().or(z.literal("")),
    email: z.string().trim().email().max(200).optional().or(z.literal("")),
    serviceId: z.string().trim().max(60).optional().or(z.literal("")),
    staffId: z.string().trim().max(60).optional().or(z.literal("")),
    preferredTime: z.string().trim().max(200).optional().or(z.literal("")),
    note: z.string().trim().max(1000).optional().or(z.literal("")),
    // Absent = an older client, or a browser that could not tell us. The shop's
    // own zone is the fallback, which is what every existing row uses.
    timezone: z.string().trim().max(64).optional().or(z.literal("")),
    // Absent = one "Any date / Any time" window, i.e. exactly today's behaviour.
    windows: z.array(windowSchema).max(MAX_WINDOWS).optional(),
    // 🔴 Must be explicitly true. An absent field is NOT consent.
    smsConsent: z.boolean().optional().default(false),
  })
  .strict()
  .refine((d) => Boolean(d.phone?.trim()) || Boolean(d.email?.trim()), {
    message: "Provide a phone or email so they can reach you back.",
    path: ["phone"],
  });

publicPageRouter.post("/:slug/waitlist", waitlistLimiter, async (req, res) => {
  const parsed = waitlistSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "invalid_input", issues: parsed.error.issues });
    return;
  }
  const slug = String(req.params.slug).toLowerCase();
  const shop = await prisma.shop.findUnique({ where: { slug } });
  // 404 unless the page is live AND the barber turned the waitlist on.
  if (!shop || !shop.publicPageEnabled || !shop.waitlistEnabled) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  const d = parsed.data;
  const now = new Date();

  // 🔴 Asked of EVERY joiner, a returning client included. The form is
  // unauthenticated: exempting a phone already on file would let a stranger
  // learn whose number the shop holds from which answer comes back.
  const who = checkTellApart({ lastName: d.lastName, instagram: d.instagram });
  if (!who.ok) {
    res.status(400).json(tellApartRefusal(who.code));
    return;
  }

  // The customer's own zone decides what "Saturday morning" means. Anything
  // unparseable falls back to the shop's rather than 400-ing a join over a
  // browser quirk - a wrong-but-close zone still books haircuts.
  const timezone =
    d.timezone && isValidTimezone(d.timezone) ? d.timezone : shop.timezone;

  const windows = d.windows?.length ? d.windows : [ANY_WINDOW];
  // Validated against the SHOP's today: the horizon is about the shop's
  // calendar, not the customer's.
  const bad = validateWindows(windows, shopLocalDate(now, shop.timezone));
  if (bad) {
    res.status(400).json({ error: "invalid_window", code: bad.code, index: bad.index });
    return;
  }

  const phone = toE164(d.phone) ?? (d.phone?.trim() || null);
  const email = d.email || null;
  // 🔴 ONLY THIS SHOP'S, AND ONLY WHAT A CLIENT MAY PICK. These arrive from an
  // unauthenticated form and used to be stored as sent: another shop's id, a
  // retired service, or a hidden one (engines/serviceVisibility.ts) all landed
  // on the entry. One that doesn't check out reads as "any" - the join still
  // happens (a page left open while a service was retired is not the
  // client's fault), it just carries no preference it could not have had.
  const [serviceOk, staffOk] = await Promise.all([
    d.serviceId
      ? prisma.service.findFirst({
          where: { id: d.serviceId, shopId: shop.id, ...PUBLIC_SERVICE },
          select: { id: true },
        })
      : null,
    d.staffId
      ? prisma.staff.findFirst({ where: { id: d.staffId, shopId: shop.id, active: true }, select: { id: true } })
      : null,
  ]);
  const serviceId = serviceOk?.id ?? null;
  const staffId = staffOk?.id ?? null;

  // A client the shop blocked from booking can't queue for a time either.
  // After every check that does not depend on who is joining, before anything
  // is written - the same place the booking page asks
  // (services/clientBookingBlock.ts). The sentence is the customer's whole
  // answer: the forms show a refusal's `message` as it is.
  if (await bookingBlockedFor(prisma, shop.id, { phone, email })) {
    res.status(403).json({
      error: CONTACT_SHOP_ERROR,
      message: "We can't add you to the waitlist online. Please contact the shop.",
    });
    return;
  }

  const dedupeKey = joinFingerprint({ phone, email, serviceId, staffId, windows });
  const { token, hash } = mintCancelToken();

  // 🔴 "Any Date" is a FIXED window, fixed NOW: [join date .. join date + 14]
  // in the customer's own zone - Acuity's "any opening in the next 14 days",
  // stored CONCRETE so matching only ever range-checks what was written here
  // and never re-derives eligibility from the offer moment. Past the stored
  // end date the entry stops matching; phase F marks it EXPIRED. From this
  // point on, NULL dates in storage exclusively mean the grandfathered
  // pre-materialization rows (the 118 backfilled + earlier joins), which stay
  // eligible until phase F's deliberate legacy policy.
  //
  // The dedupe fingerprint above deliberately hashed the RAW shape: "any
  // date" joined Monday and "any date" joined Tuesday are the SAME standing
  // request while one is active - materialized dates in the key would let
  // the same person re-join daily into multiple queue positions.
  const joinDate = shopLocalDate(now, timezone);
  const storedWindows = windows.map((w) =>
    w.startDate === null && w.endDate === null
      ? {
          ...w,
          startDate: joinDate,
          endDate: addDaysToDateKey(joinDate, ANY_DATE_HORIZON_DAYS),
        }
      : w,
  );

  try {
    // 🔑 One transaction so the entry and its audit row land together. The
    // audit write throws on failure by design (phase F1): a join we cannot
    // account for should not have happened. In practice the insert has no
    // constraints to violate, so the only thing that fails it is a database
    // outage - which was failing the join anyway.
    await prisma.$transaction(async (tx) => {
      // Who is this, if we can tell, and where do they sit in the queue?
      // One rule, stated once (engines/waitlistClientLink.ts): the single
      // non-archived client in this shop with this exact number. No link when
      // there is no number, no match, or more than one - a guess would
      // attribute one person's standing to another, and no link costs nothing
      // because the offer scan still falls back to the same phone lookup.
      //
      // 🔴 tierRank is READ HERE AND FROZEN. Reaching Gold tomorrow does not
      // move this row up today's queue; it counts the next time they join.
      //
      // 🔴 AND A TYPED NUMBER CARRIES NO TIER. This form is unauthenticated:
      // anyone can type a Gold client's number. It still links (that grants
      // nothing); the rank is the no-standing one.
      const { clientId, tierRank } = await resolveWaitlistClient(tx, shop.id, phone, { contact: "typed" });
      const entry = await tx.waitlistEntry.create({
        data: {
          shopId: shop.id,
          firstName: d.firstName,
          lastName: who.lastName,
          instagram: who.instagram,
          phone,
          email,
          clientId,
          tierRank,
          serviceId,
          staffId,
          preferredTime: d.preferredTime || null,
          note: d.note || null,
          timezone,
          dedupeKey,
          cancelTokenHash: hash,
          ...consentFields({ smsConsent: d.smsConsent, phone, now }),
          windows: {
            create: storedWindows.map((w) => ({
              shopId: shop.id,
              startDate: w.startDate,
              endDate: w.endDate,
              startMin: w.startMin,
              endMin: w.endMin,
            })),
          },
        },
        select: { id: true },
      });
      await recordWaitlistEvent(tx, {
        shopId: shop.id,
        entryId: entry.id,
        type: "entry.joined",
        actor: CUSTOMER_ACTOR,
        metadata: {
          source: "public",
          windowCount: storedWindows.length,
          // Whether the customer picked "Any date" and we fixed it to a
          // concrete 14-day span. A count and a flag - never the dates.
          anyDateMaterialized: windows.some(
            (w) => w.startDate === null && w.endDate === null,
          ),
          smsConsent: Boolean(d.smsConsent),
        },
      });
    });
  } catch (err) {
    // 🔑 The partial unique index did its job: this person already holds an
    // active place for this exact request. Answered as success rather than an
    // error - from the customer's side they ARE on the list, and telling them
    // otherwise invites a second tap that cannot succeed either.
    const dup =
      err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
    if (dup) {
      logger.info({ shopId: shop.id }, "waitlist duplicate join ignored");
      // The collision names an entry we can identify - record the second
      // attempt against it. Best-effort and AFTER the response decision: the
      // customer is already on the list, so nothing here may change what they
      // are told. The extra read happens only on the duplicate path.
      const existing = await prisma.waitlistEntry
        .findFirst({
          where: { shopId: shop.id, dedupeKey, status: { in: [...ACTIVE_WAITLIST_STATUSES] } },
          select: { id: true },
        })
        .catch(() => null);
      if (existing) {
        await recordWaitlistEventBestEffort({
          shopId: shop.id,
          entryId: existing.id,
          type: "entry.join_deduped",
          actor: CUSTOMER_ACTOR,
          metadata: { source: "public", code: "already_waiting" },
        });
      }
      // 🔴 BYTE-IDENTICAL to a fresh join - same status, same body. Answering
      // 200 {duplicate:true} while a new join answered 201 {id,...} turned
      // this endpoint into an enumeration oracle: probe phone numbers, learn
      // who is on a shop's waitlist. The customer cannot tell either way, and
      // does not need to: they ARE on the list.
      res.status(201).json({ ok: true });
      return;
    }
    throw err;
  }

  // Best-effort barber alert (identical to the lead form). Never fails the join.
  const contact = phone ?? email ?? "no contact info";
  // The whole name and the handle: the detail the join now requires is the
  // detail that tells this Mike from the last one, straight from the alert.
  const joiner =
    [d.firstName, who.lastName].filter(Boolean).join(" ") + (who.instagram ? ` @${who.instagram}` : "");
  const body = `New waitlist join at ${shop.name} from ${joiner} (${contact})`;
  if (shop.notifyPhone) {
    if (apiEnv().DRY_RUN || !smsEnabled()) {
      logger.info(
        { shopId: shop.id, to: shop.notifyPhone },
        "waitlist notify SMS not sent (dry-run or texting off)",
      );
    } else {
      try {
        await getMessageProvider().send({ to: shop.notifyPhone, body });
      } catch (err) {
        logger.error({ err, shopId: shop.id }, "waitlist notify SMS failed");
      }
    }
  }
  await sendPushToUser({
    userId: shop.ownerId,
    shopId: shop.id,
    payload: {
      title: "New waitlist join",
      body,
      url: `${apiEnv().APP_BASE_URL}/dashboard/booking`,
      tag: "waitlist-join",
    },
  });

  // 🔴 EMAIL ONLY, and only when we have an address. Customer SMS stays off
  // until 10DLC clears. Joining by email alone must keep working, so the send
  // is never a precondition of the join succeeding.
  if (email) {
    await sendWaitlistConfirmation({
      to: email,
      firstName: d.firstName,
      shopName: shop.name,
      serviceLabel: null,
      // What was STORED, not what was typed: an Any-Date join reads back as
      // its real eligibility window, so the customer knows when it ends.
      windows: storedWindows,
      cancelToken: token,
    });
  }

  // Deliberately bare: see the duplicate branch above. `id` and `emailed`
  // would each be a tell, and the form needs neither - it knows whether it
  // supplied an email.
  res.status(201).json({ ok: true });
});

// Self-service cancellation from the emailed link. UNauthenticated by design:
// the token IS the credential, which is why only its sha256 is ever stored.
//
// 🔑 MARKS, NEVER DELETES. The row is the barber's record that someone wanted a
// slot, and the consent evidence hangs off it. REMOVED is an existing status
// the dashboard already understands.
publicPageRouter.post("/waitlist/cancel/:token", waitlistLimiter, async (req, res) => {
  const token = String(req.params.token ?? "");
  // Constant response whatever happens: this endpoint takes a bearer secret and
  // must not become an oracle for which tokens exist.
  if (!token || token.length > 200) {
    res.json({ ok: true });
    return;
  }
  // 🔴 LEAVING FREES THE TIME. The entry's live hold, if it has one, is let
  // go in the same transaction and offered to the next person once it
  // commits (engines/waitlistOffer.ts leaveWaitlistEntry). It used to stay
  // live for up to half an hour, still bookable by someone who had left.
  const { left, advanced } = await leaveWaitlistEntry({
    where: { cancelTokenHash: sha256Hex(token) },
    source: "cancel_link",
  });
  // Still no shop id in the log line - an unauthenticated endpoint holding a
  // bearer secret stays a constant.
  logger.info({ cancelled: left ? 1 : 0, advanced }, "waitlist self-cancel");
  res.json({ ok: true });
});

// Customer review from the public page. UNauthenticated (slug resolves the shop);
// the insert uses plain prisma (connection owner, bypasses FORCE RLS) like the
// lead form. Approve-first: lands as PENDING and is invisible publicly until the
// barber approves it. Anti-spam limit.
//
// Rating 1-5 and a NAME are required - a name or a nickname, the reviewer's
// choice (Drick: "make people's name / nickname mandatory"). Whitespace is
// not a name: it trims to nothing and fails min(1). Text stays optional: a
// star-only rating still counts toward the shop's average, it just never
// shows as a card on the page (see GET /:slug).
const reviewSchema = z
  .object({
    rating: z.coerce.number().int().min(1).max(5),
    body: z.string().trim().max(1000).optional().or(z.literal("")),
    authorName: z.string().trim().min(1).max(80),
  })
  .strict();

publicPageRouter.post("/:slug/review", leadLimiter, async (req, res) => {
  const parsed = reviewSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "invalid_input", issues: parsed.error.issues });
    return;
  }
  const slug = String(req.params.slug).toLowerCase();
  const shop = await prisma.shop.findUnique({ where: { slug } });
  // Anyone can review a LIVE page; no takesRequests gate. 404 a disabled page.
  if (!shop || !shop.publicPageEnabled) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  const d = parsed.data;

  // 🔴 THE REVIEW AND THE PROMISE TO ANNOUNCE IT COMMIT TOGETHER, OR NEITHER
  // DOES. This used to be a create followed by an inline Twilio call to
  // `shop.notifyPhone`, which failed three ways at once for a shop with no
  // notify phone: the only branch that could send was never entered, no push
  // was ever attempted, and nothing recorded that a notification had been
  // owed. Nine reviews went unannounced with no evidence to find afterwards.
  //
  // 🔴 NOT ONE BYTE OF NETWORK I/O INSIDE THIS TRANSACTION. Everything in
  // `enqueueReviewNotifications` is a read or a write on `tx`; a provider call
  // in here would hold a pooled database connection open for the length of a
  // round-trip to somebody else's service, and a provider that hangs would
  // become a connection-pool outage in this one. The sending happens after the
  // commit, from a worker that can retry it.
  const review = await prisma.$transaction(async (tx) => {
    const created = await tx.review.create({
      data: {
        shopId: shop.id,
        rating: d.rating,
        // 🔴 Blank text is stored as NULL, never as "" or spaces (the schema
        // trims first). The public list's "has words" test is `body: { not:
        // null }`, so this line is what keeps an empty card off the page.
        body: d.body || null,
        authorName: d.authorName,
        // status defaults to PENDING - barber must approve before it shows.
      },
    });
    await enqueueReviewNotifications(tx, { shopId: shop.id, reviewId: created.id });
    return created;
  });

  // Wake the worker for this review's rows specifically, so a barber hears in
  // seconds rather than on the next minute's tick. Deliberately NOT awaited:
  // the customer who just left a review must not wait on a barber's SMS, and
  // the scheduled pass is the backstop if this process dies mid-send.
  void trackBackgroundWork(kickReviewNotifications(review.id));

  res.status(201).json({ ok: true });
});

/**
 * What saving these tier rules WOULD do: how many clients hold each tier now
 * and how many would under the draft, and how many badges would move.
 *
 * 🔴 READ-ONLY. Nothing is stored - not the rules, not a badge, not a punch,
 * not a message. It is the save's own evaluation (previewLoyaltyTiers shares
 * evaluateTiers with recomputeLoyaltyTiers), counted instead of written, so
 * the preview and the "N moved tier" after a save cannot disagree.
 *
 * OWNER/MANAGER only, like the save: a barber seat cannot change the ladder,
 * and the counts describe every client at the shop. Shop comes from the
 * session (requireShop), never from the body.
 */
shopsRouter.post(
  "/me/tier-rules/preview",
  requireUser,
  requireShop,
  requireManager,
  requireActiveAccess,
  async (req, res) => {
    const parsed = z.object({ tierRules: tierRulesSchema }).strict().safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_input", issues: parsed.error.issues });
      return;
    }
    const checked = validateTierRules(parsed.data.tierRules);
    if (!checked.ok) {
      res.status(400).json({ error: "invalid_tier_rules", reason: checked.error, tier: checked.tier });
      return;
    }
    res.json(await previewLoyaltyTiers(req.shop!.id, checked.value));
  },
);

// Danger zone: delete the shop and ALL its data (clients, visits, punches,
// nudges, Acuity connection) via cascading deletes. Requires the shop name as
// a typed confirmation to prevent accidents.
shopsRouter.delete("/me", requireUser, requireShop, requireOwner, async (req, res) => {
  // Same rule as deleting an account: the name, ignoring case and the space
  // iOS predictive text adds. Exact matching refused "Cherncuts " for
  // "cherncuts" while the screen showed a perfect match.
  const confirm = String(req.body?.confirm ?? "").trim().toLowerCase();
  if (confirm !== req.shop!.name.trim().toLowerCase()) {
    res.status(400).json({ error: "confirm_mismatch" });
    return;
  }
  await prisma.shop.delete({ where: { id: req.shop!.id } });
  res.json({ ok: true });
});

/**
 * The confirmation or reminder email exactly as a client would get it, with
 * the wording being typed and a sample booking - nothing is saved or sent.
 * Built by the same builder as the real one (services/clientEmailPreview.ts),
 * so the preview cannot promise an email we don't send.
 */
shopsRouter.post(
  "/me/email-preview",
  requireUser,
  requireShop,
  requireManager,
  requireActiveAccess,
  async (req, res) => {
    const parsed = z
      .object({
        kind: z.enum(CLIENT_EMAIL_KINDS),
        subject: z.string().max(EMAIL_SUBJECT_MAX).nullish(),
        message: z.string().max(EMAIL_MESSAGE_MAX).nullish(),
        showPrice: z.boolean(),
      })
      .strict()
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_input", issues: parsed.error.issues });
      return;
    }
    res.json(await previewClientEmail(req.shop!.id, parsed.data));
  },
);

// SMS template preview (sample-rendered, no real client).
shopsRouter.post("/me/sms-preview", requireUser, requireShop, requireActiveAccess, (req, res) => {
  const template = typeof req.body?.template === "string" ? req.body.template : null;
  res.json({
    preview: previewNudgeBody(
      template,
      req.shop!.name,
      // The link the real message carries (bookingLinks.ts), not the raw column.
      messageBookingUrl(req.shop!, apiEnv().APP_BASE_URL),
      req.shop!.industry,
      req.shop!.serviceNoun,
    ),
  });
});

function serializeShop(shop: {
  id: string;
  name: string;
  timezone: string;
  industry: string;
  serviceNoun: string | null;
  bookingUrl: string | null;
  punchesPerVisit: number;
  nudgeBufferDays: number;
  dailySendCap: number;
  smsTemplate: string | null;
  rebookWindowDays: number;
  logoUrl: string | null;
  accentColor: string | null;
  plan: string;
  slug: string | null;
  publicPageEnabled: boolean;
  studentStatus: string | null;
  customDomain: string | null;
  customDomainVerifiedAt: Date | null;
  subdomainHost: string | null;
  theme: string;
  pageDesign: string;
  bio: string | null;
  heroImageUrl: string | null;
  instagramHandle: string | null;
  googleReviewUrl: string | null;
  hoursText: string | null;
  addressStreet: string | null;
  addressCity: string | null;
  addressRegion: string | null;
  addressPostal: string | null;
  addressPrivate: boolean;
  galleryUrls: string[];
  galleryItems: unknown;
  fontKey: string | null;
  layoutStyle: string | null;
  sectionOrder: string[];
  pageShowsServices: boolean;
  pageShowsDirections: boolean;
  pageOriginalLayout: boolean;
  rewardsWelcome: string | null;
  rewardsSections: string[];
  takesRequests: boolean;
  waitlistEnabled: boolean;
  offersEnabled: boolean;
  onboardingCompletedAt: Date | null;
  walkInEnabled: boolean;
  walkInAcceptingNow: boolean;
  slotOpenedTextsEnabled: boolean;
  requireBookingApproval: boolean;
  approveNewClients: boolean;
  pushReminder24hEnabled: boolean;
  pushReminder2hEnabled: boolean;
  notifyPhone: string | null;
  rewardsEnabled: boolean;
  loyaltyTextsEnabled: boolean;
  bookingMode: string;
  bookingLeadMinutes: number;
  bookingMaxDays: number;
  bookingBufferMin: number;
  rescheduleCutoffHours: number;
  customerCanReschedule: boolean;
  customerCanCancel: boolean;
  cancelCutoffHours: number;
  bookingGroupsFirst: boolean;
  bookingPolicyText: string | null;
  bookingPolicyChecklist: string[];
  clientNote: string | null;
  confirmEmailSubject: string | null;
  confirmEmailMessage: string | null;
  reminderEmailSubject: string | null;
  reminderEmailMessage: string | null;
  emailShowPrice: boolean;
  receptionistEnabled: boolean;
  receptionistTone: string | null;
  receptionistTermsAcceptedAt: Date | null;
  aiTrialEndsAt: Date | null;
  receptionistSubscriptionStatus: string;
  receptionistCompAccess: boolean;
  subscriptionStatus: string;
  trialEndsAt: Date | null;
  compAccess: boolean;
  twilioNumber: string | null;
  tierPerks: unknown;
  tierThresholds: unknown;
  tierRules: unknown;
  autoFillEnabled: boolean;
} & AutoFillGateShop) {
  // Note: webhookSecret is intentionally NOT exposed to the client.
  return {
    id: shop.id,
    name: shop.name,
    timezone: shop.timezone,
    industry: shop.industry,
    serviceNoun: shop.serviceNoun,
    bookingUrl: shop.bookingUrl,
    punchesPerVisit: shop.punchesPerVisit,
    nudgeBufferDays: shop.nudgeBufferDays,
    dailySendCap: shop.dailySendCap,
    smsTemplate: shop.smsTemplate,
    rebookWindowDays: shop.rebookWindowDays,
    logoUrl: shop.logoUrl,
    accentColor: shop.accentColor,
    plan: shop.plan,
    slug: shop.slug,
    publicPageEnabled: shop.publicPageEnabled,
    // "enrolled" = a student business: free, and the page above is locked
    // hidden until its school confirms the licence. null for everyone else.
    studentStatus: shop.studentStatus,
    // The shop's own domain, only while a client sent there would reach the
    // shop (verified, page on). The dashboard builds the links an owner hands
    // out from it; null means getchairback.com, as always.
    shareDomain: shareDomainOf(shop),
    // The shop's own name under getchairback.com (`handle.getchairback.com`),
    // only once it is switched on and attached; the links fall back to it
    // when there is no own domain. null = getchairback.com/book/<handle>.
    shareSubdomain: shareSubdomainOf(shop),
    theme: shop.theme,
    pageDesign: pageDesignFor(shop.pageDesign),
    bio: shop.bio,
    heroImageUrl: shop.heroImageUrl,
    instagramHandle: shop.instagramHandle,
    googleReviewUrl: shop.googleReviewUrl,
    hoursText: shop.hoursText,
    // The OWNER's view: the full stored address, private or not - the editor
    // has to show the street it is keeping private.
    addressStreet: shop.addressStreet,
    addressCity: shop.addressCity,
    addressRegion: shop.addressRegion,
    addressPostal: shop.addressPostal,
    addressPrivate: shop.addressPrivate,
    gallery: readGallery(shop),
    fontKey: shop.fontKey,
    layoutStyle: shop.layoutStyle,
    sectionOrder: readSectionOrder(shop.sectionOrder),
    pageShowsServices: shop.pageShowsServices,
    pageShowsDirections: shop.pageShowsDirections,
    pageOriginalLayout: shop.pageOriginalLayout,
    rewardsWelcome: shop.rewardsWelcome,
    rewardsSections: readRewardsSections(shop.rewardsSections),
    takesRequests: shop.takesRequests,
    waitlistEnabled: shop.waitlistEnabled,
    // Offers & codes is switched on for this shop (engines/offers.ts).
    offersEnabled: shop.offersEnabled,
    // Null = first-time setup not finished: signing in on the web resumes it.
    onboardingCompletedAt: shop.onboardingCompletedAt?.toISOString() ?? null,
    walkInEnabled: shop.walkInEnabled,
    walkInAcceptingNow: shop.walkInAcceptingNow,
    slotOpenedTextsEnabled: shop.slotOpenedTextsEnabled,
    // The barber's switch, and why it would do nothing right now (codes;
    // config/fillCancellations.ts says them in words). Empty = it runs.
    autoFillEnabled: shop.autoFillEnabled,
    autoFillBlockers: autoFillBlockers(shop),
    requireBookingApproval: shop.requireBookingApproval,
    approveNewClients: shop.approveNewClients,
    pushReminder24hEnabled: shop.pushReminder24hEnabled,
    pushReminder2hEnabled: shop.pushReminder2hEnabled,
    notifyPhone: shop.notifyPhone,
    rewardsEnabled: shop.rewardsEnabled,
    // What each tier is worth here, and what it takes to reach it. Parsed on
    // the way out: both are Json columns.
    tierPerks: parseTierPerks(shop.tierPerks),
    tierThresholds: parseTierThresholds(shop.tierThresholds),
    // The rules in force: the custom ones when set, else the thresholds above
    // expressed as rules - so the editor always has one shape to show.
    tierRules: parseTierRules(shop.tierRules, shop.tierThresholds),
    tierRulesCustom: shop.tierRules !== null,
    loyaltyTextsEnabled: shop.loyaltyTextsEnabled,
    bookingMode: shop.bookingMode,
    // Minutes is the rule; hours is derived (rounded up) for a page built
    // before minutes existed, so the two never disagree on the wire.
    bookingLeadMinutes: shop.bookingLeadMinutes,
    bookingLeadHours: leadMinutesToLegacyHours(shop.bookingLeadMinutes),
    bookingMaxDays: shop.bookingMaxDays,
    bookingBufferMin: shop.bookingBufferMin,
    rescheduleCutoffHours: shop.rescheduleCutoffHours,
    customerCanReschedule: shop.customerCanReschedule,
    customerCanCancel: shop.customerCanCancel,
    cancelCutoffHours: shop.cancelCutoffHours,
    bookingGroupsFirst: shop.bookingGroupsFirst,
    bookingPolicyText: shop.bookingPolicyText,
    bookingPolicyChecklist: shop.bookingPolicyChecklist,
    clientNote: shop.clientNote,
    confirmEmailSubject: shop.confirmEmailSubject,
    confirmEmailMessage: shop.confirmEmailMessage,
    reminderEmailSubject: shop.reminderEmailSubject,
    reminderEmailMessage: shop.reminderEmailMessage,
    emailShowPrice: shop.emailShowPrice,
    receptionistEnabled: shop.receptionistEnabled,
    receptionistTone: shop.receptionistTone,
    receptionistTermsAcceptedAt: shop.receptionistTermsAcceptedAt?.toISOString() ?? null,
    // Entitlement summary for the settings UI (comp pilots or the $40/mo add-on).
    receptionistEntitled: hasReceptionistPlan(shop),
    // The shop's own text line (null = shared platform number).
    twilioNumber: shop.twilioNumber,
  };
}
