/**
 * The feature registry. ONE entry per barber-visible capability, and the ONLY
 * place in the product that decides where a capability lives.
 *
 * WHY THIS IS THE SINGLE SOURCE. Before this file grew its access fields the
 * same destination was written out by hand in six places: the Cmd-K palette,
 * the More sheet, the help corpus, the readiness engine's CTAs, the header
 * bell, and the home screen's shortcut tiles. Each copy drifted on its own
 * schedule, and each one decided for itself whether a barber, a lapsed shop or
 * the iOS shell was allowed to see it. The receptionist spent a release
 * unreachable in-app because one copy pointed at a billing href; Inbox and Team
 * were orphaned entirely when the old nav strip was deleted and nothing failed.
 *
 * So: a surface never writes a route. It names a FEATURE ID and asks
 * `resolveFeature()` for a destination, and the answer already accounts for the
 * caller's role, plan, feature flags and shell. A denial comes back as a REASON
 * rather than a link that 403s on arrival.
 *
 * This also makes the registry the safe seam for anything that takes
 * instructions from outside the product (the Assistant, and later the MCP
 * server): an untrusted caller can only ever hand back an ID that we look up
 * here, never a URL we would follow.
 *
 * Matching for the search surfaces stays intentionally simple (see
 * `searchFeatures` in helpMatch.ts) — keep `synonyms` generous: they're the
 * words a barber would actually type.
 */

/**
 * Grouping for the "More" tab, which renders the whole index as a browsable
 * directory rather than a search-only palette. Ordered by what a barber cares
 * about soonest: filling the chair, then getting paid, then everything else.
 * Names are outcomes ("Get booked"), not nouns ("Booking") - the tab is also
 * how a barber DISCOVERS a feature they didn't know they had.
 */
export type FeatureCategoryId =
  | "booking"
  | "money"
  | "retention"
  | "brand"
  | "data"
  | "account";

export interface FeatureCategory {
  id: FeatureCategoryId;
  name: string;
  description: string;
}

/** Render order for the More tab. Every FeatureCategoryId appears exactly once. */
export const FEATURE_CATEGORIES: FeatureCategory[] = [
  {
    id: "booking",
    name: "Get booked",
    description: "Everything that turns an open chair into an appointment",
  },
  {
    id: "money",
    name: "Get paid",
    description: "Take payment your way, and manage your own plan",
  },
  {
    id: "retention",
    name: "Keep them coming back",
    description: "Loyalty, promos, and automatic nudges for lapsed clients",
  },
  {
    id: "brand",
    name: "Your brand",
    description: "The page, the look, and the proof clients see first",
  },
  {
    id: "data",
    name: "Know your shop",
    description: "Your client book and the numbers behind it",
  },
  {
    id: "account",
    name: "Account & help",
    description: "Your login, your plan, and guided walkthroughs",
  },
];

/**
 * A seat's role in the shop it is acting on. Mirrors `ShopMembership.role` on
 * the API side; spelled out here because the registry is shared and must not
 * import from the database package.
 */
export type SeatRole = "OWNER" | "MANAGER" | "BARBER";

/** Feature flags a shop can switch off, which then hide whole destinations. */
export type FeatureFlag = "rewardsEnabled" | "affiliateProgramEnabled";

/**
 * The flags a surface should treat as OFF, from the booleans /me carries.
 *
 * ONE place, so a new flag reaches every nav, search and assistant surface by
 * editing this and nothing else. The defaults differ on purpose: rewards is
 * ON when unknown (a transient /me failure must never hide a paying shop's
 * tab), the affiliate program is OFF when unknown (a web deploy ahead of the
 * API must never show a tab whose page would 404).
 */
export function flagsOffFor(flags: {
  rewardsEnabled?: boolean;
  affiliateProgramEnabled?: boolean;
}): FeatureFlag[] {
  const off: FeatureFlag[] = [];
  if (flags.rewardsEnabled === false) off.push("rewardsEnabled");
  if (flags.affiliateProgramEnabled !== true) off.push("affiliateProgramEnabled");
  return off;
}

export interface FeatureIndexEntry {
  /** Stable id. This is the ONLY thing a caller outside the product may name. */
  id: string;
  /** Customer-facing name. Doubles as the label on a resolved link. */
  name: string;
  /** Alternate vocabulary a barber might type. Carries the search load. */
  synonyms: string[];
  description: string;
  /** Primary destination — must start with /dashboard, /demo, or be a public page. */
  href: string;
  /** Which FEATURE_CATEGORIES group this shows under in the More tab. */
  category: FeatureCategoryId;
  /** Optional DEMO_TOUR_STEPS id showing this feature in the live demo. */
  tourStepId?: string;
  /**
   * Plan that unlocks this feature for shops whose access has LAPSED.
   * "pro" locks when billing hasAccess is false; "pro_ai" additionally
   * requires the receptionist entitlement. Untagged = free forever, which is
   * also what makes it reachable by a lapsed shop (see `availableWhenLapsed`).
   *
   * Tag ONLY features the API genuinely refuses to free shops (402/409/cron
   * skip). Marketing says more is premium than the server enforces — a badge
   * on a feature that actually works free is a lie that cheapens the real
   * locks. NEVER derive a lock from plan === "free": trialing shops are
   * plan "free" WITH full access, and comped shops are free forever.
   */
  tier?: "pro" | "pro_ai";
  /**
   * Lowest seat that may open this. Omitted = MANAGER, because that is what
   * nearly every dashboard page enforces server-side today.
   *
   * 🔴 This is the field that stops the Assistant handing an employee a link
   * that 403s on arrival. It must track the ROUTER's gate, not our intent: if
   * `requireManager` guards the endpoint behind a page, the page is MANAGER
   * here even when the feature feels personal.
   */
  minRole?: SeatRole;
  /** Shop flag that must be on, or the destination does not exist. */
  flag?: FeatureFlag;
  /**
   * True when opening this page cannot change anything. Omitted = the page can
   * modify data, which is the safe default for a registry an AI reads from.
   */
  readOnly?: boolean;
  /**
   * Readiness item ids (see the API's readiness engine) that must be complete
   * before this feature does anything useful. Used to explain "you can open
   * this, but it won't work yet" rather than sending someone to a dead screen.
   */
  requiresSetup?: string[];
  /** Guided walkthrough that teaches this feature. Populated by the guides PR. */
  guideId?: string;
  /**
   * Questions a barber actually asks that this feature answers. Feeds the
   * Assistant's local (zero-token) answering and the help corpus's derived
   * "where do I find X" replies.
   */
  questions?: string[];
  /**
   * False for destinations a read-only demo session must not reach — anything
   * tied to a real account or a real card. Omitted = fine in demo.
   */
  inDemo?: boolean;
  /**
   * False keeps an entry out of the browsable/searchable surfaces while still
   * making it RESOLVABLE by id. Public marketing pages live here: the help
   * corpus links to them, but they are not shop features.
   */
  listed?: boolean;
  /**
   * True keeps an UNLISTED entry reachable by typing. The directory (More)
   * still hides it, but "help" or "support" in the palette must not dead-end
   * on the one destination every seat is guaranteed to have.
   */
  searchable?: boolean;
}

