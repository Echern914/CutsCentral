import { SLUG_REGEX } from "./constants.js";

/**
 * SHOP SUBDOMAINS - every shop's own address on ChairBack, `<handle>.getchairback.com`
 * (Eric, 2026-12-15: links like "jordanncutz.booksy.com", not getchairback.com first).
 *
 * ONE RULE, shared by the API (which looks a host up and attaches it to the
 * web project), the web middleware (which decides a host is a shop's) and the
 * links a shop hands out. Two directions, and they must agree:
 *
 *   shopSubdomainHost("drickcuttinup")                  -> "drickcuttinup.getchairback.com"
 *   slugFromShopSubdomain("drickcuttinup.getchairback.com") -> "drickcuttinup"
 *
 * 🔴 A RESERVED LABEL IS NEVER A SHOP. `www`, `api`, `admin`... are ChairBack's
 * own names. A shop whose handle happens to be one simply has no subdomain and
 * keeps its getchairback.com link; the platform always wins the name.
 *
 * Pure: no I/O.
 */

/** The platform's registered domain. Shop subdomains live directly under it. */
export const PLATFORM_APEX = "getchairback.com";

/**
 * Labels that belong to ChairBack, now or later. Lowercase. Adding one is safe
 * (that shop falls back to its getchairback.com link); removing one is not.
 */
export const RESERVED_SUBDOMAIN_LABELS: ReadonlySet<string> = new Set([
  "www", "api", "app", "apps", "admin", "administrator", "root", "staging", "stage", "dev", "test", "testing",
  "demo", "preview", "beta", "alpha", "sandbox", "qa", "prod", "production", "internal",
  "mail", "email", "smtp", "imap", "pop", "pop3", "mx", "webmail", "autodiscover", "autoconfig", "calendar", "drive",
  "ns", "ns1", "ns2", "ns3", "dns", "ftp", "sftp", "vpn", "cdn", "static", "assets", "img", "images", "media", "files",
  "help", "support", "status", "docs", "blog", "news", "about", "careers", "jobs", "press", "legal", "privacy", "terms",
  "login", "signin", "signup", "register", "auth", "oauth", "sso", "account", "accounts", "id", "secure", "security",
  "dashboard", "billing", "pay", "payment", "payments", "checkout", "stripe", "invoice", "invoices",
  "mcp", "partner", "partners", "affiliate", "affiliates", "developer", "developers",
  "book", "booking", "s", "r", "m", "go", "link", "links", "shop", "shops", "store", "team", "teams",
  "chairback", "getchairback", "cutscentral", "mobile", "ios", "android",
]);

/** A handle that can be a subdomain label (DNS-safe and not ChairBack's own). */
function usableLabel(label: string): boolean {
  return label.length <= 63 && SLUG_REGEX.test(label) && !RESERVED_SUBDOMAIN_LABELS.has(label);
}

/** The shop's subdomain host, or null when its handle can't be one. */
export function shopSubdomainHost(slug: string | null | undefined): string | null {
  const label = (slug ?? "").trim().toLowerCase();
  return label && usableLabel(label) ? `${label}.${PLATFORM_APEX}` : null;
}

/**
 * The handle a host names, when the host is exactly `<handle>.getchairback.com`
 * with a usable handle - else null (the apex, www, a reserved label, a deeper
 * name like a.b.getchairback.com, or any other domain). Expects a host already
 * lowercased with no port; tolerates both anyway.
 */
export function slugFromShopSubdomain(host: string | null | undefined): string | null {
  const h = (host ?? "").toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
  const suffix = `.${PLATFORM_APEX}`;
  if (!h.endsWith(suffix)) return null;
  const label = h.slice(0, -suffix.length);
  if (!label || label.includes(".")) return null;
  return usableLabel(label) ? label : null;
}
