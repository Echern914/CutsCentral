import { z } from "zod";

/**
 * Env validation. Split into apiEnv() (server, needs everything) and webEnv()
 * (the Next app, needs only the origins). Both crash loudly on missing vars.
 *
 * Call these once at boot and reuse the returned object - do not read process.env
 * scattered through the codebase.
 */

const boolish = z
  .enum(["true", "false", "1", "0"])
  .transform((v) => v === "true" || v === "1");

// URL env var that tolerates stray edge whitespace from copy-paste. Plain .trim()
// leaves zero-width space (U+200B-200D), BOM (U+FEFF), and word-joiner (U+2060) -
// invisible chars that still pass .url() and then poison every `${url}/path` we
// build (a leading space breaks CORS Allow-Origin matching and 302 Location headers).
// transform-then-pipe so the cleaned value is what gets validated and stored.
const STRIP_EDGES = /^[\s\u200B-\u200D\uFEFF\u2060]+|[\s\u200B-\u200D\uFEFF\u2060]+$/g;
const cleanUrl = () =>
  z.string().transform((v) => v.replace(STRIP_EDGES, "")).pipe(z.string().url());

/**
 * How many BYTES a base64 string actually carries, or null if it is not base64.
 *
 * 🔴 A LENGTH CHECK IS NOT AN ENTROPY CHECK. `.min(43)` accepted
 * "please-do-not-use-this-key-in-production!!!" - the right number of
 * characters and none of the strength the number was standing in for. What
 * matters for a key is how many random bytes it decodes to, so that is what is
 * measured.
 *
 * `Buffer.from(v, "base64")` cannot be asked on its own: it is deliberately
 * lenient and silently DISCARDS characters outside the alphabet, so
 * "hello world!!!..." decodes to a plausible-looking buffer instead of an
 * error. The shape is therefore checked first, and the result is re-encoded and
 * compared - a value that does not survive a round trip was not canonical
 * base64, whatever Buffer made of it.
 *
 * Both alphabets are accepted. Standard base64 is what `openssl rand -base64`
 * emits and what the message names; URL-safe is what Node's
 * `randomBytes(32).toString("base64url")` emits, and refusing a perfectly
 * strong key over which of the two somebody reached for would be pedantry with
 * a real cost - an operator who cannot get the variable accepted removes it.
 */
function decodedBase64Bytes(raw: string): number | null {
  const v = raw.trim();
  if (v.length === 0) return null;
  // One alphabet or the other, never a mixture, with optional tail padding.
  const standard = /^[A-Za-z0-9+/]+={0,2}$/.test(v);
  const urlSafe = /^[A-Za-z0-9_-]+={0,2}$/.test(v);
  if (!standard && !urlSafe) return null;
  const canonical = v.replace(/-/g, "+").replace(/_/g, "/");
  const buf = Buffer.from(canonical, "base64");
  if (buf.length === 0) return null;
  // Round trip, padding-insensitive: proves nothing was quietly dropped.
  const strip = (x: string) => x.replace(/=+$/, "");
  if (strip(buf.toString("base64")) !== strip(canonical)) return null;
  return buf.length;
}