/**
 * App Store 3.1.1: anything landing on the billing page is a purchase back
 * door inside the native shell. The ONE predicate every surface filters with
 * (FeatureSearch, the More sheet, and the help corpus used to carry three
 * subtly different copies of this rule).
 */
export function isBillingHref(href: string): boolean {
  return href.startsWith("/dashboard/billing");
}

/**
 * 🔴 THE KILL SWITCH for "Manage plan on getchairback.com ↗" inside the iOS
 * app (web components/UpgradeOnWebLink.tsx).
 *
 * Since the April 30, 2025 US court injunction (Epic v. Apple), Guideline 3.1.1
 * lets an app on the UNITED STATES storefront link out to buy on the web. The
 * app is US-only, so where the app used to say only "plans live on the web",
 * a barber now gets a button that opens billing in Safari - never inside the
 * WebView, and with no price shown in the app.
 *
 * If App Review objects, set this to false and redeploy the WEB: every in-app
 * surface goes back to its factual-only line at once, with no App Store build.
 * On the web it changes nothing - the normal billing link always shows there.
 *
 * Note this is separate from `isBillingHref` above: the nav (More sheet,
 * palette) still never routes the WebView itself onto the billing page.
 */
export const NATIVE_EXTERNAL_BILLING_LINK: boolean = true;

/**
 * The booking page is one route with five tabs, so half the registry's
 * destinations are `?tab=` deep links. Pinned here and asserted in the tests
 * because a tab that does not exist silently lands the barber on the DEFAULT
 * tab instead - which is how "Acuity & Square sync" spent its life dropping
 * people on the appointment book, three taps from the connect card.
 *
 * Keep in step with `tabs` in the web app's BookingManager.
 */
export const BOOKING_TABS = [
  "Appointments",
  "Waitlist",
  "Walk-ins",
  "Conflicts",
  "Staff",
  "Services",
  "Settings",
] as const;

