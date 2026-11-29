import Link from "next/link";
import { apiGet } from "@/lib/api";
import { getMe } from "@/lib/me";
import { BroadcastCard, type BroadcastDraft } from "../BroadcastCard";
import type { Promo } from "../../promotions/page";
import { draftTiersFromParam, promoBroadcastDraft } from "../../promotions/promoDraft";

/**
 * MESSAGE YOUR CLIENTS, on a page of its own.
 *
 * It used to be a card under the client list. A shop with two thousand clients
 * had to scroll the whole list to reach it, and reported it as hard to find.
 * It is one tap from the top of Clients now (and from More, and from search).
 */
export default async function MessagesPage({
  searchParams,
}: {
  searchParams: {
    /** "Email or notify" on a promo: which promo to write out, aimed at which tiers. */
    promo?: string;
    tiers?: string;
  };
}) {
  // Memoized per render - the layout already fetched it.
  const me = await getMe();
  // Written from the shop's own promo, looked up here rather than carried in
  // the link, so the words in the box are always ones the barber wrote.
  let draft: BroadcastDraft | null = null;
  if (searchParams.promo) {
    const promos = await apiGet<{ promotions: Promo[] }>("/api/promos");
    const promo = promos.data?.promotions.find((p) => p.id === searchParams.promo);
    if (promo) draft = { ...promoBroadcastDraft(promo), tiers: draftTiersFromParam(searchParams.tiers) };
  }

  return (
    <main className="mx-auto w-full max-w-2xl px-4 py-6 sm:px-5 sm:py-8">
      <Link
        href="/dashboard/clients"
        className="mb-2 flex min-h-[44px] w-fit items-center text-sm text-muted underline-offset-4 transition-colors duration-150 ease-out hover:text-offwhite hover:underline"
      >
        ← Clients
      </Link>
      {/* One message to the whole book, or one group. Unknown rewards state
          reads as ON, like the nav: the API refuses a tier audience for a
          rewards-off shop regardless. */}
      <BroadcastCard
        key={searchParams.promo ?? "blank"}
        rewardsEnabled={me.data?.rewardsEnabled ?? true}
        draft={draft}
      />
    </main>
  );
}
