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
 * So the stored figure only counts when it is MORE than the extras, i.e.
 * something was charged for the service itself. Compared before any discount
 * came off. Not decided by the service having no price TODAY: an owner who
 * prices it after the booking was made did not reprice the booking.
 *
 * A service that really is free ($0 on the menu) is the exception: there the
 * extras are the whole bill.
 */
export function clientFacingPrice(booking: {
  priceAtBooking: unknown;
  addOns: unknown;
  service: { price: unknown } | null;
  offerRedemption: { listPriceCents: number; discountCents: number } | null;
}): number | null {
  if (booking.priceAtBooking === null) return null;
  const price = Number(booking.priceAtBooking);
  const menu = booking.service?.price ?? null;
  if (menu !== null && Number(menu) === 0) return price;
  const cents = Math.round(price * 100);
  // The discount record only while it still describes this price: the shop can
  // retype the price or drop an extra afterwards, and the record stays as it was.
  const offer = booking.offerRedemption;
  const before = offer && offer.listPriceCents - offer.discountCents === cents ? offer.listPriceCents : cents;
  return before <= addOnTotals(snapshotOf(booking.addOns)).cents ? null : price;
}