export const FEATURE_INDEX: FeatureIndexEntry[] = [
  {
    id: "home",
    name: "Home",
    synonyms: ["dashboard", "overview", "today", "start", "main", "get started", "setup", "set up", "my day"],
    description: "Today's chair at a glance — what's booked and what needs you",
    href: "/dashboard",
    category: "account",
    // The ONE screen an employee seat has. Everything else 403s for them.
    minRole: "BARBER",
    readOnly: true,
    questions: ["what's on today", "show me my day", "where do I start"],
  },
  {
    id: "assistant",
    name: "Assistant",
    synonyms: ["help", "help me", "ask", "chatgpt", "claude", "ai help", "guide", "walkthrough", "what do I do", "what next"],
    description: "Ask what to do next, finish setup, and fix what's blocking you",
    href: "/dashboard/assistant",
    category: "account",
    // Deliberately BARBER: an employee's own setup tasks and the whole local
    // help corpus live here, and both are things they can act on alone.
    minRole: "BARBER",
    readOnly: true,
    questions: [
      "what do I do next",
      "why is my booking page unavailable",
      "help me finish setting up",
      "what needs my attention",
    ],
  },
  {
    id: "mini-site",
    name: "Public shop page",
    synonyms: [
      "mini site",
      "website",
      "landing page",
      "shop link",
      "page",
      "booking link",
      "booking page",
      "share my page",
      "instagram",
      "social links",
      "google reviews",
      "address",
      "bio",
    ],
    description: "Your own booking mini-site clients open from a link",
    href: "/dashboard/site",
    category: "brand",
    tourStepId: "shop-hero",
    requiresSetup: ["shop.slug"],
    questions: ["where is my booking link", "how do I share my page"],
  },
  {
    id: "themes",
    name: "Themes, fonts & branding",
    synonyms: ["theme", "colors", "fonts", "font", "accent", "logo", "branding", "style", "brand", "look"],
    description: "Make your page and rewards hub look like YOUR shop",
    href: "/dashboard/site",
    category: "brand",
    tourStepId: "shop-hero",
  },
  {
    id: "gallery",
    name: "Photo gallery",
    synonyms: ["photos", "pictures", "portfolio", "work", "images"],
    description: "Show off your cuts on the public page",
    href: "/dashboard/site",
    category: "brand",
    tourStepId: "shop-hero",
  },
  {
    // Shipped in #204 and never indexed, so "domain" - the exact word a barber
    // would type - returned nothing at all.
    id: "custom-domain",
    name: "Your own domain",
    synonyms: [
      "domain",
      "custom domain",
      "website address",
      "url",
      "dns",
      "godaddy",
      "namecheap",
      "www",
    ],
    description: "Point a domain you own at your ChairBack page",
    href: "/dashboard/site",
    category: "brand",
    minRole: "OWNER",
  },
  {
    // Acuity/Square connection lives inside the Booking tab's ConnectPlatforms
    // card. None of these words hit anything before.
    id: "integrations",
    name: "Acuity & Square sync",
    synonyms: [
      "acuity",
      "square",
      "sync",
      "connect",
      "integration",
      "import bookings",
      "existing calendar",
      "switch over",
      "booksy",
      "vagaro",
      "calendly",
      "google calendar",
      "migrate",
      "import my calendar",
      "connect acuity",
    ],
    description: "Keep your current booking site and sync it into ChairBack",
    // 🔴 ?tab=Settings, not the bare route. ConnectPlatforms - the card that
    // actually connects Acuity and Square - renders on the Settings tab, while
    // the bare route opens the appointment book. The help corpus and the
    // readiness engine both had this right and only the index had it wrong,
    // which is precisely why there is now one list instead of three.
    href: "/dashboard/booking?tab=Settings",
    category: "booking",
    minRole: "OWNER",
    questions: [
      "how do I connect square",
      "how do I connect acuity",
      "why did my integration stop syncing",
    ],
  },
  {
    // Same card as `integrations`, named for the moment it matters: Acuity
    // stopped accepting ChairBack's sign-in and the tile says Not syncing
    // (#526). MANAGER, because /api/acuity/oauth/start is requireManager.
    id: "acuity-reconnect",
    name: "Reconnect Acuity",
    synonyms: [
      "reconnect",
      "acuity not syncing",
      "not syncing",
      "acuity disconnected",
      "acuity login",
      "acuity sign in",
      "sync stopped",
    ],
    description: "Sign in to Acuity when it stops accepting ChairBack - your appointments and settings are kept",
    href: "/dashboard/booking?tab=Settings",
    category: "booking",
    questions: ["why does it say reconnect acuity", "why is acuity not syncing"],
  },
  {
    id: "shop-timezone",
    name: "Time zone",
    synonyms: ["timezone", "time zone", "clock", "wrong time", "hours are off"],
    description: "The time zone every booking and reminder is shown in",
    href: "/dashboard/account",
    category: "account",
    requiresSetup: ["shop.timezone"],
  },
  {
    id: "promotions",
    name: "Promotions",
    synonyms: ["promo", "deals", "specials", "discount", "sale", "blast", "text blast", "mass text"],
    description: "Run specials that show on your page and can be texted out",
    href: "/dashboard/promotions",
    category: "retention",
    tourStepId: "shop-promotions",
    tier: "pro",
  },
  {
    // A code a client types, or an offer for one client - not a special shown
    // on the page (that is Promotions). Off until the owner switches it on, on
    // this same page; a provider seat sees its own offers there.
    id: "offers",
    name: "Offers & codes",
    synonyms: ["offer", "offers", "promo code", "discount code", "coupon", "coupon code", "code", "personal offer", "free cut"],
    description: "Codes that take money off a booking, for anyone or one client",
    href: "/dashboard/offers",
    category: "retention",
    tier: "pro",
    minRole: "BARBER",
    questions: ["How do I make a promo code?", "Can I give one client a free cut?"],
  },
  {
    // Provider of the Month (config/providerAward.ts): the shop owner applies
    // with the stats they choose; ChairBack picks the winner.
    id: "provider-of-month",
    name: "Provider of the Month",
    synonyms: ["barber of the month", "of the month", "award", "apply for award", "winner", "spotlight"],
    description: "Apply to be ChairBack's pick of the month, with your own stats",
    href: "/dashboard/award",
    category: "brand",
    minRole: "OWNER",
    questions: ["How do I become Barber of the Month?"],
  },
  {
    id: "reviews",
    name: "Reviews",
    synonyms: ["ratings", "stars", "testimonials", "feedback"],
    description: "Clients review on your page; you approve what shows",
    href: "/dashboard/reviews",
    category: "brand",
    tourStepId: "shop-reviews",
  },
  {
    id: "online-booking",
    name: "Online booking",
    // 🔴 The settings vocabulary (buffer, lead time, days ahead) and the book's
    // verbs (walk in) deliberately live on `booking-rules` and `appointments`
    // instead. This entry is the HUB and opens the bare route; when it also
    // claimed those words it tied with them on score and won on alphabetical
    // tie-break, sending "buffer" to the appointment book rather than to the
    // setting called buffer.
    synonyms: ["book", "booking", "scheduling", "calendar", "agenda", "online booking", "take bookings"],
    description: "Your own booking engine — services, staff, hours, agenda",
    href: "/dashboard/booking",
    category: "booking",
    tourStepId: "shop-book-cta",
    questions: [
      "how do I enable my booking page",
      "how do I pause bookings",
      "what openings do I have",
    ],
  },
  {
    id: "appointments",
    name: "Appointments",
    synonyms: ["book appointment", "new appointment", "add appointment", "walk in", "reschedule", "cancel", "cancel appointment", "move appointment", "no show", "mark no show", "check in", "today's appointments"],
    description: "The day's book — create, move, cancel and check people in",
    href: "/dashboard/booking?tab=Appointments",
    category: "booking",
    questions: [
      "show me tomorrow's appointments",
      "how do I reschedule somebody",
      "how do I mark a no-show",
      "how do I add a walk-in",
    ],
  },
  {
    id: "staff",
    name: "Staff & providers",
    synonyms: ["barbers", "team", "providers", "employees", "chairs", "staff hours", "weekly hours", "hours", "open hours", "opening hours", "schedule", "availability", "time off", "vacation", "day off", "days off", "lunch break", "lunch", "break", "closed", "block off", "block time", "blocked time", "working hours", "add barber", "add a provider"],
    description: "Multiple barbers, each with their own services and hours",
    href: "/dashboard/booking?tab=Staff",
    category: "booking",
    requiresSetup: ["shop.staff.active"],
    questions: [
      "how do I add a barber",
      "how do I change my hours",
      "how do I block time",
    ],
  },
  {
    id: "services",
    name: "Services & pricing",
    synonyms: ["services", "menu", "prices", "price", "price list", "haircut", "service list", "duration", "service group", "group", "add service", "add a service", "edit service", "change price", "photo", "description", "service photo", "holiday", "holiday pricing", "special date", "max per day"],
    description: "Your service menu with durations and prices",
    href: "/dashboard/booking?tab=Services",
    category: "booking",
    tourStepId: "book-services",
    requiresSetup: ["shop.service.active"],
    questions: ["how do I create a service", "take me to my services"],
  },
  {
    id: "day-pricing",
    name: "Day-specific pricing & durations",
    synonyms: ["saturday price", "weekend price", "weekend pricing", "price overrides", "surge", "day rates", "holiday price", "specific date", "sunday surcharge", "date pricing"],
    description: "Charge (or pace) differently per weekday — shown honestly at booking",
    href: "/dashboard/booking?tab=Services",
    category: "booking",
    tourStepId: "book-services",
  },
  {
    // The card at the top of the Services tab, shown while Acuity is
    // connected (#524). Never a bare "services": that is Services & pricing.
    id: "acuity-service-import",
    name: "Import services from Acuity",
    synonyms: [
      "import services",
      "import my services",
      "acuity services",
      "copy services from acuity",
      "services from acuity",
    ],
    description: "Copy your Acuity services in - see the list first, and only what's missing is added",
    href: "/dashboard/booking?tab=Services",
    category: "booking",
    questions: ["can I import my services from acuity"],
  },
  {
    id: "addons",
    name: "Service add-ons",
    synonyms: ["extras", "upsell", "hot towel", "add ons", "addons"],
    description: "Optional extras clients tack on at booking",
    href: "/dashboard/booking?tab=Services&section=extras",
    category: "booking",
    tourStepId: "book-addons",
  },
  {
    id: "targeted-slots",
    name: "Special-priced slots",
    synonyms: ["targeted slots", "late night", "flash slot", "one-off slot", "special price", "model rate"],
    description: "Publish one-off bookable slots at their own price, badged in the picker",
    href: "/dashboard/booking?tab=Services&section=dates",
    category: "booking",
    tourStepId: "book-slots",
  },
  {
    id: "waitlist",
    name: "Waitlist",
    synonyms: ["wait list", "fully booked", "cancellations", "standby"],
    description: "Full days feed a waitlist; freed slots ping the queue automatically",
    // The QUEUE has had its own tab since the waitlist shipped; Settings only
    // holds the on/off switch. "Open waitlist" means the people waiting.
    href: "/dashboard/booking?tab=Waitlist",
    category: "booking",
    tourStepId: "book-waitlist",
    tier: "pro",
    questions: ["how do I use the waitlist", "who is waiting"],
  },
  {
    id: "walk-ins",
    name: "Walk-in queue",
    // "walk in" itself belongs to the `appointments` entry (the one-tap
    // retroactive recorder lives on the book); this is the LIVE LINE.
    // NOT the waitlist either: that queue is "call me when a future slot
    // opens" - this one is "I am standing in the shop right now".
    synonyms: ["live queue", "walk-in line", "walk-ins", "walk-in queue", "kiosk", "queue", "the line", "check-in queue", "who is waiting now"],
    description: "Today's live line — kiosk check-ins, claims, and service starts",
    href: "/dashboard/booking?tab=Walk-ins",
    category: "booking",
    // No tier and no flag on purpose: pricing is undecided (the feature is
    // dark behind WALK_IN_MODE_ENABLED + Shop.walkInEnabled), and the
    // waitlist precedent gates the TAB's content, not the destination - a
    // manager whose shop has it off sees the tab explain how to turn it on.
    questions: ["who is in the walk-in line", "how do walk-in check-ins work"],
  },
  {
    id: "conflicts",
    name: "Conflicts",
    // The manager's list of double-booked chairs: every walk-in that was
    // RECORDED over something already on the chair (#439/#440). "walk in"
    // stays with `appointments`; this is the inbox where a collision waits
    // until a person deals with it. The NOUN ("double booking", "double
    // booked") lands here; the verb ("double book") is `book-anyway`, which
    // makes one on purpose and is not listed here.
    synonyms: ["double-booked", "double booked", "double booking", "conflict", "conflicts tab", "unresolved conflicts", "booking conflicts"],
    description: "Double-booked chairs waiting for someone to deal with them",
    href: "/dashboard/booking?tab=Conflicts",
    category: "booking",
    // The API is requireManager; a barber seat never reaches it.
    minRole: "MANAGER",
    questions: ["do I have any double-booked chairs", "what is the conflicts tab"],
  },
  {
    id: "requests",
    name: "Appointment requests",
    synonyms: ["leads", "request form", "inquiries", "contact"],
    description: "A lead inbox for shops that want requests before bookings",
    href: "/dashboard/requests",
    category: "booking",
    questions: ["do I have any booking requests to review"],
  },
  {
    id: "booking-rules",
    name: "Booking rules",
    synonyms: ["lead time", "minimum notice", "last-minute booking limit", "future booking limit", "how far out", "days ahead", "buffer", "turnaround", "cleanup time", "pause bookings", "stop taking bookings", "booking settings"],
    description: "How far ahead people can book, how much notice you need, and gaps between cuts",
    href: "/dashboard/booking?tab=Settings",
    category: "booking",
    questions: [
      "how do I pause bookings",
      "how far ahead can people book",
      "how much notice do I need",
    ],
  },
  {
    id: "booking-questions",
    name: "Booking questions",
    synonyms: [
      "intake",
      "intake form",
      "custom fields",
      "extra fields",
      "ask questions",
      "customer info",
      "service address",
      "vehicle info",
      "year make model",
      "more information",
      "specific requests",
      "notes at booking",
    ],
    description: "Ask for what you can't start the job without - an address, a vehicle, a request",
    href: "/dashboard/booking?tab=Settings",
    category: "booking",
    questions: [
      "how do I get more information when someone books",
      "can I ask for an address at booking",
      "how do I collect vehicle information",
      "can customers add a note when they book",
    ],
  },
  {
    // The "Your policies" card, last on the Settings tab (#537). NOT "rules":
    // that word is the Booking rules entry's name, and a bare synonym here
    // would pull "rules" onto a page about a checklist.
    id: "booking-policies",
    name: "Your policies",
    synonyms: [
      "policy",
      "policies",
      "booking policy",
      "booking policies",
      "checklist",
      "policy checklist",
      "shop rules",
      "before you book",
      "agree before booking",
    ],
    description: "Your rules in your own words, plus a checklist customers check off before they can book",
    href: "/dashboard/booking?tab=Settings",
    category: "booking",
    questions: [
      "how do I add my booking policies",
      "can customers agree to my rules before they book",
    ],
  },
  {
    // Book anyway lives inside New appointment and the edit sheet (#538), so
    // it resolves to the book. "double booked" itself stays with Conflicts,
    // the list of walk-ins recorded over a booked chair.
    id: "book-anyway",
    name: "Book anyway",
    synonyms: [
      "double book",
      "double-book",
      "force",
      "force a booking",
      "book over",
      "overbook",
      "squeeze in",
      "double-booked chip",
      "custom time",
    ],
    description: "Book someone in over a taken time on purpose - marked Double-booked on the calendar",
    href: "/dashboard/booking?tab=Appointments",
    category: "booking",
    questions: ["can I book over another appointment", "how do I double-book on purpose"],
  },
  {
    id: "booking-approval",
    name: "Request-before-booking",
    synonyms: ["approve bookings", "approval", "pending bookings", "screen clients"],
    description: "New bookings hold the slot as pending until you approve them",
    href: "/dashboard/booking?tab=Settings",
    category: "booking",
    questions: ["how do I approve bookings before they're confirmed"],
  },
  {
    id: "recurring",
    name: "Recurring appointments",
    synonyms: ["repeat", "every 2 weeks", "standing appointment", "series"],
    description: "Book a client's standing every-N-weeks slot in one shot",
    href: "/dashboard/booking",
    category: "booking",
  },
  {
    id: "pay-ahead",
    name: "Card & Apple Pay at booking",
    synonyms: ["stripe", "card payments", "payments", "apple pay", "pay ahead", "prepay", "deposit", "card on file", "tax", "receipt", "refund", "cancellation policy", "cancellation fee", "cancel fee", "late cancel", "no show fee"],
    description: "Collect payment when they book — money hits your Stripe account",
    href: "/dashboard/payments",
    category: "money",
    tourStepId: "book-checkout",
    minRole: "OWNER",
    inDemo: false,
    questions: [
      "how do deposits work",
      "how do I change my cancellation policy",
    ],
  },
  {
    id: "pay-direct",
    name: "Zelle / Venmo / Cash App",
    synonyms: ["zelle", "venmo", "cashapp", "cash app", "pay direct", "no fees"],
    description: "Show your handles on the confirmation — clients pay you direct, 0% fees",
    href: "/dashboard/payments",
    category: "money",
    tourStepId: "book-checkout",
    minRole: "OWNER",
  },
  {
    // The tip-policy toggle shipped inside the payments page with no words of
    // its own, so "tip" - the single most obvious thing to type - found the
    // card that says "mul-TIP-le" and nothing else.
    id: "tips",
    name: "Tips",
    synonyms: ["tip", "tipping", "gratuity", "price includes tip", "tip included", "tips included", "online tips", "leave a tip"],
    description: "Let clients tip online after a visit, and say whether prices include a tip",
    href: "/dashboard/payments#tips",
    category: "money",
    minRole: "OWNER",
  },
  {
    id: "reminders",
    name: "Automatic reminders",
    synonyms: ["24 hour reminder", "notifications", "confirmations", "reminder", "text reminder", "text reminders", "confirmation text", "email reminder", "day before", "booking alerts"],
    description: "Booking confirmations plus 24h and 2h reminders, hands-off",
    href: "/dashboard/booking?tab=Settings",
    category: "booking",
    tourStepId: "book-confirmation",
    questions: ["how do I turn on booking alerts", "why didn't I get notified"],
  },
  {
    id: "check-in",
    name: "“On my way” check-in",
    synonyms: ["on my way", "eta", "running late", "arrived", "en route"],
    description: "Clients tap once before the cut; you see live status on the agenda",
    href: "/dashboard/booking",
    category: "booking",
    tourStepId: "manage-checkin",
  },
  {
    id: "punch-cards",
    name: "Punch cards & rewards",
    synonyms: ["loyalty", "punches", "stamps", "free cut", "reward menu"],
    description: "Automatic digital punch cards — visits earn, rewards redeem at the chair",
    href: "/dashboard/rewards",
    category: "retention",
    tourStepId: "rewards-punch-card",
    // 🔴 NOT FLAGGED, ON PURPOSE. This page holds the rewards on/off switch, so
    // hiding it while rewards were off hid the only way to turn them back on.
    // The features that exist only while rewards are ON keep the flag below.
  },
  {
    id: "vip-cards",
    name: "VIP & custom cards",
    synonyms: ["vip", "vips", "exclusive card", "invite only", "card types"],
    description: "Extra card types — including invite-only VIP cards for your best clients",
    href: "/dashboard/rewards",
    category: "retention",
    tourStepId: "rewards-extras",
    flag: "rewardsEnabled",
  },
  {
    id: "loyalty-tiers",
    name: "Loyalty status tiers",
    synonyms: ["bronze", "silver", "gold", "status", "tier", "tiers", "tier visits", "visits needed", "levels", "member", "vip status", "badge"],
    // 🔴 Said "on lifetime visits" long after tiers became configurable
    // (visits and/or money, per month or across their history).
    description: "Clients climb Bronze → Silver → Gold on the visits or amount spent you choose",
    href: "/dashboard/rewards#tiers",
    category: "retention",
    tourStepId: "rewards-extras",
    flag: "rewardsEnabled",
  },
  {
    // The card under the rewards switch (#528). Flagged: it renders only while
    // rewards are on, and the API answers 409 rewards_off otherwise.
    id: "past-visits",
    name: "Past visits",
    synonyms: [
      "credit past visits",
      "credit old visits",
      "old visits",
      "visits before rewards",
      "rewards start date",
    ],
    description: "Give punches for visits from before you turned rewards on - nothing is sent to customers",
    href: "/dashboard/rewards",
    category: "retention",
    flag: "rewardsEnabled",
    questions: ["can old visits earn punches"],
  },
  {
    // The composer, on its own page since Messages moved off the bottom of
    // Clients (#532/#534 built it). Its name carries "service"
    // on purpose: "by service" reduces to the single token "service" once the
    // stopword goes, and only a name hit plus the exact-synonym bonus puts the
    // composer ahead of Services & pricing for it.
    id: "message-clients",
    name: "Send a message to your clients",
    synonyms: [
      "message your clients",
      "by service",
      "by tier",
      "send by service",
      "message by service",
      "broadcast",
      "announcement",
      "email my clients",
      "notify my clients",
      "message all clients",
      "message my gold",
      "only gold",
    ],
    description: "One app notification or email to everyone, a rewards tier, or the clients who had a service",
    href: "/dashboard/clients/messages",
    category: "retention",
    questions: [
      "how do I message only my gold clients",
      "how do I email the clients who had a certain service",
    ],
  },
  {
    id: "rebook-nudges",
    name: "Rebooking nudges",
    synonyms: ["nudge", "nudges", "win back", "winback", "lapsed clients", "lapsed", "overdue", "rebook", "come back", "haven't been back", "retention"],
    description: "Overdue clients get an automatic 'time to rebook' app notification",
    href: "/dashboard/nudges",
    category: "retention",
    tourStepId: "rewards-extras",
    tier: "pro",
    questions: ["who should I rebook", "who hasn't been back"],
  },
  {
    id: "clients",
    name: "Client book",
    // The messaging words moved to `message-clients`, the composer's own entry:
    // same page, but the result now says what the barber was looking for.
    synonyms: ["customers", "customer list", "contacts", "contact list", "client list", "crm", "export", "csv", "import", "import clients", "merge", "merge clients", "duplicate client", "opt out", "consent", "unsubscribe", "client notes", "notes", "tags", "my clients", "marketing email"],
    description: "Your client list — yours to keep, filter, and export",
    href: "/dashboard/clients",
    category: "data",
    questions: [
      "how do I merge duplicate clients",
      "why can't I text this client",
    ],
  },
  {
    // The guide page under Clients (Snow, 2026-10-15). Booksy exports a CSV;
    // TheCut has no export, so its clients come from the phone's contacts.
    id: "switch-from-booksy-thecut",
    name: "Switching from Booksy or TheCut",
    synonyms: [
      "thecut",
      "the cut app",
      "switch from booksy",
      "switching from booksy",
      "leave booksy",
      "move from booksy",
      "switch from thecut",
      "leave thecut",
      "phone contacts",
      "import contacts",
      "contacts file",
      "vcf",
      "vcard",
      "bring my reviews",
      "move my reviews",
    ],
    description: "Bring your clients and hours across, and ask your regulars for reviews",
    href: "/dashboard/clients/switch",
    category: "data",
    questions: ["how do I switch from booksy", "how do I import my clients from thecut"],
  },
  {
    id: "leaderboard",
    name: "Client leaderboard",
    synonyms: ["top clients", "best clients", "vips", "ranking"],
    description: "Who's visited most, spent most, and is due next",
    href: "/dashboard/leaderboard",
    category: "data",
    readOnly: true,
  },
  {
    id: "insights",
    name: "Insights & trends",
    synonyms: ["analytics", "stats", "numbers", "charts", "revenue", "earnings", "income", "money", "trends", "reports", "goal", "chair time", "utilization", "how busy", "busiest", "top services", "daily target", "quota", "planner", "how am I doing"],
    description: "Visits, revenue, retention, and loyalty trends over time",
    href: "/dashboard/insights",
    category: "data",
    readOnly: true,
    questions: ["where are my reports", "am I on pace for my goal"],
  },
  {
    id: "activity",
    name: "Activity feed",
    synonyms: ["history", "log", "recent", "timeline"],
    description: "Everything that happened across your shop, in order",
    href: "/dashboard/activity",
    category: "data",
    readOnly: true,
  },
  {
    // The old nav strip had an Inbox pill; when the 5-tab nav replaced it, this
    // index became the ONLY route to every non-tab page — and Inbox had no
    // entry, orphaning the receptionist's SMS threads entirely.
    id: "inbox",
    name: "Inbox",
    synonyms: ["messages", "texts", "conversations", "sms", "replies", "chat", "text a client", "message a client", "send a text"],
    description: "Text conversations with your clients, including AI receptionist chats",
    href: "/dashboard/inbox",
    category: "data",
    tier: "pro_ai",
  },
  {
    // Same orphaning as inbox: the Team pill died with the old nav strip.
    // Distinct from "staff" (providers with services and hours, under Booking) —
    // this is who can SIGN IN to the dashboard.
    id: "team",
    name: "Team logins",
    synonyms: [
      "team",
      "employees",
      "invite",
      "seats",
      "staff logins",
      "roles",
      "independent",
      "booth renters",
      "team link",
      "booth rent",
      "team activity",
      "team totals",
      "team schedules",
    ],
    description:
      "Your team: independent providers who link their own business, and who can sign in",
    href: "/dashboard/team",
    category: "account",
    minRole: "OWNER",
    questions: ["how do I invite a team member"],
  },
  {
    // The MEMBER's side of an independent team: a business linked to someone
    // else's shop, and the switches for what that shop can see.
    id: "teams",
    name: "Teams you're on",
    synonyms: [
      "join a team",
      "shop team",
      "leave team",
      "what my shop sees",
      "share my numbers",
      "my booth rent",
    ],
    description: "Link your business to a shop's team, and choose what they can see",
    href: "/dashboard/teams",
    category: "account",
    minRole: "OWNER",
  },
  {
    // A mentor working INSIDE a student's shop, both sides consenting
    // (routes/mentorship.ts). Not the team's numbers-only mentor pairing,
    // which lives on the Team page.
    id: "mentoring",
    // Not plain "Mentoring": the generated "where do I find Mentoring" would
    // contain the phrase "find me" and steal it from find-my-shop.
    name: "Student mentoring",
    synonyms: [
      "mentor",
      "mentorship",
      "student",
      "students",
      "my mentor",
      "remove my mentor",
      "apprentice",
    ],
    description: "Mentor students in their own shops, or manage the mentors you've let in",
    href: "/dashboard/mentoring",
    category: "account",
    minRole: "OWNER",
    questions: ["how do I mentor a student"],
  },
  {
    id: "receptionist",
    // This pointed at /dashboard/billing, which made the receptionist
    // UNREACHABLE inside the iOS app: both FeatureSearch and MoreSheet strip
    // every billing href for Guideline 3.1.1, so the feature that justifies the
    // top tier appeared in neither surface. It now has its own page, which
    // quotes no price and can therefore render natively.
    name: "AI receptionist",
    synonyms: [
      "ai",
      "text booking",
      "sms assistant",
      "answering",
      "missed calls",
      "auto reply",
      "robot",
      "assistant",
      "phone number",
      "shop number",
      "text number",
      "texting number",
      "business number",
      "twilio",
    ],
    description: "An AI that books clients over text when you're behind the chair",
    href: "/dashboard/receptionist",
    category: "account",
    tier: "pro_ai",
  },
  {
    id: "billing",
    name: "Plan & billing",
    synonyms: ["subscription", "upgrade", "premium", "plan", "my plan", "quota", "texts left", "sms usage", "invoice", "cancel plan", "cancel subscription", "comped"],
    description: "Your ChairBack plan, email allowance, and add-ons",
    href: "/dashboard/billing",
    category: "money",
    minRole: "OWNER",
    inDemo: false,
  },
  {
    id: "referrals",
    name: "Refer a barber",
    synonyms: [
      "referral",
      "refer a friend",
      "invite",
      "share",
      "free month",
      "referral link",
      // The partner program's card lives on this page too.
      "referral code",
      "partner earnings",
      "affiliate earnings",
    ],
    description: "Send your link — they get an extra month, you get one free",
    href: "/dashboard/referrals",
    // Grouped with the other "your account" surfaces in the More tab: this is
    // about the barber's own plan, not something their clients ever see.
    category: "account",
    minRole: "OWNER",
  },
  {
    id: "affiliates",
    name: "Affiliates",
    synonyms: [
      "affiliate",
      "affiliate program",
      "refer and earn",
      "get paid",
      "affiliate credit",
      "affiliate link",
      "partner",
      "promote",
      "bring a business",
    ],
    description: "Get paid through the ChairBack affiliate program for every business you bring on",
    href: "/dashboard/affiliates",
    // Same shelf as referrals: the owner's own plan, never a client-facing thing.
    category: "account",
    minRole: "OWNER",
    // A platform flag, not a shop switch: while the program is dark the page
    // 404s, so the entry must not exist anywhere - nav, search, assistant.
    flag: "affiliateProgramEnabled",
    inDemo: false,
  },
  {
    id: "live-demo",
    name: "Live client demo",
    synonyms: ["demo", "tour", "what clients see", "walkthrough", "preview"],
    description: "Walk through everything your clients get, on a real demo shop",
    href: "/demo",
    category: "account",
    minRole: "BARBER",
    readOnly: true,
  },
  {
    id: "account",
    name: "Account & security",
    synonyms: [
      "account",
      "profile",
      "password",
      "change password",
      "change email",
      "login email",
      "avatar",
      "profile photo",
      "delete account",
      "my name",
      "sign out",
      "log out",
      "logout",
      "dark mode",
      "light mode",
      "appearance",
      "push notifications",
      "push",
      "app",
      "mobile app",
      "download the app",
      "email",
    ],
    description: "Your name, photo, password, sign-in, and account deletion",
    href: "/dashboard/account",
    category: "account",
    // Every seat has a personal account page, employee seats included — it is
    // where in-app account deletion lives (App Store 5.1.1(v)).
    minRole: "BARBER",
    inDemo: false,
  },
  {
    id: "dashboard-tour",
    name: "Dashboard walkthrough",
    synonyms: ["dashboard demo", "owner demo", "where is", "orientation", "tour the dashboard"],
    description: "A guided lap of the barber side — agenda, clients, rewards, insights",
    href: "/dashboard?tour=1",
    category: "account",
    minRole: "BARBER",
    readOnly: true,
  },
  {
    // "qr code" used to be a synonym on Themes, which has no QR code. The card
    // renders on Home (and on Booking -> Settings); Home is the one every
    // manager already has open.
    id: "qr-code",
    name: "Scan-to-book QR code",
    synonyms: ["qr", "qr code", "scan to book", "sticker", "flyer", "poster", "print", "counter card"],
    description: "A code clients scan to open your booking page — print it for the counter",
    href: "/dashboard#qr",
    category: "brand",
    readOnly: true,
  },

  /* ---------------------------------------------------------------------- *
   * Public pages. RESOLVABLE but not LISTED: the help corpus links to these,
   * so they must have ids rather than hand-written hrefs, but they are not
   * shop features and have no business in the palette or the More sheet.
   * ---------------------------------------------------------------------- */
  {
    // The first-run "connect your calendar" step. Unlisted because a shop that
    // already picked a booking source has no business finding it in the
    // directory, but the onboarding card and the readiness engine both need to
    // NAME it rather than type it.
    id: "onboarding-connect",
    name: "Connect your booking calendar",
    synonyms: ["onboarding", "first setup", "connect calendar", "get set up"],
    description: "Pick a booking source — Acuity, Square, or ChairBack's own",
    href: "/onboarding/connect",
    category: "booking",
    minRole: "OWNER",
    listed: false,
  },
  {
    id: "support",
    name: "Contact support",
    synonyms: ["support", "help", "contact", "contact us", "contact support", "email us", "human", "talk to a person", "bug", "report a problem", "something is broken"],
    description: "Reach a person at ChairBack",
    href: "/support",
    category: "account",
    minRole: "BARBER",
    readOnly: true,
    listed: false,
    searchable: true,
  },
  {
    id: "privacy",
    name: "Privacy policy",
    synonyms: ["privacy", "data", "gdpr", "policy"],
    description: "What ChairBack stores and why",
    href: "/privacy",
    category: "account",
    minRole: "BARBER",
    readOnly: true,
    listed: false,
  },
  {
    id: "pricing",
    name: "Pricing",
    synonyms: ["pricing", "cost", "how much"],
    description: "What ChairBack costs",
    href: "/pricing",
    category: "money",
    minRole: "BARBER",
    readOnly: true,
    listed: false,
    inDemo: false,
  },
  {
    id: "signup",
    name: "Create your shop",
    synonyms: ["sign up", "register", "get started", "new account"],
    description: "Start a ChairBack shop",
    href: "/signup",
    category: "account",
    minRole: "BARBER",
    readOnly: true,
    listed: false,
    inDemo: false,
  },
];

