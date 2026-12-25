import { addOnTotals, snapshotOf } from "./addOns.js";

/**
 * THE PRICE A CLIENT CAN BE TOLD A VISIT COSTS, in dollars. Null = there isn't
 * one to say.
 *
 * 🔴 NOT JUST `priceAtBooking`. A service left without a price ("priced in the
 * shop") that is booked with a $15 extra stores 15: the extra alone. The
 * booking page hides the total for that visit, and so must anything we send -
 * "Price: $15" reads as the whole bill. A discount code on an unpriced service
 * stores 0 the same way, which would read as free.
 *
 * So for a service with no price of its own, the stored figure only counts
 * when it is MORE than the extras, i.e. a special or a holiday price was
 * charged for the service itself. Compared before any discount came off.
 */
export function clientFacingPrice(booking: {
  priceAtBooking: unknown;
  addOns: unknown;
  service: { price: unknown } | null;
  offerRedemption: { listPriceCents: number } | null;
}): number | null {
  if (booking.priceAtBooking === null) return null;
  const price = Number(booking.priceAtBooking);
  if (booking.service && booking.service.price === null) {
    const before = booking.offerRedemption?.listPriceCents ?? Math.round(price * 100);
    if (before <= addOnTotals(snapshotOf(booking.addOns)).cents) return null;
  }
  return price;
}
