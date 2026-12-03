import { MOBILE_APP } from "@chairback/config/constants";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cookies } from "next/headers";
import { DEMO } from "@chairback/config/demo";
import { SESSION_COOKIE_NAME } from "@chairback/config/constants";
import { APP_NAME, type CadenceKey } from "@chairback/config/constants";
import { apiPublicGet } from "@/lib/api";
import { keepTokenPageOnDomain } from "@/lib/customDomainVisit";
import { RewardsClient } from "../RewardsClient";

export interface RewardsData {
  shop: {
    name: string;
    // Master rewards switch. False = this page is a booking/visit hub with NO
    // punch/reward surfaces (the API also empties rewards/cards/redemptions).
    // Optional so a web deploy ahead of the API defaults to the old behavior.
    rewardsEnabled?: boolean;
    bookingUrl: string | null;
    logoUrl: string | null;
    accentColor: string | null;
    // The barber's page identity (PAGE_THEMES / PAGE_FONTS / LAYOUT_STYLES keys).
    // The rewards page renders in these so it matches the shop's public mini-site.
    theme: string | null;
    fontKey: string | null;
    layoutStyle: string | null;
    // Content control set by the barber: an optional welcome line and the list of
    // visible REWARDS_SECTIONS keys (always non-empty from the API; defaults to all).
    rewardsWelcome: string | null;
    rewardsSections: string[];
    pageSlug: string | null;
    /** The shop's AI text line, or null when texting wouldn't be answered.
     *  Optional so a web deploy ahead of the API just renders nothing. */
    receptionistNumber?: string | null;
  };
  client: { firstName: string | null };
  // Apple Wallet punch card: available once the API's WALLET_* env is set.
  // Optional so a web deploy ahead of the API doesn't break the page.
  /** `available` = the punch CARD (needs rewards on). `appointment` = the
   *  BOOKING, gated only on its own certs. Each dark until configured. */
  wallet?: { available: boolean; appointment?: boolean };
  // Self-reported visit cadence. `preference` is null until the client answers
  // the one-tap prompt; `computed` is true once there's enough visit history for
  // the engine to derive a cadence (after which the prompt is moot).
  cadence: {
    preference: CadenceKey | null;
    computed: boolean;
  };
  // Loyalty status tier under the shop's rules. `tier` is null below the first
  // tier; `nextTier` says what is left to reach the next one (or the first, for
  // a brand-new client), and is null once the top tier is reached.
  loyalty: {
    tier: "BRONZE" | "SILVER" | "GOLD" | null;
    label: string | null;
    color: string | null;
    visits: number;
    /** 0..1 toward the next tier, for the progress bar. */
    fraction: number;
    /** What this shop gives at the tier they hold. Null if it has not said. */
    perk: string | null;
    nextTier: {
      label: string;
      visitsAway: number;
      perk: string | null;
      /** "1 more visit in the last 30 days to reach Gold". Absent from an older API. */
      summary?: string | null;
      /** Whether every requirement must be met, or any one. Absent from an older API. */
      match?: "all" | "any";
      /** Each requirement's standing, in words. Absent from an older API. */
      requirements?: Array<{ kind: string; met: boolean; text: string }>;
    } | null;
    /**
     * Every tier at this shop, lowest first: what it takes (the shop's rule in
     * words) and what it gets (the shop's perk). Empty with rewards off;
     * absent from an older API. Drives "Your status".
     */
    ladder?: Array<{ tier: string; label: string; color: string; takes: string; perk: string | null }>;
  };
  /**
   * What "book my usual" would book - the service and provider from this
   * client's last booking. Null when there is no prior booking, the shop has
   * no public page, or its bookings live in another system.
   */
  usual: {
    serviceId: string;
    staffId: string;
    serviceName: string;
    staffName: string;
    /** Server-built: the native booking page with the pick already made. */
    url: string;
  } | null;
  consent: {
    state: "opted_in" | "needs_consent" | "opted_out";
    hasPhone: boolean;
  };
  /** Their own switch for the shop's marketing email. Optional: an older API sends none. */
  emailMarketing?: {
    state: "opted_in" | "needs_consent" | "opted_out";
    hasEmail: boolean;
  };
  punches: {
    balance: number;
    nextTarget: { name: string; punchCost: number; remaining: number } | null;
  };
  rewards: {
    id: string;
    name: string;
    description: string | null;
    emoji: string | null;
    punchCost: number;
    ready: boolean;
    remaining: number;
  }[];
  // One entry per punch card the client can see (default card first; custom
  // cards when public/granted/holding history). More than one entry switches
  // the page to the stacked multi-card layout. Optional so a web deploy ahead
  // of the API keeps rendering the classic single-card page.
  cards?: {
    id: string | null; // null = the default card
    name: string;
    emoji: string | null;
    accentColor: string | null;
    exclusive: boolean;
    balance: number;
    nextTarget: { name: string; punchCost: number; remaining: number } | null;
    rewards: {
      id: string;
      name: string;
      description: string | null;
      emoji: string | null;
      punchCost: number;
      ready: boolean;
      remaining: number;
    }[];
  }[];
  promotions: {
    id: string;
    kind: "PERCENT_OFF" | "AMOUNT_OFF" | "FREE_ADDON" | "EXTRA_PUNCHES";
    title: string;
    description: string | null;
    code: string | null;
    percentOff: number | null;
    amountOff: number | null;
    extraPunches: number | null;
    endsAt: string | null;
  }[];
  /**
   * The customer's next appointment - from ChairBack (with a manage link) or
   * synced from Acuity (without). Optional so a web deploy ahead of the API
   * simply renders no card.
   */
  nextVisit?: {
    startsAt: string;
    serviceName: string | null;
    staffName: string | null;
    manageToken: string | null;
    timezone: string;
    address: string | null;
    mapsUrl: string | null;
    party?: {
      manageToken: string;
      members: { firstName: string; serviceName: string | null; startsAt: string }[];
    } | null;
  } | null;
  rebook: {
    state: "booked" | "counting" | "overdue" | "none";
    deadline: string | null;
    windowDays: number;
    upcomingAt: string | null;
  };
  // `card` = which punch card the activity landed on (null = default card).
  visits: { date: string; service: string | null; punches: number | null; card?: string | null }[];
  redemptions: { date: string; reward: string | null; punches: number; card?: string | null }[];
}