/* ========================== resolution ================================== */

const BY_ID: ReadonlyMap<string, FeatureIndexEntry> = new Map(
  FEATURE_INDEX.map((f) => [f.id, f]),
);

/** Look an entry up by id. Returns undefined for an id we do not publish. */
export function featureById(id: string): FeatureIndexEntry | undefined {
  return BY_ID.get(id);
}

const ROLE_RANK: Record<SeatRole, number> = { BARBER: 0, MANAGER: 1, OWNER: 2 };

/**
 * "Does this seat rank at or above the one required?"
 *
 * 🔴 EXPORTED SO THERE IS ONE ORDERING. The MCP tool-policy matrix asks the same
 * question this file's `resolveFeature` does, and a second copy of
 * `{ BARBER: 0, MANAGER: 1, OWNER: 2 }` living somewhere else is precisely how a
 * role check drifts: someone adds a role, updates one table, and an employee
 * quietly outranks a manager on one surface only.
 */
export function roleMeets(role: SeatRole, required: SeatRole): boolean {
  return ROLE_RANK[role] >= ROLE_RANK[required];
}

/**
 * Everything the registry needs to know about WHO is asking. Every field has a
 * permissive default so a caller that knows nothing still gets the owner-on-web
 * behaviour the product had before this file existed.
 */