const apiSchema = z.object({
  DATABASE_URL: cleanUrl(),
  // Direct (non-pooled) connection for prisma migrate. Optional at app runtime.
  DIRECT_URL: cleanUrl().optional(),

  APP_BASE_URL: cleanUrl(),
  API_BASE_URL: cleanUrl(),

  SESSION_SECRET: z.string().min(16),
  /**
   * 🔴 THE UNSUBSCRIBE CREDENTIAL'S OWN SECRET, and it has to be its own.
   *
   * Unsubscribe tokens are DERIVED from this (engines/unsubscribeToken.ts), so
   * whatever signs them decides how long a link in a three-week-old email
   * keeps working. Deriving them from SESSION_SECRET tied that lifetime to a
   * key whose whole purpose is to be rotatable: rotate sessions - after a leak,
   * on a schedule, because somebody left - and every outstanding unsubscribe
   * link silently stops matching at the client's next broadcast, when the
   * worker rewrites their digest under the new secret. CAN-SPAM requires the
   * opposite, and a broken unsubscribe is the strongest negative signal a
   * mailbox provider records.
   *
   * So: separate key, separate lifetime, rotated only when somebody decides
   * that invalidating every outstanding unsubscribe link is the right trade.
   *
   * At least 43 characters, which is what 32 random bytes come to in base64 -
   * `openssl rand -base64 32`. Optional in the SCHEMA only so development and
   * CI keep working; production is refused below, because a fallback nobody is
   * told about is how this would quietly go back to being one secret.
   */
  // A BLANK VALUE MEANS UNSET, not malformed. `.env.example` ships this key
  // empty so it is visible and obviously required, and somebody copying that
  // file must land in the development fallback (announced in the log) rather
  // than on a boot failure they then "fix" by deleting the line.
  UNSUBSCRIBE_TOKEN_SECRET: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z
      .string()
      .refine((v) => decodedBase64Bytes(v) !== null && decodedBase64Bytes(v)! >= 32, {
        message:
          "must be base64 decoding to at least 32 bytes - generate one with: openssl rand -base64 32",
      })
      .optional(),
  ),
  // Must decode to exactly 32 bytes (AES-256 key). Validate at boot so a
  // malformed key crashes the process loudly here rather than at the first
  // token encrypt/decrypt deep in a request. Mirrors loadKey() in crypto.ts.
  TOKEN_ENCRYPTION_KEY: z
    .string()
    .min(1)
    .refine((v) => Buffer.from(v, "base64").length === 32, {
      message:
        "must decode to 32 bytes (base64). Generate with: openssl rand -base64 32",
    }),
  // The key being ROTATED OUT. Set it to the old TOKEN_ENCRYPTION_KEY value in
  // the same change that sets the new one: rows sealed under it keep opening,
  // and the boot re-key (apps/api engines/tokenRekey.ts) moves them to the new
  // key. Remove it once the boot log says nothing is left on it. Deliberately
  // NOT validated here - a typo must not stop the API booting mid-rotation;
  // services/tokenKey.ts ignores a malformed value and says so loudly.
  TOKEN_ENCRYPTION_KEY_PREVIOUS: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z.string().optional(),
  ),
  /**
   * Requests per minute per IP allowed at the remote MCP endpoint, before any
   * authentication runs.
   *
   * This is the OUTER bound - a ceiling on abuse, not a fair-share rule, so it
   * sits well above the 120/min per-connection limit: one shop may legitimately
   * run several assistants, and hosted AI providers egress from shared
   * addresses. Configurable so it can be tightened without a deploy if the
   * endpoint is ever abused.
   */
  MCP_IP_RATE_LIMIT: z.coerce.number().int().positive().max(100000).default(600),

  // Platform-operator token guarding /admin/* (backfill, sweeps, promotion).
  ADMIN_TOKEN: z.string().min(8).optional(),
  // Optional IP allowlist for the operator surface (/admin + /api/admin-portal).
  // Comma-separated IPs (IPv4 or IPv6). When set, requests from any other IP get
  // a 404 even with a valid admin session/token. When UNSET/empty the check is
  // skipped (fail-open) so you can never lock yourself out by misconfiguring it.
  ADMIN_IP_ALLOWLIST: z.string().optional().default(""),
  // Admin two-step: the operator portal opens only for a session that passed
  // an authenticator-app or emailed code (routes/adminPortal.stepUp.ts). ON by
  // default. Exactly `false` is the ESCAPE HATCH for an operator locked out
  // (phone lost AND email down) - set it, sign in, set up again, remove it.
  ADMIN_STEP_UP_ENABLED: boolish.default("true"),

  // Custom shop domains (barber's own domain 301s to their /s/ page). All three
  // optional, same pattern as Square/Stripe: while TOKEN or PROJECT_ID is unset
  // the dashboard shows "email support to connect a domain" and no Vercel call
  // is ever made. TOKEN = a Vercel API token; PROJECT_ID = the WEB project the
  // domains attach to; TEAM_ID only if the project lives in a team scope.
  VERCEL_DOMAINS_TOKEN: z.string().min(1).optional(),
  VERCEL_DOMAINS_PROJECT_ID: z.string().min(1).optional(),
  VERCEL_DOMAINS_TEAM_ID: z.string().min(1).optional(),

  ACUITY_OAUTH_CLIENT_ID: z.string().min(1),
  ACUITY_OAUTH_CLIENT_SECRET: z.string().min(1),
  ACUITY_OAUTH_REDIRECT_URI: cleanUrl(),
  // Acuity webhook HMAC signing key. OAuth dynamic webhooks don't document a
  // per-app key today, so this is optional: while UNSET the unguessable per-shop
  // URL path token is the authenticator (see webhooks.acuity.ts). The MOMENT a
  // key is set, every inbound webhook must carry a valid X-Acuity-Signature or
  // it's rejected - no code change needed to harden, just set the env var.
  ACUITY_WEBHOOK_SIGNING_KEY: z.string().min(1).optional(),

  // Square Appointments OAuth (optional - while any of CLIENT_ID/SECRET/REDIRECT
  // is unset, squareEnabled() is false and the Square connect option is dark, so
  // the app boots + CI runs without it; mirrors the Acuity + Stripe optional
  // seams). SQUARE_ENV picks sandbox vs production hosts/creds. The webhook
  // signature key is optional like Acuity's (in production it should be set; see
  // square/signature.ts). SQUARE_API_VERSION overrides the pinned default.
  SQUARE_OAUTH_CLIENT_ID: z.string().min(1).optional(),
  SQUARE_OAUTH_CLIENT_SECRET: z.string().min(1).optional(),
  SQUARE_OAUTH_REDIRECT_URI: cleanUrl().optional(),
  SQUARE_WEBHOOK_SIGNATURE_KEY: z.string().min(1).optional(),
  SQUARE_ENV: z.enum(["sandbox", "production"]).default("sandbox"),
  SQUARE_API_VERSION: z.string().min(1).optional(),

  // Google sign-in (optional - barber auth works with email/password without it).
  GOOGLE_OAUTH_CLIENT_ID: z.string().optional(),
  GOOGLE_OAUTH_CLIENT_SECRET: z.string().optional(),
  GOOGLE_OAUTH_REDIRECT_URI: cleanUrl().optional(),
  // NATIVE iOS sign-in (the mobile app). Both optional - while unset, the native
  // sign-in endpoints 503 and the app falls back to email/password.
  //  - Google native: the iOS OAuth client id (SEPARATE from the web client
  //    above); the idToken the app sends must have this as its audience.
  //  - Apple native: Sign in with Apple verifies a JWT against Apple's public
  //    keys; the audience is the app's bundle id. No private key needed for the
  //    sign-in (token) flow - only the bundle id to check the audience.
  GOOGLE_OAUTH_IOS_CLIENT_ID: z.string().optional(),
  APPLE_BUNDLE_ID: z.string().optional(),
  // Sign in with Apple on the WEB. A DIFFERENT credential set from the native
  // one above: the audience is a Services ID (not the bundle id), and the
  // client secret is an ES256 JWT we sign per request with a .p8 key - hence
  // the team/key/private-key trio. All optional; with any of them unset the
  // web Apple button never renders and /api/auth/apple/* answers 503.
  APPLE_OAUTH_SERVICES_ID: z.string().optional(),
  APPLE_OAUTH_TEAM_ID: z.string().optional(),
  APPLE_OAUTH_KEY_ID: z.string().optional(),
  APPLE_OAUTH_PRIVATE_KEY: z.string().optional(),
  APPLE_OAUTH_REDIRECT_URI: cleanUrl().optional(),
  // The oldest iOS build (CFBundleVersion, e.g. "49") still allowed to run. An
  // older app shows "Update ChairBack" over everything until it is updated.
  // Unset or 0 = off. A STRING on purpose, parsed by minimumBuildFrom in
  // routes/appVersion.ts: a typo here turns the check off and logs, it never
  // stops the API booting (docs/mobile-release-xcode.md, "Making old builds
  // update"). Raise it only once that build is LIVE in the App Store.
  IOS_MINIMUM_BUILD: z.string().optional(),

  TWILIO_ACCOUNT_SID: z.string().min(1),
  TWILIO_AUTH_TOKEN: z.string().min(1),
  TWILIO_FROM_NUMBER: z.string().min(1),
  // Per-shop number auto-provisioning (optional - while absent, no numbers are
  // ever PURCHASED and shops stay on the shared line). Comma-separated ordered
  // list of messaging service SIDs, each attached to a VERIFIED A2P campaign:
  // purchased numbers are added to the first service with a free slot (a
  // campaign carries at most TWILIO_CAMPAIGN_NUMBER_CAP numbers), so scaling
  // past one campaign = register another campaign and append its MG sid here.
  TWILIO_MESSAGING_SERVICE_SID: z.string().min(1).optional(),
  // Numbers one A2P campaign may carry. 49 is the carrier standard; raise it
  // only after Twilio approves number pooling for the campaign.
  TWILIO_CAMPAIGN_NUMBER_CAP: z.coerce.number().int().positive().default(49),
  // Preferred area code for purchased numbers (falls back to any US local
  // number when that area code has no inventory).
  TWILIO_NUMBER_AREA_CODE: z
    .string()
    .regex(/^\d{3}$/)
    .optional(),

  // Stripe billing (optional - while absent, billing is disabled and every
  // shop has full access; setting all three flips trial/subscription
  // enforcement on without a code change).
  STRIPE_SECRET_KEY: z.string().min(1).optional(),
  STRIPE_PRICE_ID: z.string().min(1).optional(),
  STRIPE_WEBHOOK_SECRET: z.string().min(1).optional(),
  // Stripe Connect (per-barber CUSTOMER payments — distinct from the platform
  // subscription above). Connect uses the same STRIPE_SECRET_KEY but a SEPARATE
  // webhook endpoint/secret. While unset, connectEnabled() is false and the
  // payments feature is dark (CI/tests run without it). STRIPE_PRICE_ID is NOT
  // required for Connect — only the secret key + this connect webhook secret.
  STRIPE_CONNECT_WEBHOOK_SECRET: z.string().min(1).optional(),
  // Optional SECOND signing secret for a platform ("Your account") webhook
  // endpoint pointed at the SAME /webhooks/stripe-connect URL. A DESTINATION
  // charge's payment_intent.* events fire on the PLATFORM account (not the
  // connected account), so they arrive via a "Your account" endpoint with its
  // own secret. The connect route tries both secrets when verifying.
  STRIPE_PLATFORM_WEBHOOK_SECRET: z.string().min(1).optional(),
  // The platform's Connect OAUTH client id (ca_…), from the Stripe dashboard's
  // Connect settings. Required ONLY for the STANDARD door — the barber who
  // already has a Stripe account and links it instead of creating a new one.
  // It is a separate credential from STRIPE_SECRET_KEY, so Express onboarding
  // keeps working with this unset; standardConnectEnabled() is simply false and
  // the UI offers the one door that works.
  STRIPE_CONNECT_CLIENT_ID: z.string().min(1).optional(),

  // Transactional email via Resend (optional - while EITHER is unset,
  // emailEnabled() is false: sendEmail() is a logged no-op, the forgot-password
  // link hides itself, and the trial-reminder sweep stays dark. Setting both
  // flips email on without a code change - mirrors the STRIPE_* seam above).
  // EMAIL_FROM is the From header ("ChairBack <hello@getchairback.com>" or a
  // bare address); its domain must be DNS-verified in Resend before sends work.
  RESEND_API_KEY: z.string().min(1).optional(),
  EMAIL_FROM: z.string().min(1).optional(),

  // The founder's own mailbox, for the few notes that should read as a person
  // writing (the trial check-in). Sent over Gmail SMTP, so it lands in that
  // mailbox's Sent folder and replies thread there. Optional: while EITHER is
  // unset, personalEmailEnabled() is false and those notes stay dark. The
  // password is a Google "app password" (needs 2-Step Verification on the
  // account), never the account password. Resend cannot send these: a
  // @gmail.com From that did not come through Gmail fails DMARC.
  GMAIL_SMTP_USER: z.string().min(1).optional(),
  GMAIL_SMTP_APP_PASSWORD: z.string().min(1).optional(),

  // Supabase Storage for shop photo uploads (logo / hero / gallery). Optional:
  // while any of these is unset, the upload endpoint returns 503 and the page
  // editor falls back to paste-a-URL, so the app still boots and works without
  // it. SERVICE_ROLE key is server-only (full storage access) - never ship it to
  // the browser. BUCKET must be a PUBLIC bucket so the returned URLs render.
  SUPABASE_URL: cleanUrl().optional(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1).optional(),
  SUPABASE_STORAGE_BUCKET: z.string().min(1).default("shop-media"),

  // Web Push (VAPID). Optional - while any of the three is unset, pushEnabled()
  // is false and sends fall back to SMS (no code change to turn on, just set all
  // three). Generate the keypair with: npx web-push generate-vapid-keys.
  // The PUBLIC key is also exposed to the browser (it's a public key) via the web
  // app's PUSH_VAPID_PUBLIC_KEY; the PRIVATE key is server-only. SUBJECT must be a
  // mailto: or https URL (the Web Push spec requires a contact in the VAPID JWT).
  PUSH_VAPID_PUBLIC_KEY: z.string().min(1).optional(),
  PUSH_VAPID_PRIVATE_KEY: z.string().min(1).optional(),
  PUSH_VAPID_SUBJECT: z.string().min(1).optional(),

  // Apple Wallet punch card (optional - while ANY is unset, walletEnabled() is
  // false: the rewards page hides its Add-to-Wallet button and the pass/web
  // service routes 404. All five come from the Apple Developer portal:
  //   - WALLET_PASS_TYPE_ID: the Pass Type ID (pass.com.getchairback.rewards)
  //   - WALLET_TEAM_ID: the Apple Developer Team ID
  //   - WALLET_PASS_CERT_BASE64 / WALLET_PASS_KEY_BASE64: the Pass Type ID
  //     certificate + private key, PEM, base64-encoded (env-safe single line)
  //   - WALLET_WWDR_CERT_BASE64: Apple's WWDR G4 intermediate cert, PEM, base64
  // The SAME certificate also authenticates the APNs pass-update pokes.
  WALLET_PASS_TYPE_ID: z.string().min(1).optional(),
  WALLET_TEAM_ID: z.string().min(1).optional(),
  WALLET_PASS_CERT_BASE64: z.string().min(1).optional(),
  WALLET_PASS_KEY_BASE64: z.string().min(1).optional(),
  WALLET_PASS_KEY_PASSPHRASE: z.string().optional(),
  WALLET_WWDR_CERT_BASE64: z.string().min(1).optional(),
  // The key every Wallet pass's authenticationToken is an HMAC under (punch
  // card AND appointment pass). The token is baked into the pass on the
  // customer's phone and can never be re-issued from here, so this must
  // OUTLIVE every pass ever downloaded. Unset = SESSION_SECRET, which is how
  // the 2026-10-25 session rotation silently stopped every older pass from
  // updating. Set it to the CURRENT SESSION_SECRET value (so passes issued
  // since then keep working) and never rotate it alongside sessions.
  WALLET_AUTH_SECRET: z.string().min(32).optional(),

  // Apple Wallet APPOINTMENT pass (optional; a SEPARATE Pass Type ID from the
  // punch card - an appointment is an eventTicket, a punch card is a
  // storeCard, and Apple binds each certificate to exactly one type id). Dark
  // until all three are set AND the shared WALLET_TEAM_ID +
  // WALLET_WWDR_CERT_BASE64 above exist: the confirmation email hides its
  // Add-to-Wallet button and the pass routes 404. Same cert ceremony as the
  // punch card - see WALLET-SETUP.md "Appointment pass".
  WALLET_APPT_PASS_TYPE_ID: z.string().min(1).optional(),
  WALLET_APPT_PASS_CERT_BASE64: z.string().min(1).optional(),
  WALLET_APPT_PASS_KEY_BASE64: z.string().min(1).optional(),
  WALLET_APPT_PASS_KEY_PASSPHRASE: z.string().optional(),

  // AI receptionist (optional - while ANTHROPIC_API_KEY is unset,
  // receptionistConfigured() is false and the whole feature is dark: the Twilio
  // inbound webhook keeps its STOP/START-only behavior and the gap-fill branch
  // never runs. Setting the key flips it on without a code change - mirrors the
  // STRIPE_*/RESEND_* seams. RECEPTIONIST_MODEL overrides the conversation
  // model; RECEPTIONIST_PROMPT_PATH overrides where the runtime-loaded system
  // prompt file lives (default: walk up from cwd to <repo>/ai/receptionist-prompt.md).
  ANTHROPIC_API_KEY: z.string().min(1).optional(),
  RECEPTIONIST_MODEL: z.string().min(1).default("claude-sonnet-5"),
  RECEPTIONIST_PROMPT_PATH: z.string().min(1).optional(),
  // 🔴 THE BOOKING CHAT (apps/api/src/assistant): a menu of buttons plus
  // server rules for typed messages. NO model of any kind, no API key, no
  // outside service - it runs entirely inside this API. Off by default: while
  // false every /api/assistant-chat route answers 404 and the booking page
  // shows no door to it.
  ASSISTANT_CHAT_ENABLED: boolish.default("false"),
  // The chat's canary, same two dials as SERVICE_CHECKOUT_SHOP_IDS:
  // comma-separated shop ids or booking-page slugs (e.g. "cherncuts"), empty =
  // every shop. With any set, every other
  // shop gets the same 404 (and no door) as if the chat did not exist.
  ASSISTANT_CHAT_SHOP_IDS: z.string().default(""),
  // 🔴 THE BARBER'S BOOKING CHAT (apps/api/src/assistant/barberChat.ts): the
  // same menu + server rules on the dashboard side - see the day, book, move
  // and cancel, each through the dashboard's OWN write functions. No model, no
  // outside service. Off by default; the same two dials as the customer chat:
  // BARBER_CHAT_SHOP_IDS takes shop ids or booking-page slugs, empty = every
  // shop, and every other shop gets a 404 as if it did not exist.
  BARBER_CHAT_ENABLED: boolish.default("false"),
  BARBER_CHAT_SHOP_IDS: z.string().default(""),
  // Stripe price for the $40/mo receptionist add-on subscription. While unset,
  // self-serve upgrade is unavailable and only receptionistCompAccess shops
  // (pilots) can use the feature.
  STRIPE_RECEPTIONIST_PRICE_ID: z.string().min(1).optional(),
  // Stripe price for the $74.99/mo Premium AI tier (receptionist included).
  // While unset, the tier is dark: checkout/upgrade to pro_ai 409s and the
  // receptionist only sells via the $40 add-on path above.
  STRIPE_PREMIUM_AI_PRICE_ID: z.string().min(1).optional(),
  // Stripe price for the $20/mo Starter tier (booking site, no texts, no AI,
  // Insights preview). While unset, the tier is dark: checkout to starter
  // 409s and the pricing surfaces show the card as "almost here".
  STRIPE_STARTER_PRICE_ID: z.string().min(1).optional(),
  // 🔴 Premium AI, the $40 receptionist add-on and the 14-day AI trial are no
  // longer sold (Eric, 2026-11-08). Do NOT stop selling them by unsetting the
  // two price ids above: webhooks read those ids to recognise a shop already
  // subscribed, and unsetting them would misread that shop's plan. This switch
  // only closes the door to new buyers.
  AI_RECEPTIONIST_SALES_ENABLED: boolish.default("false"),

  // Error monitoring (optional).
  SENTRY_DSN: cleanUrl().optional(),

  NUDGE_DEFAULT_BUFFER_DAYS: z.coerce.number().int().nonnegative().default(7),
  NUDGE_DEFAULT_DAILY_CAP: z.coerce.number().int().positive().default(50),

  ENABLE_SCHEDULER: boolish.default("false"),
  DB_RLS_ENFORCE: boolish.default("true"),
  DRY_RUN: boolish.default("true"),
  // TEXTING ONLY, and OFF by default. Every SMS costs money, and on 2026-09-22
  // the platform stopped paying for texts: while this is false no text is sent
  // by anything (reminders, alerts, sign-in codes, the AI receptionist), and
  // each message that has an email or app-notification version goes out that
  // way instead. Not DRY_RUN - that simulates EVERY channel, and email and
  // push must keep working. Turn texting back on with exactly `true`
  // (boolish refuses anything else, and a refused value stops boot).
  SMS_ENABLED: boolish.default("false"),
  // One-time SIGN-IN codes by text (My ChairBack sign-in and "add a phone")
  // keep going while SMS_ENABLED is off - see signInTextsEnabled() in the
  // API's messaging/twilio.ts for why email cannot stand in for them. One
  // text per code, under CUSTOMER_SIGNIN_SMS_HOURLY_CAP / _DAILY_CAP. A saved
  // card's code on a new phone rides this switch too, under its own
  // SAVED_CARD_SMS_HOURLY_CAP / _DAILY_CAP (the API's billing/savedCard.ts).
  // Set exactly `false` to stop these too.
  SMS_SIGNIN_ENABLED: boolish.default("true"),
  // Waitlist phase F2. OFF by default and shipped dark: the sweep is the first
  // thing here that changes a customer's standing with nobody deciding to, so
  // it goes out inert, gets watched through its dry-run counts, and is turned
  // on deliberately. Not folded into DRY_RUN - that is the MESSAGING kill
  // switch, and this worker never sends anything.
  WAITLIST_ENTRY_EXPIRY_ENABLED: boolish.default("false"),
  // Walk-In Mode (the same-day kiosk queue). OFF by default: while false the
  // entire /api/walk-ins surface answers 404 as if it does not exist, so the
  // domain can merge and sit dark in production. Per-shop enablement
  // (Shop.walkInEnabled) sits behind this and is ALSO default-off - the env
  // flag is the platform's switch, the column is the barber's.
  WALK_IN_MODE_ENABLED: boolish.default("false"),
  // The walk-in end-of-day sweep, same contract as the waitlist one: OFF
  // flips the hourly job to DRY-RUN (it still scans and reports what it
  // WOULD expire, writing nothing), so the counts watched before enabling
  // are the counts you get. Sends nothing either way.
  WALK_IN_EXPIRY_ENABLED: boolish.default("false"),
  // MY CHAIRBACK - the customer's signed-in account in the app. OFF by
  // default: while false, /api/customer-auth and /api/me answer 404 as if they
  // do not exist, so the tables and routes merge and sit dark until the app
  // build that uses them is in testers' hands.
  CUSTOMER_ACCOUNTS_ENABLED: boolish.default("false"),
  // 🔴 SHARED-CARD STANDING APPOINTMENTS - an ACTIVATION gate, not a feature
  // preference, and the reason it exists is rollback rather than product.
  //
  // A card-on-file series keeps ONE Stripe payment method for many
  // appointments. The API that shipped before this flag detaches any method it
  // finds on a card row, with no notion of siblings, so ONE instance running
  // that older code is enough to strip the card from an entire series when its
  // first visit completes. Deployment ORDER cannot prevent that: during a
  // rolling deploy both versions serve at once.
  //
  // So the gate is the thing that makes it safe, not the ordering. While this
  // is false no shared-card series can be CREATED at all - a card-on-file shop
  // is simply not offered a standing appointment, which is the same refusal
  // that shipped as the interim fix. The code can therefore be deployed
  // everywhere, verified everywhere, and only then switched on.
  //
  // 🔴 TURNING IT OFF AGAIN DOES NOT UNDO ANYTHING. It stops new shared-card
  // series; the ones already created still need code that resolves a sibling's
  // method through the anchor and refuses to detach while siblings are live.
  // See docs/runbook/series-card-on-file-rollout.md for what may and may not
  // be rolled back once any such series exists.
  SERIES_CARD_ON_FILE_ENABLED: boolish.default("false"),
  // AFFILIATE PROGRAM - four layered kill switches, all dark by default.
  // boolish accepts exactly "true"/"false"/"1"/"0"; ANY other value (TRUE,
  // yes, an empty string) kills boot - a mistyped flag fails CLOSED, never
  // open. While the master flag is false every affiliate surface answers 404
  // as if it does not exist, so the schema and API can merge and sit dark.
  AFFILIATE_PROGRAM_ENABLED: boolish.default("false"),
  // The application DOOR, separately switchable: status stays readable for
  // existing affiliates with the master flag alone.
  AFFILIATE_PUBLIC_APPLICATIONS_ENABLED: boolish.default("false"),
  // Declared now, read by NOTHING yet: the qualification phase's worker flag
  // and the credit-execution phase's outbox flag. Declaring them here pins
  // the names and the fail-closed parsing before any code exists to misread
  // them.
  AFFILIATE_QUALIFICATION_ENABLED: boolish.default("false"),
  AFFILIATE_CREDIT_EXECUTION_ENABLED: boolish.default("false"),
  // The v2 commission LEDGER (services/affiliateCommission.ts). Needs the
  // master and qualification flags too. On: each base-plan invoice a referred
  // business pays in its first 12 months writes one HELD commission line, and
  // the one-free-month reward is no longer created for NEW qualifications.
  // Off: byte-for-byte the v1 behaviour, and the hold sweep dry-runs. Moves
  // no money either way - it only writes our own rows.
  AFFILIATE_COMMISSIONS_ENABLED: boolish.default("false"),
  // The payments reconciler (billing/reconcile.ts): compares Payment rows
  // whose Stripe outcome is unknown or stale against Stripe's own state and
  // repairs LOCAL rows only - it never creates a charge, refund or credit.
  // OFF (the default) means DRY RUN: it reads Stripe, reports counts, and
  // writes no money and no status - only its memory of which contradictions
  // it has already raised, so each is raised once, not every pass (#464).
  PAYMENTS_RECONCILE_ENABLED: boolish.default("false"),
  // Post-service checkout (collect the balance after the cut). OFF by default:
  // while false the entire /api/checkout surface answers 404 as if it does not
  // exist, and the appointment sheet keeps the ORIGINAL chair-checkout screen,
  // so the feature merges and sits dark without taking anything away.
  //
  // 🔴 THIS IS THE ROLLBACK LEVER, and it exists because the other candidates
  // are worse. Nulling the consent columns would destroy the customer's own
  // evidence of what they agreed to, and rolling the build back is unsafe once
  // an appointment has more than one Payment row (see docs/service-checkout.md).
  // A flag that turns the surface off and leaves every record intact is the one
  // undo that costs nothing.
  SERVICE_CHECKOUT_ENABLED: boolish.default("false"),
  /**
   * SHOP SUBDOMAINS (`<handle>.getchairback.com`, config/shopSubdomain.ts).
   * OFF until getchairback.com's DNS has the wildcard record (`*` CNAME
   * cname.vercel-dns.com) and one attached subdomain has been seen to load:
   * before that an attached name resolves nowhere, and a link handed out on it
   * would be dead. While off: no subdomain is attached, looked up or handed out.
   */
  SHOP_SUBDOMAINS_ENABLED: boolish.default("false"),
  /**
   * 🔴 THE CANARY. Comma-separated shop ids; empty means EVERY shop.
   *
   * `SERVICE_CHECKOUT_ENABLED` alone is all-or-nothing, and turning it on to
   * try the feature with one barber would hand Cash/Other checkout to every
   * shop on the platform at the same moment - the consent requirement gates
   * the CARD, not cash. So the rollout is two dials: the global switch says
   * whether the surface exists at all, and this says who may reach it.
   *
   *   ENABLED=false                         -> off everywhere (the default)
   *   ENABLED=true,  SHOP_IDS=""            -> on for every shop
   *   ENABLED=true,  SHOP_IDS="shop_a"      -> on for shop_a only; every other
   *                                            shop gets the same 404 as if the
   *                                            feature did not exist
   */
  SERVICE_CHECKOUT_SHOP_IDS: z.string().default(""),
  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace"])
    .default("info"),
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),

  DEV_SEED_ACUITY_ACCESS_TOKEN: z.string().optional().default(""),
  DEV_SEED_ACUITY_ACCOUNT_ID: z.string().optional().default(""),
});

