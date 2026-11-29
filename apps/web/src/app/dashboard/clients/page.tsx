import Link from "next/link";
import { redirect } from "next/navigation";
import { apiGet } from "@/lib/api";
import { DemoTour } from "@/components/tour/DemoTour";
import { ClientsControls, type ServiceFilterOption } from "./ClientsControls";
import { ClientsList, type ClientRow } from "./ClientsList";
import { SavedByCard, type SavedByPerson } from "./SavedByCard";
import { JoinRequestsCard, type JoinRequest } from "./JoinRequestsCard";

interface ClientsResponse {
  clients: ClientRow[];
  total: number;
  page: number;
  pageCount: number;
}

export default async function ClientsPage({
  searchParams,
}: {
  searchParams: {
    q?: string;
    sort?: string;
    filter?: string;
    tier?: string;
    /** Booked a service: a group, a menu item or an old system's name. */
    service?: string;
    /** That service's window in days ("30" | "90" | "365"), or "any". */
    within?: string;
    page?: string;
    /** A promo's "Email or notify" link from before the composer moved. */
    promo?: string;
    tiers?: string;
  };
}) {
  // The composer has its own page now. A link saved or left open from before
  // still lands on the message it was written for.
  if (searchParams.promo) {
    const to = new URLSearchParams({ promo: searchParams.promo });
    if (searchParams.tiers) to.set("tiers", searchParams.tiers);
    redirect(`/dashboard/clients/messages?${to.toString()}`);
  }
  const qs = new URLSearchParams();
  for (const k of ["q", "sort", "filter", "tier", "service", "within", "page"] as const) {
    if (searchParams[k]) qs.set(k, searchParams[k]!);
  }
  const [res, dupes, savedBy, serviceOptions] = await Promise.all([
    apiGet<ClientsResponse>(`/api/dashboard/clients?${qs.toString()}`),
    apiGet<{ total: number }>("/api/dashboard/clients/duplicates"),
    apiGet<{ total: number; people: SavedByPerson[]; requests?: JoinRequest[] }>("/api/dashboard/saved-by"),
    // The "Booked a service" list. A failed read hides the filter; the list
    // itself never depends on it.
    apiGet<{ options: ServiceFilterOption[] }>("/api/dashboard/clients/service-options"),
  ]);
  const data = res.data;
  const duplicateGroups = dupes.data?.total ?? 0;
  const clients = data?.clients ?? [];
  const page = data?.page ?? 1;
  const pageCount = data?.pageCount ?? 1;

  function pageUrl(p: number) {
    const next = new URLSearchParams(qs.toString());
    next.set("page", String(p));
    return `/dashboard/clients?${next.toString()}`;
  }

  const total = data?.total ?? 0;
  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-8 sm:px-5">
      {/* No "← Dashboard": the tab bar and sidebar are always there. */}
      <header className="mb-4">
        <div className="flex items-center justify-between gap-3">
          <h1 className="min-w-0 font-display text-3xl tracking-tight">Clients</h1>
          {/* 🔴 AT THE TOP, NOT UNDER THE LIST. Messaging used to be a card
              below every client, so a shop with two thousand of them had to
              scroll the whole book to reach it. */}
          <Link
            href="/dashboard/clients/messages"
            data-testid="message-clients"
            className="flex min-h-[44px] shrink-0 items-center gap-2 rounded-full bg-primary px-4 text-sm font-semibold text-on-primary transition-opacity duration-150 ease-out hover:opacity-90"
          >
            <svg
              aria-hidden
              viewBox="0 0 24 24"
              className="h-4 w-4"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
            </svg>
            Message
          </Link>
        </div>
        <div className="flex flex-wrap items-center gap-x-3">
          <p className="text-sm text-muted tabular-nums">
            {total === 1 ? "1 client" : `${total.toLocaleString("en-US")} clients`}
          </p>
          {duplicateGroups > 0 && (
            <Link
              href="/dashboard/clients/duplicates"
              className="flex min-h-[44px] items-center text-sm font-medium text-gold underline-offset-4 transition-colors duration-150 ease-out hover:underline"
            >
              {duplicateGroups === 1 ? "1 possible duplicate" : `${duplicateGroups} possible duplicates`}
            </Link>
          )}
        </div>
      </header>

      {/* Barber-side guided tour. data-tour: keep in sync with
          packages/config/src/demoTour.ts */}
      <DemoTour tour="dashboard" route="clients" />
      {/* People asking to join from the app (a shop that approves new clients
          first). Above everything else here: someone is waiting on an answer. */}
      {savedBy.data?.requests && savedBy.data.requests.length > 0 && (
        <div className="mb-5">
          <JoinRequestsCard requests={savedBy.data.requests} />
        </div>
      )}
      <ClientsControls serviceOptions={serviceOptions.data?.options ?? null} />

      {/* Keyed by the query so selection state resets when the visible rows
          change - otherwise bulk actions could hit clients from a previous page. */}
      <div data-tour="client-book">
        <ClientsList
          key={qs.toString() || "all"}
          clients={clients}
          filtered={Boolean(
            searchParams.q ||
              (searchParams.filter && searchParams.filter !== "all") ||
              searchParams.tier ||
              searchParams.service,
          )}
        />
      </div>

      {pageCount > 1 && (
        <div className="mt-4 flex items-center justify-center gap-3">
          {page > 1 ? (
            <Link
              href={pageUrl(page - 1)}
              className="flex min-h-[44px] items-center rounded-lg border border-subtle px-4 text-sm text-offwhite transition-colors duration-150 ease-out hover:bg-charcoal-700"
            >
              ← Prev
            </Link>
          ) : (
            <span className="flex min-h-[44px] items-center rounded-lg border border-subtle px-4 text-sm text-muted/40">
              ← Prev
            </span>
          )}
          <span className="text-xs text-muted">
            Page {page} of {pageCount}
          </span>
          {page < pageCount ? (
            <Link
              href={pageUrl(page + 1)}
              className="flex min-h-[44px] items-center rounded-lg border border-subtle px-4 text-sm text-offwhite transition-colors duration-150 ease-out hover:bg-charcoal-700"
            >
              Next →
            </Link>
          ) : (
            <span className="flex min-h-[44px] items-center rounded-lg border border-subtle px-4 text-sm text-muted/40">
              Next →
            </span>
          )}
        </div>
      )}

      <div className="mt-8">
        {/* People who added the shop in their app. Nothing renders until someone
            has, or if this read fails - it is a nice-to-know, never a reason the
            client list can't load. */}
        {savedBy.data && savedBy.data.total > 0 && (
          <div className="mb-5">
            <SavedByCard total={savedBy.data.total} people={savedBy.data.people} />
          </div>
        )}
        <nav aria-label="Your client list" className="flex flex-wrap gap-x-2 gap-y-1">
          <a
            href="/dashboard/export/clients"
            className="flex min-h-[44px] items-center px-2 text-sm text-muted underline-offset-4 transition-colors duration-150 ease-out hover:text-offwhite hover:underline"
          >
            Export CSV
          </a>
          <Link
            href="/dashboard/clients/switch"
            className="flex min-h-[44px] items-center px-2 text-sm text-muted underline-offset-4 transition-colors duration-150 ease-out hover:text-offwhite hover:underline"
          >
            Switching from Booksy or TheCut?
          </Link>
        </nav>
      </div>
    </main>
  );
}