export interface NavContext {
  /** The caller's role in the shop being acted on. */
  role?: SeatRole;
  /** Billing access — false only for a genuinely lapsed shop. */
  hasAccess?: boolean;
  /** The receptionist add-on entitlement. */
  hasPremiumAi?: boolean;
  /** Read-only demo session. */
  demo?: boolean;
  /** Inside the iOS/Android shell (App Store Guideline 3.1.1). */
  inApp?: boolean;
  /**
   * Inside the shell, the caller will OPEN a billing destination in Safari
   * rather than navigate to it: an app build that announces `openWeb`, with
   * NATIVE_EXTERNAL_BILLING_LINK on (web lib/useNativeBillingLink.ts). Only a
   * surface that renders billing rows as that Safari action may pass it - the
   * More sheet and the palette do. Anyone else keeps the 3.1.1 denial.
   */
  billingOnWeb?: boolean;
  /** Shop flags that are switched OFF. */
  flagsOff?: readonly FeatureFlag[];
}

/** Why a destination was withheld. Surfaces turn these into an explanation. */
export type NavDenial =
  | "unknown_feature"
  | "role"
  | "plan"
  | "flag"
  | "demo"
  | "in_app";

export type NavResolution =
  | { ok: true; entry: FeatureIndexEntry; href: string; label: string }
  | { ok: false; reason: NavDenial; entry?: FeatureIndexEntry };

