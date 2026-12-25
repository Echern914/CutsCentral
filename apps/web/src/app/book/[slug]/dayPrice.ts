import { formatPrice } from "@/lib/serviceFields";

/**
 * The price on a service's row in the day view: what THIS DAY'S TIMES cost.
 *
 * The row used to print the day's menu price and nothing else, while a special
 * carries its own price on its button. A barber who made a whole Friday special
 * had a row reading "$60" over five buttons reading "$100", and asked for the
 * two to match "to eliminate confusion". Booking always charged the button's
 * price, so the row was the wrong one.
 *
 * Every time the same price: that price. Several: "$60-$100", lowest first,
 * the same shape the service menu uses. Read from the times on screen, so with
 * one person chosen it is that person's times that count.
 *
 * Pure (no React) so the rule is tested on its own.
 */

interface PricedTime {
  /** Only sent when a time-of-day window makes it differ from the day's price. */
  price?: number | null;
  /** A barber-published special, always at its own price. */
  targeted?: { price: number };
}

export function dayPriceLabel(svc: { price: number | null; slots: PricedTime[] }): string | null {
  const menu = svc.price === null ? null : formatPrice(svc.price);
  if (svc.slots.length === 0) return menu;
  const prices = svc.slots.map((s) =>
    s.targeted ? s.targeted.price : s.price !== undefined ? s.price : svc.price,
  );
  // A time with no price is priced in the shop. A range that skipped it would
  // promise it a figure, so the row says only what it said before.
  const known = prices.filter((p): p is number => p !== null);
  if (known.length !== prices.length) return menu;
  const min = Math.min(...known);
  const max = Math.max(...known);
  return min === max ? formatPrice(min) : `${formatPrice(min)}-${formatPrice(max)}`;
}