/**
 * Cross-field rules - the ones a single field cannot answer for itself.
 *
 * Kept as a superRefine rather than stricter field types so development and CI
 * stay runnable with a partial environment, while production is held to the
 * whole contract. A boot that fails here fails loudly, at startup, naming the
 * variable and how to make one - which is the cheapest place in the system to
 * find out.
 */
export type ApiEnv = z.infer<typeof apiSchema>;

const apiSchemaChecked = apiSchema.superRefine((env, ctx) => {
  if (env.NODE_ENV !== "production") return;
  // Cross-field production rules live here. Nothing in this block may be a
  // FEATURE's configuration - see the note above marketingEmailConfigError.
  void ctx;
});

/**
 * 🔴 WHY THIS IS NOT A BOOT FAILURE ANY MORE. It was, and it grounded the
 * platform.
 *
 * `UNSUBSCRIBE_TOKEN_SECRET` was added as a hard production requirement, main
 * was deployed, and the API refused to start: no bookings, no payments, no
 * rewards, no dashboards, for every shop - because a variable belonging to
 * MARKETING EMAIL was missing. The guard was right about the risk and wrong
 * about the blast radius, and the wrong half is the one customers felt.
 *
 * A configuration guard must not be able to take down more than the feature it
 * guards. So the rule now refuses THE FEATURE: with no dedicated secret, this
 * deployment cannot send a broadcast email (see engines/broadcast.ts), which
 * costs a barber one promotion he can send as a notification instead. The API
 * boots, and index.ts reports the misconfiguration loudly at startup and to
 * Sentry, so it is impossible to miss and impossible to mistake for silence.
 *
 * The original hazard is unchanged and still refused: an unsubscribe link
 * signed by a rotatable session key dies invisibly at the client's next
 * broadcast, long after the rotation nobody connects it to.
 *
 * Returns a sentence for a human, or null when the deployment is fit to send.
 */