/**
 * The one function that turns a feature id into a place a given caller may
 * actually go.
 *
 * 🔴 It refuses rather than degrades. There is no "closest available page"
 * fallback, because a link that silently lands somewhere else is worse than an
 * honest "your manager has to do this" — that was the whole complaint about
 * the old hard-coded lists, which happily handed employees manager pages.
 */
export function resolveFeature(id: string, ctx: NavContext = {}): NavResolution {
  const entry = BY_ID.get(id);
  if (!entry) return { ok: false, reason: "unknown_feature" };

  const role = ctx.role ?? "OWNER";
  if (!roleMeets(role, entry.minRole ?? "MANAGER")) {
    return { ok: false, reason: "role", entry };
  }

  if (entry.flag && (ctx.flagsOff ?? []).includes(entry.flag)) {
    return { ok: false, reason: "flag", entry };
  }

  // 3.1.1 before plan: inside the shell a billing href must not be reachable
  // AT ALL, including as the explanation for why something is locked. The one
  // exception opens it in Safari instead (`billingOnWeb`), never the WebView.
  if (ctx.inApp && isBillingHref(entry.href) && ctx.billingOnWeb !== true) {
    return { ok: false, reason: "in_app", entry };
  }

  if (ctx.demo && entry.inDemo === false) {
    return { ok: false, reason: "demo", entry };
  }

  // A tier tag only bites once access has actually lapsed. Trialing shops are
  // plan "free" WITH access and must not be locked out of anything.
  if (entry.tier && ctx.hasAccess === false) {
    return { ok: false, reason: "plan", entry };
  }
  if (entry.tier === "pro_ai" && ctx.hasPremiumAi === false) {
    return { ok: false, reason: "plan", entry };
  }

  return { ok: true, entry, href: entry.href, label: entry.name };
}

