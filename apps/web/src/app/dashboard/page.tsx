import { redirect } from "next/navigation";
import { API_BASE, apiGet } from "@/lib/api";
import { shareLinks } from "@chairback/config/bookingLinks";
import { getMe } from "@/lib/me";
import { homeWithoutShop } from "@/lib/partnerHome";
import { StatCards, type Stats } from "./_components/StatCards";
import { HomeQrCard } from "./_components/HomeQrCard";
import { TrendsChart, type TrendPoint } from "./_components/TrendsChart";
import { RevenueTrends } from "./_components/RevenueTrends";
import { featureLocks, getBillingSummary } from "@/lib/billing";
import { SweepControl } from "./_components/SweepControl";
import { WinbackPreview } from "./_components/WinbackPreview";
import { AtRiskTable, type AtRiskRow } from "./_components/AtRiskTable";
import { ActivityFeed, type ActivityItem } from "./_components/ActivityFeed";
import { TodayAgenda, type TodayRow } from "./_components/TodayAgenda";
import { Leaderboard, type Leader } from "./_components/Leaderboard";
import { BusinessTypeCard } from "./_components/BusinessTypeCard";
import { SettingsCard, type ShopSettings } from "./_components/SettingsCard";
import { ClientDemoCard } from "./_components/ClientDemoCard";
import { TourReplayButton } from "./_components/TourReplayButton";
import { SyncHealthBanner } from "./_components/SyncHealthBanner";
import { HiddenPageBanner } from "./_components/HiddenPageBanner";
import { StudentBanner } from "./_components/StudentBanner";
import { SetupChecklist } from "./_components/SetupChecklist";
import { HoursMissingNotice } from "./_components/HoursMissingNotice";
import { getOnboardingState } from "@/app/onboarding/state";
import { setupComplete } from "@chairback/config/onboarding";
import { ConsentSetup } from "./_components/ConsentSetup";
import { TodayHeader } from "./_components/TodayHeader";
import { ReferralCard } from "./_components/ReferralCard";
import { BarberHome, type BarberHomeData } from "./_components/BarberHome";
import { getOwnDayAction } from "./_components/barberCalendarActions";
import { DemoTour } from "@/components/tour/DemoTour";

interface ShopMe extends ShopSettings {
  connected: boolean;
  /** URL handle for the public booking page; null until one is picked. */
  slug: string | null;
  /** The page's Live switch. Off also stops online booking. Optional = older API. */
  publicPageEnabled?: boolean;
  /** "enrolled" = a student business: free, page locked hidden. Optional = older API. */
  studentStatus?: string | null;
  bookingMode?: string;
  /** The shop's own domain while it works (verified, page on). Optional = older API. */
  shareDomain?: string | null;
  shareSubdomain?: string | null;
}

/** Counters behind the home-screen referral row (full list lives on its page). */
interface ReferralSummary {
  earnedMonths: number;
  pendingCount: number;
  rewardDays: number;
}

interface SyncStatus {
  connected: boolean;
  liveSyncHealthy: boolean;
  needsRepair: boolean;
  /** Connected, but Acuity refuses the sign-in. */
  needsReconnect?: boolean;
  clientCount: number;
  clientsNeedingConsent: number;
}

