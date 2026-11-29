"use server";

import { revalidatePath } from "next/cache";
import { apiGet, apiSend } from "@/lib/api";

export type BroadcastChannel = "email" | "push";
export type LoyaltyTierKey = "BRONZE" | "SILVER" | "GOLD";
/** Only visits in the last N days count; null = any time. */
export type SinceDays = 90 | 365 | null;

/** "Only clients who had one of these services." Never sent with no keys. */
export interface ServiceAudience {
  keys: string[];
  sinceDays: SinceDays;
}

/** One service in the "By service" list, with how many clients had it. */
export interface ServiceOption {
  key: string;
  label: string;
  /** menu = on the shop's menu; synced = a name only the old booking system used. */
  source: "menu" | "synced";
  clients: number;
  /** The shop took it off this list. Still sent, so it can be offered back. */
  hidden?: boolean;
}

export interface BroadcastPreview {
  reachable: number;
  considered: number;
  /** Email only: what's left in the monthly allowance. Null = unmetered. */
  emailsRemaining: number | null;
  /** What fits on THIS channel - a push is not an email with a longer wait. */
  limits: { subject: number; body: number };
  skipped: { reason: string; count: number; label: string }[];
  /** Why it can't go out right now, already worded for the barber. */
  blocker: { kind: string; message: string } | null;
  /**
   * The same group on each channel. `unavailable` = that channel can't be sent
   * from this shop right now at all, so its count is not people it reaches.
   */
  channels?: Record<
    BroadcastChannel,
    { reachable: number; skipped: { reason: string; count: number; label: string }[]; unavailable: boolean }
  >;
  /** Current clients in each tier. */
  tierCounts?: Record<LoyaltyTierKey, number>;
}

export interface BroadcastRow {
  id: string;
  channel: BroadcastChannel;
  /** Who it was aimed at: [] = everyone, else only these loyalty tiers. */
  audienceTiers: LoyaltyTierKey[];
  /** And only clients who had one of these services ([] = no service filter). */
  audienceServiceKeys?: string[];
  /** The names the barber saw when he sent it. */
  audienceServiceLabels?: string[];
  audienceSinceDays?: SinceDays;
  subject: string | null;
  body: string;
  status: "DRAFT" | "QUEUED" | "SENDING" | "SENT" | "PARTIAL" | "FAILED";
  recipientCount: number;
  sentCount: number;
  failedCount: number;
  skippedCount: number;
  /** Still to go. Non-zero only while it is actually moving. */
  pendingCount: number;
  queuedAt: string | null;
  sentAt: string | null;
  createdAt: string;
}

/** Who would receive this, and what it costs. Sends nothing. */
export async function previewBroadcastAction(input: {
  channel: BroadcastChannel;
  tiers: LoyaltyTierKey[];
  services?: ServiceAudience;
}): Promise<{ ok: boolean; preview?: BroadcastPreview; error?: string }> {
  const res = await apiSend<BroadcastPreview>("POST", "/api/broadcasts/preview", input);
  if (!res.ok || !res.data) return { ok: false, error: res.error ?? "failed" };
  return { ok: true, preview: res.data };
}

/** The shop's services and synced names, each with how many clients had it. */
export async function broadcastServiceOptionsAction(
  sinceDays: SinceDays,
): Promise<{ ok: boolean; options?: ServiceOption[] }> {
  const res = await apiGet<{ options: ServiceOption[] }>(
    `/api/broadcasts/services${sinceDays ? `?sinceDays=${sinceDays}` : ""}`,
  );
  if (!res.ok || !res.data) return { ok: false };
  return { ok: true, options: res.data.options };
}

/**
 * Take services off the "By service" list, or put them back.
 *
 * A change, not the whole set: the page only knows the services of the list it
 * is showing, so it says what moved and the server keeps the rest. Only the
 * list changes - no message's audience, nothing on the menu or booking page.
 */
export async function changeHiddenServicesAction(change: {
  hide: string[];
  show: string[];
}): Promise<{ ok: boolean; hidden?: number; message?: string }> {
  const res = await apiSend<{ ok: boolean; hidden: number }>("PATCH", "/api/broadcasts/services/hidden", change);
  if (!res.ok || !res.data) return { ok: false, message: res.message };
  return { ok: true, hidden: res.data.hidden };
}

/**
 * What this shop has sent, with LIVE progress on anything still moving.
 *
 * Polled while a blast is in flight. The counters on a finished broadcast are
 * frozen and final; the ones on a moving broadcast are derived from its
 * recipient rows, so the line the barber is watching actually advances.
 */
export async function listBroadcastsAction(): Promise<{
  ok: boolean;
  broadcasts?: BroadcastRow[];
  error?: string;
}> {
  const res = await apiGet<{ broadcasts: BroadcastRow[] }>("/api/broadcasts");
  if (!res.ok || !res.data) return { ok: false, error: res.error ?? "failed" };
  return { ok: true, broadcasts: res.data.broadcasts };
}

/**
 * Take a finished message off "Recent messages" (and out of clients' in-app
 * bell). The API keeps the row as history; it refuses one still going out.
 */
export async function removeBroadcastAction(id: string): Promise<{ ok: boolean; message?: string }> {
  const res = await apiSend<{ ok: boolean }>("POST", `/api/broadcasts/${encodeURIComponent(id)}/remove`);
  if (!res.ok) return { ok: false, message: res.message ?? "Couldn't remove that. Try again." };
  return { ok: true };
}

/**
 * Write it and commit to it, in that order.
 *
 * 🔴 THE SECOND CALL DOES NOT DELIVER ANYTHING. It freezes the audience,
 * reserves the month's allowance and answers QUEUED; a worker sends the
 * messages afterwards. So `recipients` here is a row count rather than a
 * forecast, and it is the honest thing to put in front of the barber.
 *
 * Two calls rather than one because the draft is a real row: the send is
 * addressed to an id, which is what makes it resumable and what lets a second
 * press be refused rather than silently duplicated.
 */
export async function sendBroadcastAction(input: {
  channel: BroadcastChannel;
  tiers: LoyaltyTierKey[];
  services?: ServiceAudience;
  subject: string;
  body: string;
}): Promise<{ ok: boolean; recipients?: number; error?: string }> {
  const created = await apiSend<{ id: string }>("POST", "/api/broadcasts", input);
  if (!created.ok || !created.data) {
    // The length rules are worded for a person ("a notification gets cut off on
    // the phone"); passing them through beats replacing them with "invalid".
    return { ok: false, error: created.message ?? created.error ?? "failed" };
  }
  const sent = await apiSend<{ recipients: number }>(
    "POST",
    `/api/broadcasts/${created.data.id}/send`,
  );
  if (!sent.ok) {
    // The API's refusal is already worded for a person - pass it through
    // rather than replacing it with something vaguer.
    return { ok: false, error: sent.message ?? sent.error ?? "failed" };
  }
  revalidatePath("/dashboard/clients/messages");
  return { ok: true, recipients: sent.data?.recipients };
}
