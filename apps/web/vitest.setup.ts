import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// Testing Library does not auto-clean when vitest runs with globals but no
// afterEach hook registered by the framework adapter. Without this, a second
// render of the same component finds two matches and every getBy* throws.
afterEach(() => cleanup());

/**
 * jsdom implements neither `Element.scrollTo` nor `Element.scrollIntoView`, and
 * accessing them throws rather than no-oping. Real components call both for
 * good reasons - `ui/Dialog` resets its body scroll when it swaps pages, and a
 * form moves focus to the field a customer has to fix - so without these stubs
 * the first test to render either dies on a browser API rather than on
 * anything it meant to assert.
 *
 * Stubbed, not mocked: nothing here should assert that a scroll HAPPENED, only
 * that it did not blow up. Scroll position is not a thing jsdom can tell the
 * truth about anyway.
 */
if (typeof Element !== "undefined") {
  Element.prototype.scrollTo ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
}

/**
 * 🔴 A CLICK MUST BE OVER WHEN IT IS OVER. vitest keeps its own copy of
 * `window.event`, and React's development build assigns the click to it, so
 * after the first click in a file it read "click" for good. React ranks an
 * update by `window.event`: from then on anything that finished loading counted
 * as urgent and could reach the screen ahead of the change that asked for it.
 * The booking page showed the 29th's times under the 26th, for a moment, on a
 * slow machine, in tests only.
 *
 * So, as in a browser: an assigned event counts only while the event it was
 * assigned during is still being handled.
 */
const eventSlot = typeof window === "undefined" ? undefined : Object.getOwnPropertyDescriptor(window, "event");
if (eventSlot?.get) {
  const real = eventSlot.get.bind(window) as () => unknown;
  let assigned: { during: unknown; event: unknown } | null = null;
  Object.defineProperty(window, "event", {
    configurable: true,
    enumerable: eventSlot.enumerable,
    get: () => {
      const now = real();
      return now !== undefined && assigned?.during === now ? assigned.event : now;
    },
    set: (event: unknown) => {
      assigned = { during: real(), event };
    },
  });
}