export default async function DashboardPage({
  searchParams,
}: {
  searchParams?: { tour?: string };
}) {
  // An employee gets a different page entirely, resolved BEFORE the manager
  // batch below so their session never even REQUESTS shop-wide stats, revenue
  // or the client book. Those calls would 403 anyway; not firing them is the
  // honest version - the barber dashboard is its own surface, not the owner's
  // with pieces missing. getMe() is memoized, so this costs no extra round trip
  // for owners.
  const who = await getMe();
  if (who.status === 401) redirect("/login");
  if (who.data?.shopRole === "BARBER") {
    // Generous UTC window; the API narrows to the shop's own calendar day.
    const from = new Date(Date.now() - 36 * 60 * 60 * 1000).toISOString();
    const to = new Date(Date.now() + 36 * 60 * 60 * 1000).toISOString();
    // Their calendar loads beside the home payload. It is allowed to fail on
    // its own: the home screen then shows the plain list of today.
    const [home, ownDay] = await Promise.all([
      apiGet<BarberHomeData>(
        `/api/barber/home?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
      ),
      getOwnDayAction(),
    ]);
    if (!home.ok || !home.data) throw new Error("Failed to load your day");
    return (
      <BarberHome
        data={home.data}
        barberName={who.data.name}
        avatarUrl={who.data.avatarUrl}
        day={ownDay.ok ? (ownDay.data ?? null) : null}
      />
    );
  }

  // Fetch the shop AND the dashboard widgets in one parallel batch instead of
  // gating the whole page on a serial /api/shops/me round-trip first. shops/me
  // doesn't feed the other calls, so there's no dependency to wait on — the old
  // serial hop just added ~1 API round trip to every dashboard open. The
  // redirect/error checks below still run on shopRes before anything renders;
  // on the rare 401/404 the extra widget calls simply also 401 and are dropped.
  // "Today" has to be the SHOP's day, but its timezone only arrives with the
  // agenda response — so ask for a generous UTC window around now (any shop tz
  // is within ±14h of UTC) and narrow to the shop-local day below. One request,
  // no serial hop just to learn the zone.
  const agendaFrom = new Date(Date.now() - 36 * 60 * 60 * 1000).toISOString();
  const agendaTo = new Date(Date.now() + 36 * 60 * 60 * 1000).toISOString();
  // Absolute origin for links a barber SHARES (their booking page) or that get
  // texted to clients — those can't be relative.
  const appBase = process.env.APP_BASE_URL ?? "";

  const [
    shopRes,
    stats,
    atRisk,
    activity,
    leaderboard,
    trends,
    sync,
    agenda,
    referrals,
    team,
  ] = await Promise.all([
    apiGet<ShopMe>("/api/shops/me"),
    apiGet<Stats>("/api/dashboard/stats"),
    apiGet<{ clients: AtRiskRow[] }>("/api/dashboard/at-risk"),
    apiGet<{ items: ActivityItem[] }>("/api/dashboard/activity"),
    apiGet<{ leaders: Leader[] }>("/api/dashboard/leaderboard"),
    apiGet<{ series: TrendPoint[] }>("/api/dashboard/trends"),
    apiGet<SyncStatus>("/api/acuity/oauth/status"),
    apiGet<{ agenda: TodayRow[]; timezone: string }>(
      `/api/booking/agenda?from=${encodeURIComponent(agendaFrom)}&to=${encodeURIComponent(agendaTo)}`,
    ),
    // Joins the existing parallel batch, so it costs no extra round trip in
    // wall-clock terms. This endpoint also MINTS the shop's referral code on
    // first read - idempotent, and a code every shop can share is the point.
    apiGet<ReferralSummary>("/api/dashboard/referrals"),
    // Who works here, so Today can say who each booking is with once a shop
    // has more than one person. A failed read just means no names.
    apiGet<{ staff: { id: string; name: string; active: boolean }[] }>("/api/booking/staff"),
  ]);
  // Premium lock flags for SweepControl / WinbackPreview. Memoized: shares the
  // layout's /api/billing round-trip for this render (see lib/billing.ts).
  const locks = featureLocks(await getBillingSummary());
  // Still setting up (the owner only): the setup checklist is the one thing on
  // this page asking for attention. Memoized: shares the layout's read.
  const setup = who.data?.shopRole === "OWNER" ? await getOnboardingState() : null;
  const settingUp = Boolean(setup && !setupComplete(setup.facts));

  if (shopRes.status === 401) redirect("/login");
  if (shopRes.status === 404) redirect(await homeWithoutShop());
  // A transient API failure (5xx) must NOT bounce an authenticated barber to
  // the login page - let error.tsx render its "Try again" instead.
  if (!shopRes.ok || !shopRes.data) throw new Error("Failed to load your shop");
  const shop = shopRes.data;

  // Narrow the ±36h agenda window to the shop's OWN calendar day. Comparing
  // en-CA ("YYYY-MM-DD") renderings in the shop tz keeps this off the server's
  // local zone, which would otherwise roll the day over at the wrong midnight.
  const agendaTz = agenda.data?.timezone ?? "UTC";
  const shopDayKey = (iso: string) =>
    new Intl.DateTimeFormat("en-CA", {
      timeZone: agendaTz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(iso));
  const todayKey = shopDayKey(new Date().toISOString());
  const todayRows = ((agenda.data?.agenda ?? []) as TodayRow[])
    .filter((r: TodayRow) => shopDayKey(r.start) === todayKey)
    .sort((a: TodayRow, b: TodayRow) => a.start.localeCompare(b.start));

  // The dashboard tour is OFFERED, never started by itself (Eric, 2026-10-16:
  // a first visit with no interruptions). Setup's last screen and the
  // Assistant offer "Take a 1-minute tour" (?tour=1 bootstraps the DemoTour
  // overlay below); finishing setup stamps welcome-seen.

  return (
    <main className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-5 sm:py-8">
      {/* Barber-side guided tour (prospects via /demo/dashboard; barbers can
          replay it). data-tour anchors: keep in sync with
          packages/config/src/demoTour.ts (DASHBOARD_TOUR_STEPS). */}
      <DemoTour tour="dashboard" route="overview" />

      {/* The day first (Studio redesign): the date, then sharing the link and
          booking someone in. Everything below Today is reference material -
          see the layout note at the bottom of this file. */}
      <TodayHeader
        dateLabel={new Intl.DateTimeFormat("en-US", {
          timeZone: agendaTz,
          weekday: "long",
          month: "long",
          day: "numeric",
        }).format(new Date())}
        // The shop's own domain when it has a working one, else getchairback.com.
        bookUrl={shareLinks(shop, appBase).book}
        shopName={shop.name}
      />

      {/* Only a real `false`: an older API that sends nothing is no warning. */}
      {/* A student business cannot turn its page on, so it gets the reason
          instead of a button the API would refuse. */}
      {shop.studentStatus === "enrolled" ? (
        <StudentBanner />
      ) : (
        shop.slug &&
        shop.publicPageEnabled === false && <HiddenPageBanner booksHere={shop.bookingMode === "native"} />
      )}

      <SyncHealthBanner
        needsRepair={Boolean(sync.data?.needsRepair)}
        needsReconnect={Boolean(sync.data?.needsReconnect)}
        reconnectHref={`${API_BASE}/api/acuity/oauth/start`}
      />

      {/* The one setup checklist (config/onboarding.ts), until clients can
          book. It replaced Getting Started, whose "connected" meant Acuity
          only and which never mentioned chairs, services or hours. */}
      {settingUp && setup && <SetupChecklist state={setup} />}
      {/* Open for bookings, with someone still missing hours (a person who just
          accepted an invitation, most often): named here, never a reason to
          take the dashboard over again. Booking on ChairBack only - a shop that
          books elsewhere keeps no hours here to be missing. */}
      {!settingUp && setup && setup.facts.bookingMode === "native" && (
        <HoursMissingNotice names={setup.staff.filter((s) => !s.hasHours).map((s) => s.name)} />
      )}

      <ConsentSetup needConsentCount={sync.data?.clientsNeedingConsent ?? 0} />

      {/* Today's book, first thing on the page: opening the app should answer
          "who's coming in today?" before any of the analytics below. Rendered
          whenever the agenda call succeeded (an empty day says so itself). */}
      {agenda.ok && (
        <TodayAgenda rows={todayRows} timezone={agendaTz} staff={team.data?.staff ?? []} />
      )}

      {/* "How do I book you?" gets asked at the chair, so the answer belongs on
          the page the barber already has open - not three taps into Booking →
          Settings. Same card that tab renders; needs a slug to point at. */}
      {shop.slug && (
        // `id` is the registry's deep link (FEATURE_INDEX "qr-code").
        <div id="qr">
          <HomeQrCard
            bookUrl={shareLinks(shop, appBase).book ?? `${appBase}/book/${shop.slug}`}
            shopName={shop.name}
          />
        </div>
      )}

      {stats.data && (
        <div data-tour="stats">
          <StatCards stats={stats.data} />
        </div>
      )}

      {/* Sits after today's numbers and before the reference sections: a growth
          nudge belongs after the work, not competing with the primary CTA.
          Dropped entirely if the call failed - a missing referral row is
          invisible, while a broken one on the home screen is not. */}
      {/* Held back while setting up: a shop that can't take a booking yet is
          not the moment to ask it to refer another. */}
      {referrals.data && !settingUp && (
        <ReferralCard
          earnedMonths={referrals.data.earnedMonths}
          pendingCount={referrals.data.pendingCount}
          rewardDays={referrals.data.rewardDays}
        />
      )}

      {/* These two carry demo-tour anchors ("at-risk", "activity"), so they stay
          expanded — the spotlight can't anchor to an element inside a closed
          <details>. They're also the two a barber actually reads daily. */}
      {/* min-w-0 on BOTH cells is load-bearing, not tidying. A grid item
          defaults to min-width:auto, so it refuses to shrink below its
          content's intrinsic width - the at-risk table's widest client row
          held this column at ~473px against a 390px iPhone, pushing the whole
          page off the right edge. iOS cannot shrink-to-fit that, so it read as
          "the app is zoomed in". With min-w-0 the cell is allowed to shrink and
          the long names ellipsize, which is what the table always intended.
          Desktop is unaffected (measured identical at 1430px). */}
      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <div data-tour="at-risk" className="min-w-0">
          <AtRiskTable
            rows={atRisk.data?.clients ?? []}
            appBaseUrl={appBase}
          />
        </div>
        <div data-tour="activity" className="min-w-0">
          <ActivityFeed
            items={activity.data?.items ?? []}
            seeAllHref="/dashboard/activity"
          />
        </div>
      </div>

      {/* Everything past here is reference, not daily use. It used to sit open
          in one long stack — thirteen cards deep, with no hierarchy telling a
          barber which mattered. Collapsed by default it's all still one tap
          away, and the top of the page can be about today. */}
      <Section title="Revenue & trends" hint="How the money is moving">
        {trends.data && <RevenueTrends series={trends.data.series} />}
        {trends.data && <TrendsChart series={trends.data.series} />}
        {/* The money summary on the home page carries the same one-line
            caveat as Insights (Terms §15 "Figures are estimates"). */}
        {trends.data && (
          <p className="text-[11px] leading-snug text-muted" data-testid="home-estimates">
            Estimates from your ChairBack bookings and synced calendars, not exact, and not tax or
            financial advice.
          </p>
        )}
      </Section>

      <Section title="Win back clients" hint="Reach the people who've gone quiet">
        <SweepControl
          atRiskCount={atRisk.data?.clients?.length ?? 0}
          premiumLocked={locks.premium}
        />
        <WinbackPreview premiumLocked={locks.premium} />
      </Section>

      <Section title="Shop settings" hint="Texting, rewards, and the client demo">
        {shop.rewardsEnabled && (
          <Leaderboard
            leaders={leaderboard.data?.leaders ?? []}
            seeAllHref="/dashboard/leaderboard"
          />
        )}
        <ClientDemoCard />
        {/* Above SettingsCard on purpose: for a shop that has never been asked,
            this IS the question, and burying it under the settings form is how
            it stays unanswered forever. */}
        <BusinessTypeCard
          current={who.data?.businessType?.id ?? shop.industry}
          selected={who.data?.businessType?.selected ?? true}
          canEdit={who.data?.shopRole !== "BARBER"}
        />
        <SettingsCard settings={shop} />
        <div>
          <TourReplayButton />
        </div>
      </Section>
    </main>
  );
}

/**
 * A collapsed group of cards. Native <details> on purpose: it works without
 * JavaScript, ships no client bundle from a server component, and gets
 * keyboard and screen-reader behavior from the platform rather than from ARIA
 * we'd have to maintain.
 *
 * Never wrap a `data-tour` anchor in one — a closed <details> hides its
 * content, and the tour spotlight has nothing to measure.
 */
function Section({
  title,
  hint,
  children,
}: {
  title: string;
  hint: string;
  children: React.ReactNode;
}) {
  return (
    <details className="glass group mt-4 rounded-3xl px-4 py-3 sm:px-5">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 py-1">
        <span>
          <span className="font-display text-base tracking-tight">{title}</span>
          <span className="mt-0.5 block text-xs text-muted">{hint}</span>
        </span>
        <span
          aria-hidden
          className="shrink-0 text-muted transition-transform duration-150 ease-out group-open:rotate-180"
        >
          <svg
            className="h-4 w-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="m6 9 6 6 6-6" />
          </svg>
        </span>
      </summary>
      <div className="mt-4 flex flex-col gap-6 pb-2">{children}</div>
    </details>
  );
}
