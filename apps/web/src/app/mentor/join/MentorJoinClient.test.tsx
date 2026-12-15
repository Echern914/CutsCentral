import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MENTOR_CAN, MENTOR_CANNOT, STUDENT_TERMS } from "@chairback/config/mentorship";

/**
 * The student's side of Eric's "both accept": they read who, what they can and
 * can't do, and the terms - and nothing is accepted until they tick and tap.
 */

const acceptMentorAction = vi.fn();
vi.mock("@/app/dashboard/mentoring/actions", () => ({
  acceptMentorAction: (...a: unknown[]) => acceptMentorAction(...a),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const { MentorJoinClient } = await import("./MentorJoinClient");

function mount() {
  render(
    <MentorJoinClient
      token="tok_1234567890abcdefghij"
      mentorName="Drick"
      shopName="Kid Cuts"
      termsVersion="v1"
      terms={[...STUDENT_TERMS]}
      can={[...MENTOR_CAN]}
      cannot={[...MENTOR_CANNOT]}
    />,
  );
}

beforeEach(() => {
  acceptMentorAction.mockReset();
});

describe("accepting a mentor", () => {
  it("🔴 shows exactly what the mentor can and can't do before anything is accepted", () => {
    mount();
    expect(screen.getByRole("heading", { name: "Drick wants to mentor you" })).toBeTruthy();
    for (const line of [...MENTOR_CAN, ...MENTOR_CANNOT, ...STUDENT_TERMS]) expect(screen.getByText(line)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Accept mentor" }) as HTMLButtonElement).disabled).toBe(true);
    expect(acceptMentorAction).not.toHaveBeenCalled();
  });

  it("accepts with the token and the terms version shown", async () => {
    acceptMentorAction.mockResolvedValue({ ok: true });
    mount();
    const user = userEvent.setup();
    await user.click(screen.getByLabelText(/I agree, and I want Drick as my mentor/));
    await user.click(screen.getByRole("button", { name: "Accept mentor" }));
    expect(acceptMentorAction).toHaveBeenCalledWith("tok_1234567890abcdefghij", "v1");
    expect(await screen.findByText("Drick is now your mentor")).toBeTruthy();
  });

  it("says why when the link no longer works", async () => {
    acceptMentorAction.mockResolvedValue({ ok: false, error: "This link was already used. Ask your mentor for a new one." });
    mount();
    const user = userEvent.setup();
    await user.click(screen.getByLabelText(/I agree/));
    await user.click(screen.getByRole("button", { name: "Accept mentor" }));
    expect(await screen.findByText(/already used/)).toBeTruthy();
  });
});
