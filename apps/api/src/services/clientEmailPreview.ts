import { serviceNounForShop, zonedWallTimeToUtc } from "@chairback/config";
import type { ClientEmailKind } from "@chairback/config/clientEmails";
import { prisma } from "@chairback/db";
import { PUBLIC_SERVICE } from "../engines/serviceVisibility.js";
import { wrapEmailHtml } from "../messaging/email.js";
import {
  buildAppointmentConfirmationEmail,
  buildAppointmentReminderEmail,
  buildSyncedVisitReminderEmail,
  type EmailPrice,
} from "../messaging/templates.js";
import { appointmentWalletEnabled } from "../wallet/appointmentPass.js";

/**
 * THE EMAIL AN OWNER IS ABOUT TO CHANGE, as a client would get it: the wording
 * being typed, the shop's own address and note, one of its real services at
 * its real price, and a made-up client. Rendered by the same builders as the
 * emails we send, inside the same document shell. Reads only; sends nothing.
 *
 * The made-up booking has no appointment behind it, so its links go nowhere -
 * the settings card shows it with taps turned off.
 */
export async function previewClientEmail(
  shopId: string,
  input: { kind: ClientEmailKind; subject?: string | null; message?: string | null; showPrice: boolean },
  now: Date = new Date(),
): Promise<{ subject: string; html: string }> {
  const [shop, services, staff] = await Promise.all([
    prisma.shop.findUniqueOrThrow({
      where: { id: shopId },
      select: {
        name: true,
        timezone: true,
        bookingMode: true,
        industry: true,
        serviceNoun: true,
        clientNote: true,
        addressStreet: true,
        addressCity: true,
        addressRegion: true,
        addressPostal: true,
      },
    }),
    prisma.service.findMany({
      where: { shopId, ...PUBLIC_SERVICE },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      select: { name: true, price: true },
    }),
    prisma.staff.findFirst({
      where: { shopId, active: true },
      orderBy: { createdAt: "asc" },
      select: { name: true },
    }),
  ]);

  // A priced service first, so the price line has something true to show.
  const service = services.find((s) => s.price !== null) ?? services[0] ?? null;
  const noun = serviceNounForShop(shop);
  const price: EmailPrice | null =
    input.showPrice && service?.price != null
      ? { totalCents: Math.round(Number(service.price) * 100) }
      : null;

  const common = {
    firstName: "Jordan",
    shopName: shop.name,
    serviceName: service?.name ?? noun.charAt(0).toUpperCase() + noun.slice(1),
    startsAt: tomorrowAt2pm(now, shop.timezone),
    timezone: shop.timezone,
    staffName: staff?.name ?? null,
    manageToken: "preview",
    address: shop,
    clientNote: shop.clientNote,
    price,
    wording: { subject: input.subject, message: input.message },
  };
  const email =
    input.kind === "reminder"
      ? shop.bookingMode === "native"
        ? buildAppointmentReminderEmail(common)
        : // Bookings that live in Acuity or Square get the shorter reminder: the
          // service and the time, with no address, note or price to promise.
          buildSyncedVisitReminderEmail(common)
      : buildAppointmentConfirmationEmail({ ...common, walletPassAvailable: appointmentWalletEnabled() });
  return { subject: email.subject, html: wrapEmailHtml(email.html, email.subject) };
}

/** Tomorrow, 2:00 PM on the shop's clock. */
function tomorrowAt2pm(now: Date, timezone: string): Date {
  const [y, m, d] = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })
    .format(now)
    .split("-")
    .map(Number) as [number, number, number];
  return zonedWallTimeToUtc(y, m - 1, d + 1, 14 * 60, timezone);
}
