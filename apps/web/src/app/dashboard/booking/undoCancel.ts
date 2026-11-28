"use client";

import { useSyncExternalStore } from "react";

/**
 * How long a cancel the barber just made can still be taken back from the
 * calendar.
 *
 * It used to be 10 SECONDS, held in the card's own state: long enough to catch
 * a slip, but a barber who cancelled, answered a text and came back found only
 * Remove, and a cancel made from Full details never offered Undo at all. The
 * server takes a restore for 10 minutes after the cancel (RESTORE_WINDOW_MS in
 * booking.dashboard.ts), so the button now lasts nearly that long. It stops a
 * little early because this clock starts when the answer arrives, a moment
 * after the server stamped the cancel. A tap that lands late anyway gets the
 * server's "Too long ago to undo" rather than a silent failure.
 */
export const UNDO_WINDOW_MS = 9.5 * 60 * 1000;

/**
 * Bookings cancelled in THIS session, by id, with when Undo stops.
 *
 * Module scope, not component state, on purpose: the card is remounted when
 * the barber pages to another day and back, and the sheet that cancels from
 * Full details is a different component from the card that shows Undo. Both
 * read and write here. A reload clears it, which is right: "undo" on something
 * from before a reload is not an undo, and Remove is still there.
 */
const offers = new Map<string, number>();
const listeners = new Set<() => void>();

function emit() {
  for (const fn of listeners) fn();
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** A cancel of this booking just succeeded: offer Undo on its card. */
export function offerUndo(id: string, now: number = Date.now()): void {
  offers.set(id, now + UNDO_WINDOW_MS);
  emit();
}

/** The booking was restored, or a restore was refused: stop offering it. */
export function withdrawUndo(id: string): void {
  if (!offers.delete(id)) return;
  emit();
}

/** When Undo stops for this booking, or null when it is not on offer. */
export function useUndoOffer(id: string): number | null {
  return useSyncExternalStore(
    subscribe,
    () => offers.get(id) ?? null,
    () => null,
  );
}

/** The same answer outside React (tests, and anything not rendering). */
export function undoOfferedUntil(id: string): number | null {
  return offers.get(id) ?? null;
}

/** Tests only: forget every offer. */
export function resetUndoOffers(): void {
  offers.clear();
  emit();
}
