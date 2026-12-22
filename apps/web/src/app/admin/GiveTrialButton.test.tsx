import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const giveTrialAction = vi.fn();
const toast = vi.fn();
vi.mock("./actions", () => ({ giveTrialAction: (...a: unknown[]) => giveTrialAction(...a) }));
vi.mock("@/components/ui/Toast", () => ({ useToast: () => ({ toast }) }));

const { GiveTrialButton } = await import("./GiveTrialButton");
const { canGiveTrial } = await import("./planLabel");

beforeEach(() => {
  giveTrialAction.mockReset();
  toast.mockReset();
});

describe("Give 14-day trial", () => {
  it("🔴 the first tap only asks; Cancel backs out", () => {
    render(<GiveTrialButton shopId="s1" shopName="Sharp Line" />);
    fireEvent.click(screen.getByText("Give 14-day trial"));
    expect(giveTrialAction).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Cancel"));
    expect(screen.getByText("Give 14-day trial")).toBeTruthy();
    expect(giveTrialAction).not.toHaveBeenCalled();
  });

  it("the second tap starts it for that shop", async () => {
    giveTrialAction.mockResolvedValue({ ok: true, trialEndsAt: "2027-01-05T00:00:00.000Z" });
    render(<GiveTrialButton shopId="s1" shopName="Sharp Line" />);
    fireEvent.click(screen.getByText("Give 14-day trial"));
    fireEvent.click(screen.getByText("Yes, start it"));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("Sharp Line has a free trial for 14 days", "success"));
    expect(giveTrialAction).toHaveBeenCalledWith("s1");
  });

  it("a refusal says why", async () => {
    giveTrialAction.mockResolvedValue({ ok: false, error: "trial_running" });
    render(<GiveTrialButton shopId="s1" shopName="Sharp Line" />);
    fireEvent.click(screen.getByText("Give 14-day trial"));
    fireEvent.click(screen.getByText("Yes, start it"));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("That shop already has a trial running.", "error"));
  });
});

describe("canGiveTrial", () => {
  const now = new Date("2026-06-01T12:00:00Z");
  const ended = {
    plan: "free",
    subscriptionStatus: "none",
    compAccess: false,
    subscribed: false,
    hasAccess: false,
    trialEndsAt: "2026-05-01T00:00:00Z",
  };
  it("offered on an ended or never-started trial, comped or not", () => {
    expect(canGiveTrial(ended, now)).toBe(true);
    expect(canGiveTrial({ ...ended, trialEndsAt: null }, now)).toBe(true);
    expect(canGiveTrial({ ...ended, compAccess: true, hasAccess: true }, now)).toBe(true);
    expect(canGiveTrial({ ...ended, subscriptionStatus: "canceled" }, now)).toBe(true);
  });
  it("🔴 not offered where the API would refuse it", () => {
    expect(canGiveTrial({ ...ended, trialEndsAt: "2026-06-10T00:00:00Z" }, now)).toBe(false);
    expect(canGiveTrial({ ...ended, studentStatus: "enrolled" }, now)).toBe(false);
    for (const subscriptionStatus of ["active", "trialing", "past_due", "unpaid"]) {
      expect(canGiveTrial({ ...ended, subscriptionStatus }, now), subscriptionStatus).toBe(false);
    }
  });
});
