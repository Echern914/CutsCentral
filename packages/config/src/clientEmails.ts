import { normalizeClientNote } from "./clientNote.js";

/**
 * THE SHOP'S OWN WORDS ON THE EMAILS ITS CLIENTS GET: the subject and the
 * opening message of the confirmation and the reminder. A barber, 2026-12:
 * "we need a way for people to customize the email, similar to Acuity".
 *
 * What the owner writes replaces OUR sentence, never the facts: the service,
 * the time, the price, the address and the button to move or cancel are drawn
 * by the email itself under it, so no wording can send a client an email that
 * doesn't say when to come.
 *
 * Blank = our wording, which is DEFAULT_CLIENT_EMAILS below. The email builder
 * uses the same constants, so what settings shows as "ours" is what is sent.
 *
 * Pure: no I/O - imported by client components.
 *
 * 🔴 IT IS TEXT, EVERYWHERE. Escaped in the email's HTML, never markup.
 */

export const CLIENT_EMAIL_KINDS = ["confirmation", "reminder"] as const;
export type ClientEmailKind = (typeof CLIENT_EMAIL_KINDS)[number];

/** Long enough for a sentence; a phone shows about the first 40 characters. */
export const EMAIL_SUBJECT_MAX = 120;
/** A short paragraph or two. */
export const EMAIL_MESSAGE_MAX = 600;

/** What the owner can drop into either box, filled in for each client. */
export const EMAIL_TOKENS = [
  { token: "{firstName}", label: "First name" },
  { token: "{service}", label: "Service" },
  { token: "{staff}", label: "Who it's with" },
  { token: "{day}", label: "Day" },
  { token: "{time}", label: "Time" },
  { token: "{shop}", label: "Business name" },
] as const;

export type EmailTokenKey = "firstName" | "service" | "staff" | "day" | "time" | "shop";
export type EmailTokenValues = Record<EmailTokenKey, string>;

/** Our wording: what a shop that changes nothing sends. */
export const DEFAULT_CLIENT_EMAILS: Record<ClientEmailKind, { subject: string; message: string }> = {
  confirmation: {
    subject: "Booking confirmed: {service} at {shop}",
    message: "Hi {firstName}, your appointment is confirmed. Here are the details:",
  },
  reminder: {
    subject: "Reminder: {service} at {shop}",
    message: "Hi {firstName}, this is a reminder about your upcoming appointment:",
  },
};

const TOKEN = /\{([^{}\n]*)\}/g;
const KEY_BY_LOWER = new Map<string, EmailTokenKey>(
  EMAIL_TOKENS.map((t) => {
    const key = t.token.slice(1, -1) as EmailTokenKey;
    return [key.toLowerCase(), key];
  }),
);
const keyOf = (inner: string): EmailTokenKey | undefined => KEY_BY_LOWER.get(inner.trim().toLowerCase());

/** One line, trimmed. Blank = null = our subject. Never cut: the API refuses an over-long one. */
export function normalizeEmailSubject(raw: string | null | undefined): string | null {
  // A subject is a mail header: any control character (a pasted line break
  // above all) becomes a space.
  // eslint-disable-next-line no-control-regex
  const text = (raw ?? "").replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/ {2,}/g, " ").trim();
  return text.length > 0 ? text : null;
}

/** The note's own cleaning rule: trimmed, blank runs collapsed, blank = null = our message. */
export function normalizeEmailMessage(raw: string | null | undefined): string | null {
  return normalizeClientNote(raw);
}

/** What is left of a token that lost a brace: "{firstName" or "firstName}". */
const BROKEN = /\{\s*[A-Za-z][^\s{}]*|[^\s{}]*[A-Za-z]\s*\}/g;

/**
 * Anything in {braces} we can't fill in, as typed - and a token missing one of
 * its braces, one backspace too many. A save with either is refused: "Hi
 * {name}" would otherwise reach every client exactly like that.
 */
export function unknownEmailTokens(text: string | null | undefined): string[] {
  const out: string[] = [];
  for (const m of (text ?? "").matchAll(TOKEN)) {
    if (!keyOf(m[1]!) && !out.includes(m[0])) out.push(m[0]);
  }
  for (const m of (text ?? "").replace(TOKEN, " ").matchAll(BROKEN)) {
    if (!out.includes(m[0])) out.push(m[0]);
  }
  return out;
}

/**
 * Fill the tokens in. ONE pass, so a value is never read as a template: a
 * client who typed "{shop}" as their name gets exactly that back.
 */
export function fillEmailTokens(text: string, values: EmailTokenValues): string {
  return text.replace(TOKEN, (whole, inner: string) => {
    const key = keyOf(inner);
    return key ? values[key] : whole;
  });
}