export function marketingEmailConfigError(env: ApiEnv): string | null {
  if (env.NODE_ENV !== "production") return null;
  if (!env.UNSUBSCRIBE_TOKEN_SECRET) {
    return "UNSUBSCRIBE_TOKEN_SECRET is not set, so marketing email is switched off in this deployment - unsubscribe links must not depend on a rotatable session key. Generate one with: openssl rand -base64 32";
  }
  if (env.UNSUBSCRIBE_TOKEN_SECRET === env.SESSION_SECRET) {
    // Setting it to the same value is the fallback written out by hand, and it
    // has exactly the same consequence.
    return "UNSUBSCRIBE_TOKEN_SECRET must not be the same value as SESSION_SECRET, so marketing email is switched off in this deployment - the point is that rotating one does not invalidate the other";
  }
  return null;
}

let cachedApiEnv: ApiEnv | undefined;

export function apiEnv(source: NodeJS.ProcessEnv = process.env): ApiEnv {
  if (cachedApiEnv) return cachedApiEnv;
  const parsed = apiSchemaChecked.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join(".")}: ${i.message}`)
      .join("\n");
    throw new Error(`Invalid API environment:\n${issues}`);
  }
  cachedApiEnv = parsed.data;
  return cachedApiEnv;
}

const webSchema = z.object({
  APP_BASE_URL: cleanUrl(),
  API_BASE_URL: cleanUrl(),
  // VAPID public key, threaded to the browser so the rewards page can subscribe
  // for push. Public by design (it's the server's PUBLIC key). Optional: while
  // unset, the push opt-in UI stays hidden and everything falls back to SMS.
  PUSH_VAPID_PUBLIC_KEY: z.string().min(1).optional(),
  // (APP_STORE_URL / PLAY_STORE_URL removed deliberately. They gated the
  // "Get the app" banner, were never set in Vercel, and so switched a growth
  // surface off for weeks with nothing to see. The App Store listing id is
  // stable, so it lives in MOBILE_APP in constants.ts where an absence is
  // impossible. Do not reintroduce them: a store link is not a secret and does
  // not vary by environment, which is the whole test for whether something
  // belongs in env at all.)
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
});

export type WebEnv = z.infer<typeof webSchema>;

export function webEnv(source: NodeJS.ProcessEnv = process.env): WebEnv {
  const parsed = webSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join(".")}: ${i.message}`)
      .join("\n");
    throw new Error(`Invalid web environment:\n${issues}`);
  }
  return parsed.data;
}

/** Test helper: reset the cached api env so a test can re-parse a fresh source. */
export function __resetEnvCacheForTests(): void {
  cachedApiEnv = undefined;
}