/**
 * `resolveFeature` when all the caller wants is a link, and a denial simply
 * means "render nothing". Never throws and never invents a route.
 */
export function resolveHref(id: string, ctx: NavContext = {}): string | null {
  const r = resolveFeature(id, ctx);
  return r.ok ? r.href : null;
}

/**
 * True when this feature stays reachable for a shop whose billing has lapsed.
 * DERIVED from `tier` rather than stored: the two could never disagree, and a
 * second field would just be somewhere for them to drift apart.
 */
export function availableWhenLapsed(entry: FeatureIndexEntry): boolean {
  return entry.tier === undefined;
}

/** True when an employee seat may open this feature. */
export function availableToBarberSeat(entry: FeatureIndexEntry): boolean {
  return (entry.minRole ?? "MANAGER") === "BARBER";
}

/**
 * The browsable/searchable slice for a given caller: listed entries this
 * context is allowed to reach.
 *
 * A LOCKED premium feature is still returned. The palette and the More sheet
 * render it with a diamond and its page explains the lock — hiding it would
 * mean a barber cannot discover what upgrading buys. Only entries genuinely
 * absent for this caller (wrong role, flag off, forbidden in the shell) drop
 * out, which is why `hasAccess` is not consulted here.
 */
export function visibleFeatures(ctx: NavContext = {}): FeatureIndexEntry[] {
  return FEATURE_INDEX.filter((f) => {
    if (f.listed === false) return false;
    const r = resolveFeature(f.id, { ...ctx, hasAccess: true, hasPremiumAi: true });
    return r.ok;
  });
}

