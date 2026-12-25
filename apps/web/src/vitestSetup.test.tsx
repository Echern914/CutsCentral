import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

/** What `vitest.setup.ts` promises every other test in this app. */
describe("the test browser", () => {
  const now = () => (window as { event?: Event }).event?.type;

  it("🔴 a click is over when it is over", () => {
    let during: string | undefined;
    render(<button onClick={() => (during = now())}>go</button>);
    fireEvent.click(screen.getByText("go"));
    expect(during).toBe("click");
    expect(now()).toBeUndefined();
  });
});
