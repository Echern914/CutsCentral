"use client";

import { useState, useTransition } from "react";
import { useToast } from "@/components/ui/Toast";
import { setSchoolPartnerAction } from "./actions";

/**
 * Per-row switch that makes a business a SCHOOL PARTNER: its owner can then
 * mark members of its team as student businesses (free, with the public page
 * hidden until the school confirms the license). Switching it off stops new
 * student businesses; the ones it already has stay as they are.
 *
 * Same sliding toggle as CompToggle: flips at once, rolls back if the write
 * fails.
 */
export function SchoolToggle({
  shopId,
  initial,
  shopName,
}: {
  shopId: string;
  initial: boolean;
  shopName: string;
}) {
  const { toast } = useToast();
  const [on, setOn] = useState(initial);
  const [pending, startTransition] = useTransition();

  function toggle() {
    const next = !on;
    setOn(next); // optimistic: animate immediately
    startTransition(async () => {
      const r = await setSchoolPartnerAction(shopId, next);
      if (r.ok) {
        toast(
          next
            ? `${shopName} is a school partner: it can add student businesses`
            : `${shopName} can no longer add student businesses`,
          "success",
        );
      } else {
        setOn(!next); // roll back on failure
        toast("Could not update the school setting", "error");
      }
    });
  }

  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={`School partner: ${shopName} can add student businesses`}
      disabled={pending}
      onClick={toggle}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors duration-200 ease-out focus-visible:ring-2 focus-visible:ring-gold/50 disabled:opacity-60 ${
        on ? "bg-gold" : "bg-charcoal-700 border border-subtle"
      }`}
    >
      <span
        className={`inline-block h-4 w-4 transform rounded-full shadow-sm transition-[transform,background-color] duration-200 ease-out ${
          on ? "translate-x-6 bg-charcoal" : "translate-x-1 bg-muted"
        }`}
      />
    </button>
  );
}
