import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MENTOR_CAN, MENTOR_CANNOT, MENTOR_TERMS, MENTORSHIP_TERMS_VERSION } from "@chairback/config/mentorship";
import { ToastProvider } from "@/components/ui/Toast";

/**
 * Mentoring (Eric, 2026-12-15). What the screen must get right:
 *  - nobody makes an invite link before agreeing to the mentor terms;
 *  - the student sees their mentors and removing one takes a deliberate
 *    second tap;
 *  - links are made from your own shop only.
 */

const acceptMentorTermsAction = vi.fn();
const createMentorInviteAction = vi.fn();
const removeMentorAction = vi.fn();
const revokeMentorInviteAction = vi.fn();
const stopMentoringAction = vi.fn();
vi.mock("./actions", () => ({
  acceptMentorTermsAction: (...a: unknown[]) => acceptMentorTermsAction(...a),
  createMentorInviteAction: (...a: unknown[]) => createMentorInviteAction(...a),
  removeMentorAction: (...a: unknown[]) => removeMentorAction(...a),
  revokeMentorInviteAction: (...a: unknown[]) => revokeMentorInviteAction(...a),
  stopMentoringAction: (...a: unknown[]) => stopMentoringAction(...a),
}));
vi.mock("../actions", () => ({ switchShopAction: vi.fn() }));

const { MentoringClient } = await import("./MentoringClient");

const mentorSide = (over: Partial<Parameters<typeof MentoringClient>[0]["mentor"]> = {}) => ({
  termsVersion: MENTORSHIP_TERMS_VERSION,
  termsAccepted: false,
  terms: [...MENTOR_TERMS],
  can: [...MENTOR_CAN],
  cannot: [...MENTOR_CANNOT],
  invites: [],
  students: [],
  ...over,
});

function mount(props: Partial<Parameters<typeof MentoringClient>[0]> = {}) {
  return render(
    <ToastProvider>
      <MentoringClient mentor={mentorSide()} student={null} canInvite {...props} />
    </ToastProvider>,
  );
}

beforeEach(() => {
  for (const f of [acceptMentorTermsAction, createMentorInviteAction, removeMentorAction, revokeMentorInviteAction, stopMentoringAction]) {
    f.mockReset();
    f.mockResolvedValue({ ok: true });
  }
});

describe("the mentor side", () => {
  it("🔴 shows the terms and won't accept until the box is ticked - and sends THIS version", async () => {
    mount();
    const terms = screen.getByRole("region", { name: "Mentor terms" });
    expect(within(terms).getByText(MENTOR_TERMS[0]!)).toBeTruthy();
    expect(within(terms).getByText(MENTOR_CANNOT[0]!)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Make an invite link" })).toBeNull();

    const accept = screen.getByRole("button", { name: "Accept and continue" }) as HTMLButtonElement;
    expect(accept.disabled).toBe(true);
    const user = userEvent.setup();
    await user.click(screen.getByLabelText("I agree to the mentor terms"));
    await user.click(accept);
    expect(acceptMentorTermsAction).toHaveBeenCalledWith(MENTORSHIP_TERMS_VERSION);
  });

  it("once accepted, makes a link and shows it once, with Copy", async () => {
    createMentorInviteAction.mockResolvedValue({ ok: true, url: "https://getchairback.com/mentor/join?token=abc" });
    mount({ mentor: mentorSide({ termsAccepted: true }) });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Make an invite link" }));
    expect(await screen.findByText("https://getchairback.com/mentor/join?token=abc")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy link" })).toBeTruthy();
  });

  it("can't make links while working in someone else's shop", () => {
    mount({ mentor: mentorSide({ termsAccepted: true }), canInvite: false });
    expect(screen.queryByRole("button", { name: "Make an invite link" })).toBeNull();
    expect(screen.getByText(/Switch to your own shop/)).toBeTruthy();
  });

  it("stopping mentoring takes a second tap", async () => {
    mount({
      mentor: mentorSide({
        termsAccepted: true,
        students: [{ shopId: "s1", name: "Kid Cuts", since: "2026-12-01T00:00:00Z" }],
      }),
    });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Stop mentoring" }));
    expect(stopMentoringAction).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Tap again to stop" }));
    expect(stopMentoringAction).toHaveBeenCalledWith("s1");
  });
});

describe("the student side", () => {
  it("🔴 lists the mentors let in, and removes one only on the second tap", async () => {
    mount({
      student: { mentors: [{ id: "m1", name: "Drick", email: "d@test.chairback", since: "2026-12-01T00:00:00Z" }] },
    });
    const list = screen.getByRole("list", { name: "Your mentors" });
    expect(within(list).getByText("Drick")).toBeTruthy();
    const user = userEvent.setup();
    await user.click(within(list).getByRole("button", { name: "Remove mentor" }));
    expect(removeMentorAction).not.toHaveBeenCalled();
    await user.click(within(list).getByRole("button", { name: "Tap again to remove Drick" }));
    expect(removeMentorAction).toHaveBeenCalledWith("m1");
  });

  it("says how to get a mentor when there are none", () => {
    mount({ student: { mentors: [] } });
    expect(screen.getByText(/No mentor yet/)).toBeTruthy();
  });

  it("isn't shown to someone who doesn't own the shop", () => {
    mount({ student: null });
    expect(screen.queryByText("Your mentors")).toBeNull();
  });
});
