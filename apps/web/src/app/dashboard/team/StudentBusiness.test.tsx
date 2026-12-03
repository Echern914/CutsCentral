// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const act = vi.fn();
vi.mock("./actions", () => ({ studentLinkAction: (...a: unknown[]) => act(...a) }));
vi.mock("@/components/ui/Toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

const { StudentBusiness } = await import("./StudentBusiness");

afterEach(() => {
  cleanup();
  act.mockReset();
});

const base = { linkId: "l1", businessName: "Ava Studio", freeDays: 90, onChanged: vi.fn() };

describe("StudentBusiness", () => {
  it("offers to enroll an ordinary member only at a school", () => {
    const { rerender } = render(<StudentBusiness {...base} student={null} canEnroll />);
    expect(screen.getByRole("button", { name: "Make this a student business" })).toBeTruthy();
    rerender(<StudentBusiness {...base} student={null} canEnroll={false} />);
    expect(screen.queryByRole("button", { name: "Make this a student business" })).toBeNull();
  });

  it("asks first, saying the page gets hidden, and sends nothing until confirmed", async () => {
    act.mockResolvedValue({ ok: true });
    render(<StudentBusiness {...base} student={null} canEnroll />);
    fireEvent.click(screen.getByRole("button", { name: "Make this a student business" }));
    expect(act).not.toHaveBeenCalled();
    expect(screen.getByText(/page is hidden and stays hidden/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Make it a student business" }));
    await waitFor(() => expect(act).toHaveBeenCalledWith("l1", "enroll"));
    await waitFor(() => expect(base.onChanged).toHaveBeenCalled());
  });

  it("an enrolled student can be licensed, with the free days stated", async () => {
    act.mockResolvedValue({ ok: true });
    render(
      <StudentBusiness
        {...base}
        student={{ status: "enrolled", enrolledAt: "2026-01-05T00:00:00.000Z", licensedAt: null }}
        canEnroll
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "They're licensed" }));
    expect(screen.getByText(/90 days of Premium free/)).toBeTruthy();
    const confirm = screen.getAllByRole("button", { name: "They're licensed" }).at(-1)!;
    fireEvent.click(confirm);
    await waitFor(() => expect(act).toHaveBeenCalledWith("l1", "license"));
  });

  it("a refusal is explained inside the dialog, which stays open", async () => {
    act.mockResolvedValue({ ok: false, error: "already_subscribed" });
    render(<StudentBusiness {...base} student={null} canEnroll />);
    fireEvent.click(screen.getByRole("button", { name: "Make this a student business" }));
    fireEvent.click(screen.getByRole("button", { name: "Make it a student business" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/already pays for a plan/);
    expect(screen.getByRole("button", { name: "Make it a student business" })).toBeTruthy();
  });

  it("a graduate shows as licensed with nothing left to change", () => {
    render(
      <StudentBusiness
        {...base}
        student={{ status: "licensed", enrolledAt: null, licensedAt: "2026-06-01T12:00:00.000Z" }}
        canEnroll
      />,
    );
    expect(screen.getByText(/Licensed/)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
