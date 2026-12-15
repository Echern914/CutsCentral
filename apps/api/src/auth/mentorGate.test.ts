import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isMentorBlocked } from "./mentorGate.js";

/**
 * 🔴 EVERY MONEY OR PEOPLE ROUTE IS CLASSIFIED FOR MENTORS.
 *
 * A mentor seat is a MANAGER everywhere auth/mentorGate.ts does not refuse.
 * So the risk is a NEW route that moves money - added a year from now by
 * someone who never heard of mentors - quietly opening to them. This test
 * reads every route file, finds every write whose path looks like money or
 * people, and fails until it is either walled (isMentorBlocked) or listed in
 * MENTOR_MAY below with the reason a mentor may use it.
 */

const ROUTES = fileURLToPath(new URL("../routes/", import.meta.url));
const APP = fileURLToPath(new URL("../app.ts", import.meta.url));

const MONEY_OR_PEOPLE =
  /charge|refund|pay|tip|cash|fee|no-show|billing|checkout|payout|stripe|invoice|deposit|card|team|member|invite|subscription|plan|terminal|connect|mentor/i;

/** Helper files that register routes on a router passed in: the router's mount. */
const REGISTERED_ON: Record<string, string> = {
  "booking.depositRefund.ts": "/api/booking",
  "booking.recordedTip.ts": "/api/booking",
  "booking.tips.ts": "/api/book",
  "booking.unfinished.ts": "/api/booking",
};

/**
 * Writes a mentor MAY make, each with why. Keys are "METHOD /full/path".
 * Public routes (no shop seat at all) are here too: the wall only applies
 * where requireShop resolves a seat, and these never do.
 */
const MENTOR_MAY: Record<string, string> = {
  "POST /api/book/manage/:token/tip": "public: the CLIENT tips from their link; no seat",
  "POST /api/book/:slug/saved-card/code": "public: the client's own saved card",
  "POST /api/book/:slug/saved-card/verify": "public: the client's own saved card",
  "POST /api/book/manage/:token/saved-card/remove": "public: the client's own saved card",
  "POST /api/book/manage/:token/card-saved": "public: the client's own saved card",
  "POST /api/book/manage/:token/stop-service-charges": "public: the client withdrawing their own consent",
  "POST /api/book/:slug/group/plan": "public: a client planning a group booking",
  "POST /api/booking/unfinished/:id/invite": "sends a CLIENT a link to finish their own booking; no money",
  "POST /api/auth/billing/exchange": "no shop seat: signs the PERSON in; billing itself is owner-only",
  "POST /webhooks/stripe": "Stripe, signed; no session at all",
  "POST /webhooks/stripe-connect": "Stripe, signed; no session at all",
  "POST /api/loyalty/cards": "rewards punch cards, not payment cards",
  "PATCH /api/loyalty/cards/:id": "rewards punch cards, not payment cards",
  "DELETE /api/loyalty/cards/:id": "rewards punch cards, not payment cards",
  "POST /api/loyalty/cards/reorder": "rewards punch cards, not payment cards",
  "POST /api/loyalty/cards/:id/grants": "rewards punch cards, not payment cards",
  "DELETE /api/loyalty/cards/:id/grants/:clientId": "rewards punch cards, not payment cards",
  "POST /api/mentorship/terms": "the signed-in person's OWN mentor terms; no shop",
  "POST /api/mentorship/invites": "requireOwner: a mentor seat is MANAGER and is refused",
  "DELETE /api/mentorship/invites/:id": "the mentor's own link; no shop",
  "POST /api/mentorship/join": "requireOwner: only the student accepts",
  "DELETE /api/mentorship/students/:shopId": "the mentor stepping away from their own seat",
};

/** routerVar -> mount prefixes, read from app.ts. */
function mounts(): Map<string, string[]> {
  const app = readFileSync(APP, "utf8");
  const fileOf = new Map<string, string>();
  for (const m of app.matchAll(/import \{([^}]+)\} from "\.\/routes\/([^"]+)\.js";/g)) {
    for (const name of m[1]!.split(",").map((s) => s.trim()).filter(Boolean)) fileOf.set(name, m[2]!);
  }
  const out = new Map<string, string[]>();
  for (const m of app.matchAll(/app\.use\(\s*"([^"]+)"[^;]*?(\w+Router)\s*\)/g)) {
    const file = fileOf.get(m[2]!);
    if (!file) continue;
    const key = `${file}.ts:${m[2]!}`;
    out.set(key, [...(out.get(key) ?? []), m[1]!]);
  }
  return out;
}

