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

interface PricedDay {
  price: number | null;
  slots: PricedTime[];
}

/** The day's lowest and highest price. Null when a time has none, or there are no times. */
function priceSpan(svc: PricedDay): { min: number; max: number } | null {
  if (svc.slots.length === 0) return null;
  const prices = svc.slots.map((s) =>
    s.targeted ? s.targeted.price : s.price !== undefined ? s.price : svc.price,
  );
  // A time with no price is priced in the shop. A range that skipped it would
  // promise it a figure, so the row says only what it said before.
  const known = prices.filter((p): p is number => p !== null);
  if (known.length !== prices.length) return null;
  return { min: Math.min(...known), max: Math.max(...known) };
}

export function dayPriceLabel(svc: PricedDay): string | null {
  const span = priceSpan(svc);
  if (!span) return svc.price === null ? null : formatPrice(svc.price);
  return span.min === span.max ? formatPrice(span.min) : `${formatPrice(span.min)}-${formatPrice(span.max)}`;
}

/**
 * The price to print on an ORDINARY time's button, or null for none.
 *
 * Ordinary times normally carry no price: the row says it. Once the row is a
 * range it no longer does - "$40-$100" over a $60 service names every price
 * but the one most times cost - so then each time says its own.
 */
export function timePriceLabel(svc: PricedDay, time: PricedTime): string | null {
  if (time.targeted) return null; // a special prints its own label and price
  if (time.price !== undefined) return time.price === null ? null : formatPrice(time.price);
  const span = priceSpan(svc);
  return span && span.min !== span.max && svc.price !== null ? formatPrice(svc.price) : null;
}
