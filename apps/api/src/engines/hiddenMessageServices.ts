import { runWithShop, type Prisma } from "@chairback/db";

/**
 * "ANY WAY FOR ME TO REMOVE SOME FROM HERE?" - tidying the By service list.
 *
 * A shop that moved over from another booking system can carry seventy service
 * names in the list a message is aimed from, most of them old ones it will
 * never message about. The owner hides the ones they do not want to look at.
 *
 * 🔴 HIDING IS A TIDY-UP OF ONE LIST, NOT A DELETION.
 *   - Only the Messages page's By service list reads this. The menu, the
 *     booking page, the Clients filter, Insights and every client's history
 *     are untouched.
 *   - A hidden service can still be the audience of a message: a message
 *     already aimed at it sends, "Edit & resend" still shows it picked, and
 *     the preview still counts its clients. Hiding never changes who a
 *     message reaches.
 *   - It is undone the same way it was done.
 *
 * Keys are the list's own (engines/broadcastServices.ts): `id:<serviceId>` or
 * `name:<lower-cased name>`.
 */

/**
 * How many a shop may hide. Far more than any real list; it only stops the
 * table being used as free storage through the dashboard.
 */
export const MAX_HIDDEN_MESSAGE_SERVICES = 500;

/**
 * The stored form of a key, or null for one that is not a key. A menu id is
 * kept as it is; a synced name is trimmed and lower-cased, the same
 * normalisation the list groups by, so "name:Beard Trim " and "name:beard trim"
 * are one entry.
 */
export function normalizeServiceKey(raw: string): string | null {
  if (raw.startsWith("id:")) {
    const id = raw.slice(3);
    return /^[A-Za-z0-9_-]+$/.test(id) ? `id:${id}` : null;
  }
  if (raw.startsWith("name:")) {
    const name = raw.slice(5).trim().toLowerCase();
    return name ? `name:${name}` : null;
  }
  return null;
}

/** The keys this shop has hidden. Explicit shopId, as well as the session's. */
export async function hiddenMessageServiceKeys(tx: Prisma.TransactionClient, shopId: string): Promise<Set<string>> {
  const rows = await tx.hiddenMessageService.findMany({ where: { shopId }, select: { key: true } });
  return new Set(rows.map((r) => r.key));
}

export type ChangeHiddenResult =
  | { ok: true; hidden: number }
  | { ok: false; reason: "invalid_key" | "conflict" | "unknown_service" | "too_many" };

/** Thrown inside the transaction so a refused change leaves nothing behind. */
export class TooMany extends Error {}

/**
 * Hide some, put some back - one change, all or nothing.
 *
 * A change and not a replacement on purpose: the page lists the services of
 * ONE time window, so "here is the full hidden set" from the page would
 * silently un-hide every name that window does not show.
 *
 *   - `hide` and `show` naming the same key is refused, never guessed at.
 *   - An `id:` key to hide must be one of THIS shop's services. Another shop's
 *     id, or a made-up one, is refused rather than stored.
 *   - Hiding what is hidden, or showing what is not, changes nothing (a second
 *     tap, or two tabs, cannot fail).
 */
export async function changeHiddenMessageServices(
  shopId: string,
  change: { hide: readonly string[]; show: readonly string[] },
): Promise<ChangeHiddenResult> {
  const hide = new Set<string>();
  const show = new Set<string>();
  for (const [from, into] of [
    [change.hide, hide],
    [change.show, show],
  ] as const) {
    for (const raw of from) {
      const key = normalizeServiceKey(raw);
      if (key === null || key.length > 200) return { ok: false, reason: "invalid_key" };
      into.add(key);
    }
  }
  for (const k of hide) if (show.has(k)) return { ok: false, reason: "conflict" };

  try {
    return await runWithShop(shopId, (tx) => applyHiddenChange(tx, shopId, hide, show));
  } catch (err) {
    if (err instanceof TooMany) return { ok: false, reason: "too_many" };
    throw err;
  }
}

/**
 * The writes of one change, on normalised keys, inside the caller's
 * transaction. Throws when the shop would be over the limit, so the caller's
 * transaction rolls the whole change back.
 *
 * 🔴 EVERY QUERY HERE NAMES THE SHOP ITSELF. The session's row rules would
 * hold the line too, but a line only one layer holds is one policy edit from
 * gone. Exported so a test can run it on a connection WITHOUT those rules and
 * prove the filters here do the job alone.
 */
export async function applyHiddenChange(
  tx: Prisma.TransactionClient,
  shopId: string,
  hide: ReadonlySet<string>,
  show: ReadonlySet<string>,
): Promise<{ ok: true; hidden: number } | { ok: false; reason: "unknown_service" }> {
  const ids = [...hide].filter((k) => k.startsWith("id:")).map((k) => k.slice(3));
  if (ids.length) {
    const own = await tx.service.findMany({ where: { shopId, id: { in: ids } }, select: { id: true } });
    if (own.length !== ids.length) return { ok: false, reason: "unknown_service" };
  }
  if (show.size) {
    await tx.hiddenMessageService.deleteMany({ where: { shopId, key: { in: [...show] } } });
  }
  if (hide.size) {
    await tx.hiddenMessageService.createMany({
      data: [...hide].map((key) => ({ shopId, key })),
      skipDuplicates: true,
    });
  }
  const hidden = await tx.hiddenMessageService.count({ where: { shopId } });
  if (hidden > MAX_HIDDEN_MESSAGE_SERVICES) throw new TooMany();
  return { ok: true, hidden };
}
