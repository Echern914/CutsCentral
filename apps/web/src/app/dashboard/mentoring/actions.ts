"use server";

import { revalidatePath } from "next/cache";
import { apiSend } from "@/lib/api";

/**
 * Mentoring actions: thin cookie-forwarding wrappers over /api/mentorship.
 * The API owns every rule - terms version, single-use links, who may accept,
 * and the wall that keeps a mentor out of money, billing and people.
 */

export interface MentorActionResult {
  ok: boolean;
  error?: string;
  /** A new invite link, once - the raw token is never shown again. */
  url?: string;
}

const ERROR_COPY: Record<string, string> = {
  terms_changed: "The terms were just updated. Refresh the page and read them again.",
  terms_required: "Accept the mentor terms first.",
  too_many_invites: "You have a lot of unused links. Cancel some before making more.",
  forbidden_role: "Switch to your own shop to do this.",
  subscription_required: "Your plan isn't active, so you can't send invite links right now.",
};

function said(error: string | undefined, fallback: string): string {
  return (error && ERROR_COPY[error]) || fallback;
}

export async function acceptMentorTermsAction(termsVersion: string): Promise<MentorActionResult> {
  const res = await apiSend<{ ok: true }>("POST", "/api/mentorship/terms", { termsVersion });
  if (!res.ok) return { ok: false, error: said(res.error, "Couldn't save that. Try again.") };
  revalidatePath("/dashboard/mentoring");
  return { ok: true };
}

export async function createMentorInviteAction(): Promise<MentorActionResult> {
  const res = await apiSend<{ url: string }>("POST", "/api/mentorship/invites", {});
  if (!res.ok || !res.data) return { ok: false, error: said(res.error, "Couldn't make a link. Try again.") };
  revalidatePath("/dashboard/mentoring");
  return { ok: true, url: res.data.url };
}

export async function revokeMentorInviteAction(id: string): Promise<MentorActionResult> {
  const res = await apiSend("DELETE", `/api/mentorship/invites/${encodeURIComponent(id)}`);
  revalidatePath("/dashboard/mentoring");
  return res.ok ? { ok: true } : { ok: false, error: "That link was already used or cancelled." };
}

export async function stopMentoringAction(shopId: string): Promise<MentorActionResult> {
  const res = await apiSend("DELETE", `/api/mentorship/students/${encodeURIComponent(shopId)}`);
  revalidatePath("/dashboard", "layout");
  return res.ok ? { ok: true } : { ok: false, error: "Couldn't do that. Refresh and try again." };
}

export async function removeMentorAction(memberId: string): Promise<MentorActionResult> {
  const res = await apiSend("DELETE", `/api/mentorship/mentors/${encodeURIComponent(memberId)}`);
  revalidatePath("/dashboard/mentoring");
  return res.ok ? { ok: true } : { ok: false, error: "Couldn't remove them. Refresh and try again." };
}

export async function acceptMentorAction(token: string, termsVersion: string): Promise<MentorActionResult> {
  const res = await apiSend<{ mentorName: string }>("POST", "/api/mentorship/join", { token, termsVersion });
  if (!res.ok) {
    const copy: Record<string, string> = {
      used: "This link was already used. Ask your mentor for a new one.",
      expired: "This link has expired. Ask your mentor for a new one.",
      invalid: "This link doesn't work. Ask your mentor for a new one.",
      self: "This is your own link - send it to your student.",
      already_on_shop: "This person is already on your shop's team, so they can't be added as a mentor.",
    };
    return { ok: false, error: copy[res.error ?? ""] ?? said(res.error, "Couldn't accept. Try again.") };
  }
  revalidatePath("/dashboard/mentoring");
  return { ok: true };
}