/**
 * `visibleFeatures` plus the unlisted entries flagged `searchable` - the index
 * the palette types against. The directory (More) stays on `visibleFeatures`;
 * a public page has no shelf there, but "help" typed into a search box must
 * land somewhere.
 */
export function searchableFeatures(ctx: NavContext = {}): FeatureIndexEntry[] {
  return FEATURE_INDEX.filter((f) => {
    if (f.listed === false && f.searchable !== true) return false;
    const r = resolveFeature(f.id, { ...ctx, hasAccess: true, hasPremiumAi: true });
    return r.ok;
  });
}

/**
 * The absolute URL for a feature, for a link that has to survive leaving the
 * product (an assistant's answer, an email).
 *
 * 🔴 On iOS this opens the WEBSITE, not the app, for every /dashboard
 * destination: the app claims only /r/*, /team/join* and /auth/mobile/callback*
 * in its apple-app-site-association, and an unclaimed path goes to Safari. The
 * barber shell is itself a WebView of /dashboard, so the page is the same one
 * either way — but do not describe these as app deep links until AASA actually
 * claims /dashboard/* AND a build carrying that claim has shipped (iOS refreshes
 * the file only on reinstall or CDN expiry).
 */
export function featureUrl(id: string, origin: string, ctx: NavContext = {}): string | null {
  const href = resolveHref(id, ctx);
  return href === null ? null : `${origin.replace(/\/$/, "")}${href}`;
}
