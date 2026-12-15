import { apiEnv } from "@chairback/config";
import { shopSubdomainHost } from "@chairback/config/shopSubdomain";
import { Prisma, prisma } from "@chairback/db";
import { attachDomain, detachDomain, vercelDomainsConfigured } from "./vercelDomains.js";
import { ensureCustomDomainWallet } from "../billing/paymentMethodDomains.js";
import { logger } from "../logger.js";

/**
 * KEEPING EVERY SHOP'S SUBDOMAIN ATTACHED - the only writer of Shop.subdomainHost.
 *
 * A `<handle>.getchairback.com` name reaches the web app through the wildcard
 * DNS record, but Vercel serves (and issues the certificate for) only names
 * attached to the project. So each live shop's name is attached here, and the
 * column records which name IS attached - the dashboard hands a subdomain out
 * only while it equals the one the shop's current handle names.
 *
 * Idempotent and self-healing, run by the scheduler: a new shop, a rename, a
 * page switched on or off - each run moves every shop toward
 *     wanted = page on ? shopSubdomainHost(handle) : null
 * A failed attach leaves the column as it was and is retried next run.
 *
 * 🔴 DETACH BEFORE ATTACH. A handle one shop just gave up can be the one
 * another shop just took; the unique column lets only one row hold a host, so
 * every release happens before any claim in the same run.
 */

/** Shops per run: a Vercel call each, and the job runs every few minutes. */
export const SUBDOMAIN_BATCH = 25;

export interface SubdomainSyncResult {
  skipped?: "disabled" | "not_configured";
  detached: number;
  attached: number;
  failed: number;
}

export async function syncShopSubdomains(
  opts: { limit?: number; /** Only these shops (tests). */ shopIds?: string[] } = {},
): Promise<SubdomainSyncResult> {
  const limit = opts.limit ?? SUBDOMAIN_BATCH;
  const result: SubdomainSyncResult = { detached: 0, attached: 0, failed: 0 };
  if (!apiEnv().SHOP_SUBDOMAINS_ENABLED) return { ...result, skipped: "disabled" };
  if (!vercelDomainsConfigured()) return { ...result, skipped: "not_configured" };

  const shops = await prisma.shop.findMany({
    where: {
      OR: [{ publicPageEnabled: true, slug: { not: null } }, { subdomainHost: { not: null } }],
      ...(opts.shopIds ? { id: { in: opts.shopIds } } : {}),
    },
    select: { id: true, slug: true, publicPageEnabled: true, subdomainHost: true },
    orderBy: { createdAt: "asc" },
  });
  const work = shops
    .map((s) => ({ ...s, wanted: s.publicPageEnabled ? shopSubdomainHost(s.slug) : null }))
    .filter((s) => s.wanted !== s.subdomainHost)
    .slice(0, limit);

  // 1. Release every host no longer wanted.
  for (const s of work) {
    if (!s.subdomainHost) continue;
    await detachDomain(s.subdomainHost);
    await prisma.shop.updateMany({ where: { id: s.id, subdomainHost: s.subdomainHost }, data: { subdomainHost: null } });
    result.detached++;
  }

  // 2. Claim every host now wanted.
  for (const s of work) {
    if (!s.wanted) continue;
    const attach = await attachDomain(s.wanted);
    if (!attach.ok) {
      result.failed++;
      continue;
    }
    try {
      await prisma.shop.update({ where: { id: s.id }, data: { subdomainHost: s.wanted } });
      result.attached++;
      // Apple Pay on the new name now, not at the next deploy (fire-and-forget).
      ensureCustomDomainWallet(s.wanted);
    } catch (err) {
      // Another row still holds the host (its release failed or runs next):
      // leave this one for the next run rather than fighting over it.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        result.failed++;
        continue;
      }
      throw err;
    }
  }

  if (result.detached + result.attached + result.failed > 0) {
    logger.info({ ...result }, "shop subdomains: synced");
  }
  return result;
}

/**
 * The subdomain a shop may hand out RIGHT NOW, or null: switched on, the page
 * live, and the attached host the one its current handle names.
 */
export function shareSubdomainOf(shop: {
  slug: string | null;
  publicPageEnabled: boolean;
  subdomainHost: string | null;
}): string | null {
  if (!apiEnv().SHOP_SUBDOMAINS_ENABLED || !shop.publicPageEnabled) return null;
  const wanted = shopSubdomainHost(shop.slug);
  return wanted !== null && wanted === shop.subdomainHost ? wanted : null;
}
