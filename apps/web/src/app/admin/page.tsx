import { redirect } from "next/navigation";
import Link from "next/link";
import { APP_NAME } from "@chairback/config/constants";
import { apiGet } from "@/lib/api";
import { Card } from "@/components/ui/Card";
import { LocalDate } from "@/components/ui/LocalDate";
import { CompToggle } from "./CompToggle";
import { SchoolToggle } from "./SchoolToggle";
import { GiveTrialButton } from "./GiveTrialButton";
import { PAID_PLAN_KEYS, canGiveTrial, planLabel, planName } from "./planLabel";
import { AnalyticsSection, type Analytics } from "./Analytics";
import { PreflightSection, type Preflight } from "./Preflight";
import { TextingSwitch, type TextingState } from "./TextingSwitch";
import { NoticesSection, type AdminNotice } from "./NoticesSection";
import {
  AffiliatesSection,
  type AdminAccount,
  type AdminApplication,
  type AdminCredit,
  type AdminFlags,
  type AdminLiability,
  type AdminReward,
} from "./AffiliatesSection";
import { PartnersSection, type AdminPartners } from "./PartnersSection";
import { AwardsSection, type AdminAwards } from "./AwardsSection";
import { SignupSourcesSection, type SignupSources } from "./SignupSourcesSection";
import { AdminTwoStepGate } from "./AdminTwoStepGate";
import { AdminAuthenticatorCard } from "./AdminAuthenticatorCard";

export const metadata = { title: `${APP_NAME} Admin` };

interface Metrics {
  billingEnabled: boolean;
  priceMonthlyUsd: number;
  totalShops: number;
  newThisWeek: number;
  paying: number;
  /** Paying shops per Shop.plan key; adds up to `paying`. */
  payingByPlan?: Record<string, number>;
  trialing: number;
  comped: number;
  mrrEstimate: number;
  totalClients: number;
  totalVisits: number;
}

interface AdminShop {
  id: string;
  name: string;
  slug: string | null;
  industry: string;
  ownerEmail: string;
  ownerName: string;
  plan: string;
  subscriptionStatus: string;
  compAccess: boolean;
  /** Can mark members of its team as student businesses. Optional = older API. */
  schoolPartner?: boolean;
  /** "enrolled" | "licensed" when a school made this a student business. */
  studentStatus?: string | null;
  subscribed: boolean;
  hasAccess: boolean;
  trialEndsAt: string | null;
  clientCount: number;
  visitCount: number;
  createdAt: string;
}

/**
 * Operator portal. Server-gated: the API 404s for non-admins, so a non-admin
 * (or logged-out) request can't read metrics and gets bounced to /dashboard.
 * This page never trusts a client flag - the API session check is the gate.
 */
