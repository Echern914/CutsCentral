"use client";

import { useState, useTransition } from "react";
import { BILLING } from "@chairback/config/constants";
import { useToast } from "@/components/ui/Toast";
import { giveTrialAction } from "./actions";

const REFUSED: Record<string, string> = {
  trial_running: "That shop already has a trial running.",
  has_subscription: "That shop has a subscription, so a trial wouldn't change anything.",
  student_business: "That's a student business. Its school decides its access.",
};

/**
 * Per-row "Give 14-day trial" for a shop with no trial running. Two taps: the
 * second one unlocks a real shop, so the first only asks.
 */
export function GiveTrialButton({ shopId, shopName }: { shopId: string; shopName: string }) {
  const { toast } = useToast();
  const [asking, setAsking] = useState(false);
  const [pending, startTransition] = useTransition();

  function give() {
    startTransition(async () => {
      const r = await giveTrialAction(shopId);
      setAsking(false);
      if (r.ok) toast(`${shopName} has a free trial for ${BILLING.trialDays} days`, "success");
      else toast(REFUSED[r.error ?? ""] ?? "Couldn't start the trial. Refresh and check before trying again.", "error");
    });
  }

  const link = "rounded text-xs font-medium underline underline-offset-2 focus-visible:ring-2 focus-visible:ring-gold/50 disabled:opacity-60";

  if (!asking) {
    return (
      <button
        type="button"
        aria-label={`Give ${shopName} a ${BILLING.trialDays}-day free trial`}
        onClick={() => setAsking(true)}
        className={`mt-1 block whitespace-nowrap text-gold ${link}`}
      >
        Give {BILLING.trialDays}-day trial
      </button>
    );
  }
  return (
    <span className="mt-1 flex items-center gap-3 whitespace-nowrap">
      <button
        type="button"
        aria-label={`Yes, start the trial for ${shopName}`}
        disabled={pending}
        onClick={give}
        className={`text-gold ${link}`}
      >
        {pending ? "Starting…" : "Yes, start it"}
      </button>
      <button type="button" disabled={pending} onClick={() => setAsking(false)} className={`text-muted ${link}`}>
        Cancel
      </button>
    </span>
  );
}
