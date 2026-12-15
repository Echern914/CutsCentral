import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { apiGet } from "@/lib/api";
import { getMe } from "@/lib/me";
import { FlowCard, FlowSecondaryLink } from "@/components/FlowCard";
import { MentorJoinClient } from "./MentorJoinClient";

export const metadata: Metadata = {
  title: "Accept a mentor",
  robots: { index: false },
  // The URL carries the one-time token, the link's only authenticator.
  referrer: "no-referrer",
};

interface Preview {
  mentorName: string;
  shopName: string;
  canAccept: boolean;
  self: boolean;
  termsVersion: string;
  terms: string[];
  can: string[];
  cannot: string[];
}

/**
 * A mentor's invite link (Eric, 2026-12-15). The STUDENT, signed in to their
 * own shop, reads exactly what the mentor will be able to do and accepts. The
 * API checks the token, the terms version and that they own the shop.
 */
export default async function MentorJoinPage({ searchParams }: { searchParams: { token?: string } }) {
  const token = searchParams.token;
  if (!token) {
    return (
      <FlowCard title="This link is incomplete" tone="problem" glyph="!">
        Ask your mentor to send it again.
      </FlowCard>
    );
  }

  const me = await getMe();
  if (!me.ok || !me.data) {
    redirect(`/login?next=${encodeURIComponent(`/mentor/join?token=${token}`)}`);
  }

  const res = await apiGet<Preview>(`/api/mentorship/join?token=${encodeURIComponent(token)}`);
  if (res.status === 404 && res.error === "no_shop") {
    return (
      <FlowCard title="Set up your shop first" tone="problem" glyph="!">
        A mentor helps with your shop on ChairBack, so you need one first. Set it up, then open this link again.
        <span className="mt-6 block">
          <FlowSecondaryLink href="/onboarding">Set up your shop</FlowSecondaryLink>
        </span>
      </FlowCard>
    );
  }
  if (!res.ok || !res.data) {
    const COPY: Record<string, string> = {
      used: "This link was already used. If that was you, your mentor is already in - check Mentoring in your dashboard.",
      expired: "Mentor links last seven days. Ask your mentor for a new one.",
    };
    return (
      <FlowCard title="This link doesn't work anymore" tone="problem" glyph="!">
        {COPY[res.error ?? ""] ?? "Ask your mentor to send you a new link."}
      </FlowCard>
    );
  }

  const p = res.data;
  if (p.self) {
    return (
      <FlowCard title="This is your own link" tone="problem" glyph="!">
        Send it to your student. They open it while signed in to their shop.
      </FlowCard>
    );
  }
  if (!p.canAccept) {
    return (
      <FlowCard title="Switch to your own shop" tone="problem" glyph="!">
        You&apos;re working in <strong className="text-offwhite">{p.shopName}</strong>, which isn&apos;t your shop. Only
        a shop&apos;s owner can let a mentor in. Switch to your own shop in the dashboard, then open this link again.
        <span className="mt-6 block">
          <FlowSecondaryLink href="/dashboard">Go to the dashboard</FlowSecondaryLink>
        </span>
      </FlowCard>
    );
  }

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center px-5 py-10">
      <MentorJoinClient
        token={token}
        mentorName={p.mentorName}
        shopName={p.shopName}
        termsVersion={p.termsVersion}
        terms={p.terms}
        can={p.can}
        cannot={p.cannot}
      />
    </main>
  );
}