export default async function AdminPage() {
  // The second step first (apps/api routes/adminPortal.stepUp.ts): until this
  // session has passed, every read below would be refused, so ask for the
  // code instead of loading a page of failures. Non-admins get 404 here too.
  const twoStep = await apiGet<{
    required: boolean;
    passedUntil: string | null;
    totpEnabled: boolean;
    emailAvailable: boolean;
    email: string | null;
  }>("/api/admin-portal/step-up/status");
  if (twoStep.status === 404 || twoStep.status === 401) redirect("/dashboard");
  if (twoStep.ok && twoStep.data?.required && !twoStep.data.passedUntil) {
    return (
      <AdminTwoStepGate
        totpEnabled={twoStep.data.totpEnabled}
        emailAvailable={twoStep.data.emailAvailable}
        email={twoStep.data.email}
      />
    );
  }

  const [metricsRes, shopsRes, analyticsRes, preflightRes, textingRes, noticesRes, affApps, affAccounts, affRewards, affLiability, affFlags, affCredits, partnersRes, awardsRes, sourcesRes] =
    await Promise.all([
      apiGet<Metrics>("/api/admin-portal/metrics"),
      apiGet<{ shops: AdminShop[] }>("/api/admin-portal/shops"),
      apiGet<Analytics>("/api/admin-portal/analytics?days=30"),
      apiGet<Preflight>("/api/admin-portal/preflight"),
      apiGet<TextingState>("/api/admin-portal/switches/sms"),
      apiGet<{ notices: AdminNotice[] }>("/api/admin-portal/notices"),
      // The affiliate program answers 404 while its flag is off; the whole
      // section then stays out of the page rather than rendering empty.
      apiGet<{ applications: AdminApplication[] }>("/api/admin-portal/affiliate/applications?status=PENDING"),
      apiGet<{ accounts: AdminAccount[] }>("/api/admin-portal/affiliate/accounts"),
      apiGet<{ rewards: AdminReward[] }>("/api/admin-portal/affiliate/rewards?status=REVIEW_REQUIRED"),
      apiGet<AdminLiability>("/api/admin-portal/affiliate/liability"),
      apiGet<AdminFlags>("/api/admin-portal/affiliate/flags"),
      apiGet<{ credits: AdminCredit[] }>("/api/admin-portal/affiliate/credits"),
      apiGet<AdminPartners>("/api/admin-portal/partners"),
      apiGet<AdminAwards>("/api/admin-portal/awards"),
      apiGet<SignupSources>("/api/admin-portal/signup-sources"),
    ]);
  if (metricsRes.status === 404 || metricsRes.status === 401) redirect("/dashboard");
  const m = metricsRes.data;
  const shops = shopsRes.data?.shops ?? [];
  const analytics = analyticsRes.data;
  const preflight = preflightRes.data;
  const texting = textingRes.data;
  const affiliateProgramLive = affFlags.ok && Boolean(affFlags.data);

  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-20 px-4">
        <nav className="glass mx-auto mt-3 flex w-full max-w-6xl items-center justify-between gap-2 rounded-xl px-5 py-2.5">
          <span className="font-display text-sm tracking-tight">
            {APP_NAME} <span className="text-gold">Admin</span>
          </span>
          <Link
            href="/dashboard"
            className="rounded-md border border-subtle px-3.5 py-1.5 text-xs text-muted transition-colors duration-150 ease-out hover:bg-charcoal-700 hover:text-offwhite"
          >
            Back to dashboard
          </Link>
        </nav>
      </header>

      <main className="mx-auto w-full max-w-6xl px-5 py-8">
        {twoStep.data?.required && <AdminAuthenticatorCard enabled={twoStep.data.totpEnabled} />}
        <h1 className="font-display text-2xl tracking-tight">Platform overview</h1>
        <p className="mb-6 mt-1 text-sm text-muted">
          {m?.billingEnabled
            ? "Live billing."
            : "Billing is off (everything free). Paying/MRR will populate once Stripe is configured."}
        </p>

        {m && (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <Stat label="Shops" value={m.totalShops} hint={`+${m.newThisWeek} this week`} />
            <Stat label="Paying" value={m.paying} accent />
            <Stat label="Trialing" value={m.trialing} />
            <Stat label="Comped" value={m.comped} />
            <Stat label="Est. MRR" value={`$${m.mrrEstimate}`} accent />
            <Stat label="Clients" value={m.totalClients} hint={`${m.totalVisits} visits`} />
          </div>
        )}

        {m?.payingByPlan && <PlanBreakdown byPlan={m.payingByPlan} />}

        {texting && <TextingSwitch initial={texting} />}

        {/* Shown even on a failed read (an API older than this page): posting
            is what matters during an outage, and the list is just history. */}
        <NoticesSection notices={noticesRes.data?.notices ?? []} />

        {preflight && <PreflightSection p={preflight} />}

        {analytics && <AnalyticsSection a={analytics} />}

        {sourcesRes.data && <SignupSourcesSection data={sourcesRes.data} />}

        {affiliateProgramLive && (
          <AffiliatesSection
            applications={affApps.data?.applications ?? []}
            accounts={affAccounts.data?.accounts ?? []}
            rewards={affRewards.data?.rewards ?? []}
            liability={affLiability.data ?? null}
            flags={affFlags.data ?? null}
            credits={affCredits.data?.credits ?? []}
          />
        )}

        {partnersRes.data && <PartnersSection data={partnersRes.data} />}

        {awardsRes.data && <AwardsSection data={awardsRes.data} />}

        <h2 className="mb-3 mt-10 font-display text-lg">All shops</h2>
        <Card className="overflow-hidden p-0">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[960px] text-sm">
              <thead>
                <tr className="border-b border-subtle text-left text-xs uppercase tracking-wide text-muted">
                  <th className="px-4 py-3 font-medium">Shop</th>
                  <th className="px-4 py-3 font-medium">Owner</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">Plan</th>
                  <th className="px-4 py-3 font-medium">Clients</th>
                  <th className="px-4 py-3 font-medium" title="Visits on record, all time - imported history included">
                    Visits
                  </th>
                  <th className="px-4 py-3 font-medium">Joined</th>
                  <th className="px-4 py-3 font-medium" title="Comped: full access without paying">Comped</th>
                  <th className="px-4 py-3 font-medium" title="School partner: can give its students free, private businesses">
                    School
                  </th>
                </tr>
              </thead>
              <tbody>
                {shops.map((s) => (
                  <tr key={s.id} className="border-b border-subtle last:border-0">
                    <td className="px-4 py-3">
                      <p className="font-medium text-offwhite">{s.name}</p>
                      <p className="text-xs capitalize text-muted">{s.industry}</p>
                    </td>
                    <td className="px-4 py-3">
                      <p className="text-offwhite">{s.ownerName}</p>
                      <p className="text-xs text-muted">{s.ownerEmail}</p>
                    </td>
                    <td className="px-4 py-3">
                      <StatusPill shop={s} />
                    </td>
                    <td className="px-4 py-3">
                      <PlanCell shop={s} />
                      {canGiveTrial(s, new Date()) && <GiveTrialButton shopId={s.id} shopName={s.name} />}
                    </td>
                    <td className="px-4 py-3 tabular-nums text-muted">{s.clientCount}</td>
                    <td className="px-4 py-3 tabular-nums text-muted">{s.visitCount}</td>
                    <td className="px-4 py-3 text-xs text-muted">
                      <LocalDate iso={s.createdAt} />
                    </td>
                    <td className="px-4 py-3">
                      <CompToggle shopId={s.id} initial={s.compAccess} shopName={s.name} />
                    </td>
                    <td className="px-4 py-3">
                      <SchoolToggle shopId={s.id} initial={s.schoolPartner === true} shopName={s.name} />
                    </td>
                  </tr>
                ))}
                {shops.length === 0 && (
                  <tr>
                    <td colSpan={9} className="px-4 py-8 text-center text-sm text-muted">
                      No shops yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </Card>
      </main>
    </div>
  );
}

function Stat({
  label,
  value,
  hint,
  accent,
}: {
  label: string;
  value: string | number;
  hint?: string;
  accent?: boolean;
}) {
  return (
    <Card className="p-4">
      <p className="text-xs uppercase tracking-wide text-muted">{label}</p>
      <p className={`mt-1 font-display text-2xl ${accent ? "text-gold" : "text-offwhite"}`}>
        {value}
      </p>
      {hint && <p className="mt-0.5 text-xs text-muted">{hint}</p>}
    </Card>
  );
}

function StatusPill({ shop }: { shop: AdminShop }) {
  const [text, cls] = shop.studentStatus === "enrolled"
    ? ["Student", "bg-gold/15 text-gold"]
    : shop.compAccess
    ? ["Comped", "bg-gold/15 text-gold"]
    : shop.subscribed
      ? shop.subscriptionStatus === "past_due"
        ? ["Past due", "bg-danger-soft/15 text-danger-soft"]
        : ["Paying", "bg-emerald-soft/15 text-emerald-soft"]
      : shop.hasAccess
        ? ["Trial", "bg-charcoal-700 text-offwhite"]
        : ["Locked", "bg-danger-soft/15 text-danger-soft"];
  return (
    <span className={`rounded-md px-2.5 py-1 text-xs font-medium ${cls}`}>{text}</span>
  );
}

function PlanCell({ shop }: { shop: AdminShop }) {
  const p = planLabel(shop);
  return (
    <>
      <p className={p.chosen ? "font-medium text-offwhite" : "text-muted"}>{p.name}</p>
      {(p.detail || p.endsAt) && (
        <p className="text-xs text-muted">
          {p.detail}
          {p.endsAt && (
            <>
              {" "}
              <LocalDate iso={p.endsAt} options={{ month: "short", day: "numeric" }} />
            </>
          )}
        </p>
      )}
    </>
  );
}

/** How the paying shops split across the plans they chose. */
function PlanBreakdown({ byPlan }: { byPlan: Record<string, number> }) {
  // Any key outside the paid list (an old or renamed plan) still shows, so
  // the row always adds up to the Paying card.
  const extra = Object.keys(byPlan).filter((k) => !(PAID_PLAN_KEYS as string[]).includes(k));
  const keys = [...PAID_PLAN_KEYS, ...extra];
  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-sm">
      <span className="text-xs uppercase tracking-wide text-muted">Paying by plan</span>
      {keys.map((k) => (
        <span key={k} className="text-muted">
          {planName(k)} <span className="font-medium text-offwhite">{byPlan[k] ?? 0}</span>
        </span>
      ))}
    </div>
  );
}