// Short 10s cache: the token IS the identity (no cookie), so it's a valid cache
// key. The main win is deduping the metadata + render calls to this endpoint
// into one; the tiny window also speeds rapid re-opens. Kept short because the
// punch balance changes when the client earns/redeems — 10s stale at most, and
// they'd reload after a counter visit anyway.
const REWARDS_REVALIDATE_S = 10;

async function getData(magicToken: string): Promise<RewardsData | null> {
  const res = await apiPublicGet<RewardsData>(
    `/api/rewards/${magicToken}`,
    REWARDS_REVALIDATE_S,
  );
  return res.ok ? res.data : null;
}

export async function generateMetadata({
  params,
}: {
  params: { magicToken: string };
}): Promise<Metadata> {
  const data = await getData(params.magicToken);
  if (!data) return { title: APP_NAME };
  // 🔴 Checked here too, before the title (which carries the punch count) is
  // written: under the route's loading.tsx the page body streams after a 200,
  // so only a redirect from metadata is a real one. See ../page.tsx.
  await keepTokenPageOnDomain(data.shop.pageSlug, `/r/${params.magicToken}/rewards`);
  const title = `${data.shop.name} Rewards`;
  const ready = data.rewards.filter((r) => r.ready).length;
  const description = ready > 0
    ? `${ready} reward${ready === 1 ? "" : "s"} ready to claim at ${data.shop.name}.`
    : data.punches.nextTarget
      ? `${data.punches.nextTarget.remaining} punches to your ${data.punches.nextTarget.name}.`
      : `${data.punches.balance} punches at ${data.shop.name}.`;
  return {
    title,
    description,
    openGraph: { title, description, type: "website" },
    twitter: { card: "summary", title, description },
    // Per-shop installable PWA: the manifest is generated per magicToken so the
    // home-screen app is branded for THIS shop (name + theme color).
    manifest: `/r/${params.magicToken}/manifest.webmanifest`,
    // This page is a sub-view of the shop's page now, not the landing surface,
    // so it shouldn't be what a search engine or link preview surfaces on its
    // own - and the URL carries a client's identity token besides.
    robots: { index: false, follow: false },
    // iOS ignores parts of the manifest, so set the Apple bits explicitly: a
    // capable web app, the shop name as the title, and a PNG touch icon (iOS
    // ignores SVG apple icons).
    appleWebApp: {
      capable: true,
      title: data.shop.name,
      statusBarStyle: "default",
    },
    icons: { apple: [{ url: "/apple-touch-icon-180.png", sizes: "180x180" }] },
  };
}

export default async function RewardsPage({
  params,
}: {
  params: { magicToken: string };
}) {
  const data = await getData(params.magicToken);
  if (!data) notFound();
  // On a shop's own domain only that shop's card shows here; any other goes
  // to the same page on getchairback.com (lib/customDomainVisit.ts).
  await keepTokenPageOnDomain(data.shop.pageSlug, `/r/${params.magicToken}/rewards`);
  // VAPID public key (safe to expose - it's a PUBLIC key) threaded to the client
  // so the push opt-in can subscribe. Absent => the push UI stays hidden and
  // everything falls back to SMS.
  const vapidPublicKey = process.env.PUSH_VAPID_PUBLIC_KEY ?? null;
  // 🔴 The App Store listing comes from CONFIG, not an env var. This used to
  // read process.env.APP_STORE_URL and treat "unset" as "the app isn't live
  // yet" - the variable was never added to Vercel, so this banner never
  // rendered ONCE in production while the listing had been live for weeks.
  // The id is stable and already in config; it cannot fail closed there.
  // playStore stays null until an Android build exists (see GetTheApp).
  const appStoreUrl = MOBILE_APP.appStoreUrl;
  const playStoreUrl = null;
  return (
    <RewardsClient
      data={data}
      magicToken={params.magicToken}
      vapidPublicKey={vapidPublicKey}
      appStoreUrl={appStoreUrl}
      playStoreUrl={playStoreUrl}
      // With a public page, this renders as its rewards sub-view: back link in
      // the header, no booking CTA (the shop page owns Book). A shop with no
      // page leaves this null and the page keeps standalone behavior.
      shopHref={data.shop.pageSlug ? `/r/${params.magicToken}` : null}
      // The demo tour ends here. Signed out = a visitor from the landing page,
      // whose last button goes to sign-up; a signed-in owner goes back home.
      tourProspect={params.magicToken === DEMO.MAGIC_TOKEN && !cookies().has(SESSION_COOKIE_NAME)}
    />
  );
}