interface Found {
  key: string;
  file: string;
}

function moneyRoutes(): { found: Found[]; unmounted: string[] } {
  const mounted = mounts();
  const found: Found[] = [];
  const unmounted: string[] = [];
  for (const file of readdirSync(ROUTES)) {
    if (!file.endsWith(".ts") || file.includes(".test.")) continue;
    const src = readFileSync(ROUTES + file, "utf8");
    for (const m of src.matchAll(/(\w+)\.(post|put|patch|delete)\(\s*"([^"]+)"/g)) {
      const [, routerVar, method, local] = m as unknown as [string, string, string, string];
      const prefixes = REGISTERED_ON[file] ? [REGISTERED_ON[file]!] : mounted.get(`${file}:${routerVar}`);
      if (!prefixes) {
        if (MONEY_OR_PEOPLE.test(local)) unmounted.push(`${file}: ${routerVar}.${method}("${local}")`);
        continue;
      }
      for (const prefix of prefixes) {
        const full = `${prefix}${local === "/" ? "" : local}`;
        if (!MONEY_OR_PEOPLE.test(full)) continue;
        found.push({ key: `${method.toUpperCase()} ${full}`, file });
      }
    }
  }
  return { found, unmounted };
}

const concrete = (path: string) => path.replace(/:\w+/g, "x");

describe("the mentor wall covers every money and people route", () => {
  it("🔴 each one is walled, or allowed here with a reason", () => {
    const { found } = moneyRoutes();
    expect(found.length).toBeGreaterThan(20); // the scan really ran
    const open = found
      .filter(({ key }) => {
        const [method, path] = key.split(" ") as [string, string];
        return !isMentorBlocked({ method, originalUrl: concrete(path), body: {} }) && !(key in MENTOR_MAY);
      })
      .map((f) => `${f.key}  (${f.file})`);
    expect(open, `unclassified for mentors - wall it in mentorGate.ts or allow it in MENTOR_MAY:\n${open.join("\n")}`).toEqual([]);
  });

  it("no money-looking route hides on a router this test can't place", () => {
    const { unmounted } = moneyRoutes();
    // Admin and partner-admin routers are operator-only (requireAdmin), never a shop seat.
    const unknown = unmounted.filter((u) => !u.startsWith("adminPortal"));
    expect(unknown, unknown.join("\n")).toEqual([]);
  });

  it("an allowance that no longer matches a route is removed, so the list stays true", () => {
    const keys = new Set(moneyRoutes().found.map((f) => f.key));
    const stale = Object.keys(MENTOR_MAY).filter((k) => !keys.has(k));
    expect(stale).toEqual([]);
  });
});

describe("isMentorBlocked", () => {
  it("never blocks a read - a mentor monitors", () => {
    expect(isMentorBlocked({ method: "GET", originalUrl: "/api/checkout/appointments/x", body: {} })).toBe(false);
    expect(isMentorBlocked({ method: "GET", originalUrl: "/api/payments/", body: {} })).toBe(false);
  });

  it("blocks money writes, with or without a query string or trailing slash", () => {
    expect(isMentorBlocked({ method: "POST", originalUrl: "/api/checkout/appointments/a/charge-card?x=1", body: {} })).toBe(true);
    expect(isMentorBlocked({ method: "PATCH", originalUrl: "/api/payments/tips/", body: {} })).toBe(true);
    expect(isMentorBlocked({ method: "POST", originalUrl: "/api/booking/appointments/a/no-show", body: {} })).toBe(true);
  });

  it("walls a cancel only when it charges the late-cancel fee", () => {
    const path = "/api/booking/appointments/a/cancel";
    expect(isMentorBlocked({ method: "POST", originalUrl: path, body: {} })).toBe(false);
    expect(isMentorBlocked({ method: "POST", originalUrl: path, body: { lateCancelFee: true } })).toBe(true);
  });

  it("leaves ordinary manager writes alone", () => {
    expect(isMentorBlocked({ method: "POST", originalUrl: "/api/booking/services", body: {} })).toBe(false);
    expect(isMentorBlocked({ method: "PATCH", originalUrl: "/api/shops/me", body: {} })).toBe(false);
  });
});
