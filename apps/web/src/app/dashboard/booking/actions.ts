"use server";

import { revalidatePath } from "next/cache";
import type { ClientEmailKind } from "@chairback/config/clientEmails";
import type { BookingModeKey } from "@chairback/config/constants";
import type { ServiceVisibility } from "@chairback/config/serviceVisibility";
import type {
  LateCancelCardOutcome,
  NoShowCardOutcome,
  NoShowChargeResult,
} from "@chairback/config/shopPolicy";
import { apiGet, apiSend, type ApiResult } from "@/lib/api";
import { apiAnswered } from "@/lib/apiAnswered";
import { refusedOnlyNewKeys } from "@/lib/apiCompat";
import type { AgendaResponse } from "./page";

type Result = { ok: boolean; error?: string };

/**
 * Load the normalized agenda for a date range (the month calendar calls this
 * when the barber pages to a different month). from/to are ISO instants.
 */
export async function getAgendaAction(
  from: string,
  to: string,
): Promise<{ ok: boolean; data?: AgendaResponse; error?: string }> {
  const res = await apiGet<AgendaResponse>(
    `/api/booking/agenda?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
  );
  if (!res.ok || !res.data) return { ok: false, error: res.error ?? "failed" };
  return { ok: true, data: res.data };
}

export interface RecurringBlockRow {
  id: string;
  weekday: number;
  startMin: number;
  endMin: number;
  reason: string | null;
}
export interface AvailabilityData {
  rules: { id: string; weekday: number; startMin: number; endMin: number }[];
  recurringBlocks: RecurringBlockRow[];
  exceptions: {
    id: string;
    startsAt: string;
    endsAt: string;
    isBlock: boolean;
    reason: string | null;
  }[];
  /**
   * Weekdays (0=Sun) on which not one of this person's services is offered.
   * Turning such a day on here changes nothing a customer can see — the
   * service's own hours veto it — so the editor says so instead of letting the
   * barber believe a ticked box is enough.
   */
  weekdaysWithNoService?: number[];
}

/** Load a staff member's weekly availability + upcoming exceptions. */
export async function getAvailabilityAction(
  staffId: string,
): Promise<{ ok: boolean; data?: AvailabilityData; error?: string }> {
  const res = await apiGet<AvailabilityData>(
    `/api/booking/staff/${staffId}/availability`,
  );
  if (!res.ok || !res.data) return { ok: false, error: res.error ?? "failed" };
  return { ok: true, data: res.data };
}

function done(res: { ok: boolean; error?: string }): Result {
  if (res.ok) revalidatePath("/dashboard/booking");
  return res.ok ? { ok: true } : { ok: false, error: res.error ?? "failed" };
}

//  Booking mode + bounds (patches the shop)

export async function saveBookingSettingsAction(input: {
  bookingMode: BookingModeKey;
  bookingUrl?: string;
  /** Minimum notice in minutes - sent when the API answered it. */
  bookingLeadMinutes?: number;
  /** Legacy whole hours - sent only to an older API that answers hours alone. */
  bookingLeadHours?: number;
  bookingMaxDays: number;
  bookingBufferMin: number;
  /** Sent only when the API answered it (an older API refuses an unknown field). */
  rescheduleCutoffHours?: number;
  /** Each sent only when the API answered it (config/customerChangeRules.ts). */
  customerCanReschedule?: boolean;
  customerCanCancel?: boolean;
  cancelCutoffHours?: number;
  slotOpenedTextsEnabled?: boolean;
  requireBookingApproval?: boolean;
  approveNewClients?: boolean;
  bookingGroupsFirst?: boolean;
  pushReminder24hEnabled?: boolean;
  pushReminder2hEnabled?: boolean;
}): Promise<Result> {
  return done(await apiSend("PATCH", "/api/shops/me", input));
}

/** The shop's time zone (Booking → Settings). The API refuses a zone that isn't real. */
export async function saveShopTimezoneAction(timezone: string): Promise<Result> {
  return done(await apiSend("PATCH", "/api/shops/me", { timezone }));
}

//  The shop's booking policies + checklist ("Before you book")

/**
 * Save the policy text and the checklist customers must tick. Blank text and
 * no lines turns it off. Limits: config/bookingPolicy.ts - the API refuses
 * anything longer rather than cutting a sentence in half.
 */
export async function saveBookingPolicyAction(input: {
  bookingPolicyText: string | null;
  bookingPolicyChecklist: string[];
}): Promise<Result> {
  return done(await apiSend("PATCH", "/api/shops/me", input));
}

/**
 * Save the note every confirmation carries ("Please arrive 10 minutes
 * early"). null clears it. Limit: config/clientNote.ts - the API refuses a
 * longer one rather than cutting it.
 */
export async function saveClientNoteAction(clientNote: string | null): Promise<Result> {
  return done(await apiSend("PATCH", "/api/shops/me", { clientNote }));
}

/** The shop's own words on the emails clients get (config/clientEmails.ts). null = ours. */
export interface ClientEmailSettings {
  confirmEmailSubject: string | null;
  confirmEmailMessage: string | null;
  reminderEmailSubject: string | null;
  reminderEmailMessage: string | null;
  emailShowPrice: boolean;
}

/** Only what changed: a field that isn't sent stays as it is on the shop. */
export async function saveClientEmailsAction(input: Partial<ClientEmailSettings>): Promise<Result> {
  return done(await apiSend("PATCH", "/api/shops/me", input));
}

/** The email as a client would get it, with this wording. Saves and sends nothing. null = failed. */
export async function previewClientEmailAction(input: {
  kind: ClientEmailKind;
  subject: string | null;
  message: string | null;
  showPrice: boolean;
}): Promise<{ subject: string; html: string } | null> {
  const res = await apiSend<{ subject: string; html: string }>("POST", "/api/shops/me/email-preview", input);
  return res.ok && res.data ? res.data : null;
}

/** "Fill cancellations automatically" - this one field, nothing else. Owner/manager (the API refuses a barber seat). */
export async function saveAutoFillAction(autoFillEnabled: boolean): Promise<Result> {
  return done(await apiSend("PATCH", "/api/shops/me", { autoFillEnabled }));
}

//  Staff

export async function createStaffAction(input: {
  name: string;
  bio?: string;
  imageUrl?: string;
}): Promise<Result> {
  return done(await apiSend("POST", "/api/booking/staff", input));
}

export async function updateStaffAction(
  id: string,
  input: { name?: string; bio?: string; imageUrl?: string; active?: boolean },
): Promise<Result> {
  return done(await apiSend("PATCH", `/api/booking/staff/${id}`, input));
}

export async function deleteStaffAction(id: string): Promise<Result> {
  return done(await apiSend("DELETE", `/api/booking/staff/${id}`));
}

//  Services

// Per-weekday available-hours restriction ({ "1": [{ s, e }] } minutes from
// shop-local midnight). Weekday absent = unrestricted; [] = closed that day.
type ServiceHoursWindows = Record<string, { s: number; e: number }[]>;

// Time-of-day price/duration window ([{s,e,price?,durationMin?}] in shop-local
// minutes, e exclusive, every day) - "after 9 PM this runs $65 and takes 20
// min". Layered over the per-weekday overrides; must not overlap (API 400s).
export type ServiceTimeWindow = {
  s: number;
  e: number;
  price?: number | null;
  durationMin?: number | null;
};

/**
 * The rows a barber kept from a pasted menu, saved together (API
 * engines/serviceBulkCreate.ts). A name already on the menu comes back in
 * `skipped`; a lost answer is "no answer", never "nothing saved".
 */
export async function createServicesBulkAction(
  services: { name: string; durationMin: number; price: number | null; description?: string }[],
): Promise<{ ok: true; created: number; skipped: string[] } | { ok: false; answered: boolean }> {
  const res = await apiSend<{ created: number; skipped: string[] }>("POST", "/api/booking/services/bulk", { services });
  revalidatePath("/dashboard/booking");
  if (res.ok && res.data) return { ok: true, created: res.data.created, skipped: res.data.skipped };
  return { ok: false, answered: apiAnswered(res.status) };
}

export async function createServiceAction(input: {
  name: string;
  description?: string;
  imageUrl?: string;
  durationMin: number;
  durationOverrides?: Record<string, number>;
  dailyLimits?: Record<string, number>;
  hoursWindows?: ServiceHoursWindows;
  timeOverrides?: ServiceTimeWindow[];
  price?: number | null;
  priceOverrides?: Record<string, number>;
  dateOverrides?: Record<string, number>;
  color?: string | null;
  // Display-only daily slot target for the calendar day gauge. NOT a cap, and
  // only used while the service is ungrouped (a grouped one uses its group's).
  dailyTarget?: number | null;
  offeredByAll?: boolean;
  staffIds?: string[];
  visibility?: ServiceVisibility;
}): Promise<Result> {
  return done(await apiSend("POST", "/api/booking/services", input));
}

export async function updateServiceAction(
  id: string,
  input: {
    name?: string;
    description?: string;
    imageUrl?: string;
    durationMin?: number;
    durationOverrides?: Record<string, number>;
  dailyLimits?: Record<string, number>;
    hoursWindows?: ServiceHoursWindows;
    timeOverrides?: ServiceTimeWindow[];
    price?: number | null;
    priceOverrides?: Record<string, number>;
    dateOverrides?: Record<string, number>;
    active?: boolean;
    /** The eye: "hidden" = only the barber books it (config/serviceVisibility.ts). */
    visibility?: ServiceVisibility;
    color?: string | null;
    dailyTarget?: number | null;
    offeredByAll?: boolean;
    staffIds?: string[];
  },
): Promise<Result & { field?: string }> {
  const res = await apiSend("PATCH", `/api/booking/services/${id}`, input);
  // A refused value names the setting it was in (the first issue's top-level
  // key, e.g. "timeOverrides"), so the edit sheet can say WHICH part to fix
  // instead of a bare "Couldn't save".
  const field = !res.ok && res.issues?.length ? String(res.issues[0]!.path[0] ?? "") || undefined : undefined;
  return { ...done(res), ...(field ? { field } : {}) };
}

/** Service.dateHours as stored: a shop-local date to that service's hours on it. */
export type ServiceDateHours = Record<string, { w: { s: number; e: number }[]; staff: string[]; n?: string }>;

/**
 * "On these days, this service is open these hours" - several dates in one
 * save. The server merges them into the service's dated hours (it is never
 * sent the whole map), and answers with the map and the per-date prices as
 * they now stand, so the sheet can show the result without waiting for the
 * page to refetch.
 *   hours: [{s,e}] the hours those dates · [] not offered · null back to usual
 *   staffIds: who it applies to ([] = everyone who offers the service)
 *   price: a price for those dates · null clears it · absent leaves it alone
 *   name: what the shop calls the change · "" takes it off · absent keeps it
 */
export async function setServiceDateHoursAction(
  id: string,
  input: {
    dates: string[];
    hours: { s: number; e: number }[] | null;
    staffIds?: string[];
    price?: number | null;
    name?: string;
  },
): Promise<Result & { dateHours?: ServiceDateHours; dateOverrides?: Record<string, number> }> {
  const res = await apiSend<{ dateHours: ServiceDateHours; dateOverrides: Record<string, number> }>(
    "PUT",
    `/api/booking/services/${id}/date-hours`,
    input,
  );
  const outcome = done(res);
  return res.ok && res.data
    ? { ...outcome, dateHours: res.data.dateHours, dateOverrides: res.data.dateOverrides }
    : outcome;
}

/**
 * Name a change that is already there ("Thanksgiving week"), or take its name
 * off with "". Hours, staff and prices are not sent and not touched. Answers
 * with the service's dated hours as they now stand.
 */
export async function nameServiceDatesAction(
  id: string,
  input: { dates: string[]; name: string },
): Promise<Result & { dateHours?: ServiceDateHours }> {
  const res = await apiSend<{ dateHours: ServiceDateHours }>(
    "PUT",
    `/api/booking/services/${id}/date-hours/name`,
    input,
  );
  const outcome = done(res);
  return res.ok && res.data ? { ...outcome, dateHours: res.data.dateHours } : outcome;
}

export async function deleteServiceAction(id: string): Promise<Result> {
  return done(await apiSend("DELETE", `/api/booking/services/${id}`));
}

/**
 * Save the whole menu order at once: `ids` is every active service, top to
 * bottom. The API writes all of it or none of it and answers with the order it
 * now holds - `ids` on success is THAT order, not the one we sent, so the list
 * only ever shows what was actually saved.
 */
export async function reorderServicesAction(
  ids: string[],
): Promise<Result & { ids?: string[] }> {
  const res = await apiSend<{ services: { id: string; sortOrder: number }[] }>(
    "PUT",
    "/api/booking/services/order",
    { ids },
  );
  if (!res.ok || !res.data) return { ok: false, error: res.error ?? "failed" };
  revalidatePath("/dashboard/booking");
  return { ok: true, ids: res.data.services.map((s) => s.id) };
}

//  Service groups

// A group bundles several services under ONE shared set of booking limits.
// maxPerDay = total bookings/shop-local-day across all members; maxConcurrent =
// overlapping bookings at once across the group. Either cap null = no limit.
// serviceIds = the group's current membership. Hours are NOT here - they belong
// to the service (Services -> Edit); the API rejects hoursWindows on a group.
export interface ServiceGroupInput {
  name: string;
  maxPerDay?: number | null;
  maxConcurrent?: number | null;
  // Display-only daily slot target for the calendar day gauge ("Haircuts 10/12").
  // NOT a cap - booking past it is allowed and just reads 13/12.
  dailyTarget?: number | null;
  serviceIds?: string[];
  active?: boolean;
  sortOrder?: number;
}

export async function createServiceGroupAction(
  input: ServiceGroupInput,
): Promise<Result> {
  return done(await apiSend("POST", "/api/booking/groups", input));
}

export async function updateServiceGroupAction(
  id: string,
  input: Partial<ServiceGroupInput>,
): Promise<Result> {
  return done(await apiSend("PATCH", `/api/booking/groups/${id}`, input));
}

export async function deleteServiceGroupAction(id: string): Promise<Result> {
  return done(await apiSend("DELETE", `/api/booking/groups/${id}`));
}

//  Availability

export async function saveAvailabilityAction(
  staffId: string,
  rules: { weekday: number; startMin: number; endMin: number }[],
  recurringBlocks: {
    weekday: number;
    startMin: number;
    endMin: number;
    reason?: string;
  }[] = [],
): Promise<Result> {
  return done(
    await apiSend("PUT", `/api/booking/staff/${staffId}/availability`, {
      rules,
      recurringBlocks,
    }),
  );
}

//  Connect / disconnect booking platforms

/** Disconnect Acuity: tears down webhooks + deletes the stored token. Visits kept. */
export async function disconnectAcuityAction(): Promise<Result> {
  return done(await apiSend("POST", "/api/acuity/oauth/disconnect"));
}

/** Disconnect Square: deletes the stored token. Visits kept. */
export async function disconnectSquareAction(): Promise<Result> {
  return done(await apiSend("POST", "/api/square/oauth/disconnect"));
}

//  Acuity calendar mapping (which Acuity calendar is which chair)

export interface AcuityCalendarOption {
  id: string;
  name: string | null;
  /** Another chair already owns this calendar - one calendar, one chair. */
  takenByStaffId: string | null;
}
export interface AcuityStaffMapping {
  id: string;
  name: string;
  active: boolean;
  bookable: boolean;
  calendarId: string | null;
  calendarName: string | null;
  /**
   * Other calendars this SAME chair is sold on - only for Acuity accounts that
   * split one barber across several service-named calendars. One booking
   * blocks every one of them.
   */
  extraCalendarIds: string[];
  /** null = fine. "unmapped" | "stale" | "invalid" | "extra_invalid". */
  problem: string | null;
}
export interface AcuityMappingData {
  mode: "OFF" | "OBSERVE" | "ENFORCE";
  bookingMode: string;
  ready: boolean;
  preselectCalendarId: string | null;
  /** Connection generation this snapshot was taken against; echoed on save. */
  connectedAt: string | null;
  calendars: AcuityCalendarOption[];
  staff: AcuityStaffMapping[];
}

/** Live calendars + current per-chair mapping + enforcement readiness. */
export async function getAcuityMappingAction(): Promise<{
  ok: boolean;
  data?: AcuityMappingData;
  error?: string;
}> {
  const res = await apiGet<AcuityMappingData>("/api/booking/acuity/calendars");
  if (!res.ok || !res.data) return { ok: false, error: res.error ?? "failed" };
  return { ok: true, data: res.data };
}

/** Point one chair at one Acuity calendar (null clears it). */
export async function setStaffAcuityCalendarAction(
  staffId: string,
  calendarId: string | null,
  connectedAt: string | null,
): Promise<Result> {
  const res = await apiSend(
    "PUT",
    `/api/booking/staff/${encodeURIComponent(staffId)}/acuity-calendar`,
    { calendarId, connectedAt },
  );
  revalidatePath("/dashboard/booking");
  return done(res);
}

/**
 * The OTHER calendars this one chair is sold on (empty clears them).
 *
 * Only accounts that run one barber across several service-named calendars
 * need this: an Acuity block is calendar-scoped, so blocking the primary alone
 * leaves the same hour bookable on every other one.
 */
export async function setStaffAcuityExtraCalendarsAction(
  staffId: string,
  calendarIds: string[],
  connectedAt: string | null,
): Promise<Result> {
  const res = await apiSend(
    "PUT",
    `/api/booking/staff/${encodeURIComponent(staffId)}/acuity-extra-calendars`,
    { calendarIds, connectedAt },
  );
  revalidatePath("/dashboard/booking");
  return done(res);
}

//  Import services from Acuity

export interface AcuityImportRow {
  acuityId: string;
  name: string;
  durationMin: number | null;
  price: number | null;
  category: string | null;
  /** "new" is added; every other status is left out, for the reason it names. */
  status: "new" | "exists" | "duplicate" | "inactive" | "private" | "class" | "bad_length";
}
export interface AcuityImportPreview {
  rows: AcuityImportRow[];
  /** Acuity categories that would become new service groups. */
  newGroups: string[];
}

/** What an import would add. Reads Acuity; changes nothing. */
export async function previewAcuityServiceImportAction(): Promise<{
  ok: boolean;
  data?: AcuityImportPreview;
  error?: string;
}> {
  const res = await apiGet<AcuityImportPreview>("/api/booking/acuity/service-import");
  if (!res.ok || !res.data) return { ok: false, error: res.error ?? "failed" };
  return { ok: true, data: res.data };
}

/** Add the previewed services (by Acuity id) that are still missing. */
export async function importAcuityServicesAction(acuityIds: string[]): Promise<{
  ok: boolean;
  created?: number;
  error?: string;
}> {
  const res = await apiSend<{ created: number; groupsCreated: number }>(
    "POST",
    "/api/booking/acuity/service-import",
    { acuityIds },
  );
  if (!res.ok || !res.data) return { ok: false, error: res.error ?? "failed" };
  revalidatePath("/dashboard/booking");
  return { ok: true, created: res.data.created };
}

//  New Appointment (barber-side) + Block Off Time (native booking)

export interface DashSlot {
  startsAt: string;
  endsAt: string;
}

/**
 * One of the barber's own targeted slots (a "special"), offered in his New
 * appointment picker. Its length and price are its OWN, not the service's -
 * which is why it is a separate list rather than more chips in the grid.
 */
export interface DashSpecial {
  id: string;
  startsAt: string;
  endsAt: string;
  durationMin: number;
  price: number;
  label: string | null;
}

/**
 * A special as the day-wide list offers it: whose it is, and the services it
 * can be booked as - already narrowed server-side to active services that
 * barber offers, in menu order, so the first is a safe default.
 */
export interface DaySpecial extends DashSpecial {
  staffId: string;
  serviceIds: string[];
}

/**
 * Every open special in a window, across ALL services - so the barber sees
 * the day's specials before picking a service, and tapping one picks it.
 * `staffId` null = every barber's.
 */
export async function getDaySpecialsAction(
  staffId: string | null,
  from: string,
  to: string,
): Promise<{ ok: boolean; specials?: DaySpecial[]; error?: string }> {
  const qs = new URLSearchParams({ from, to, ...(staffId ? { staffId } : {}) }).toString();
  const res = await apiGet<{ timezone: string; specials: DaySpecial[] }>(
    `/api/booking/specials?${qs}`,
  );
  if (!res.ok || !res.data) return { ok: false, error: res.error ?? "failed" };
  return { ok: true, specials: res.data.specials };
}

/**
 * Open slots for a (staff, service) over a range - powers the Time picker -
 * plus the barber's specials under that service. Older API responses carry no
 * `targetedSlots`, which reads as none.
 *
 * `addOnIds`: the add-ons ticked in the form. Only times long enough for the
 * service PLUS them come back - the API works out their minutes itself, by the
 * same rule the booking is checked against, so no length is ever sent.
 */
export async function getDashSlotsAction(
  staffId: string,
  serviceId: string,
  from: string,
  to: string,
  addOnIds: string[] = [],
  /** New appointment's `- 1 +`: only times the whole run fits from. */
  run?: number,
): Promise<{
  ok: boolean;
  slots?: DashSlot[];
  specials?: DashSpecial[];
  timezone?: string;
  error?: string;
}> {
  const qs = new URLSearchParams({
    staffId,
    serviceId,
    from,
    to,
    ...(addOnIds.length > 0 ? { addOnIds: addOnIds.join(",") } : {}),
    ...(run ? { run: String(run) } : {}),
  }).toString();
  const res = await apiGet<{
    timezone: string;
    slots: DashSlot[];
    targetedSlots?: DashSpecial[];
  }>(`/api/booking/slots?${qs}`);
  if (!res.ok || !res.data) return { ok: false, error: res.error ?? "failed" };
  return {
    ok: true,
    slots: res.data.slots,
    specials: res.data.targetedSlots ?? [],
    timezone: res.data.timezone,
  };
}

export interface ClientOption {
  id: string;
  /**
   * The COMBINED display name ("Jordan D.") - which is what GET
   * /api/dashboard/clients actually sends. This interface originally declared
   * firstName/lastName, fields that endpoint has never returned in the life of
   * the platform, so every picker row rendered its fallback: a bare phone
   * number, or the literal word "Client". The search itself always worked -
   * typing a name found the right rows - they just came back nameless, which
   * reads as "names don't come up". (Only the client DETAIL endpoint sends
   * first/last; the list deliberately sends the display shape.)
   */
  name: string | null;
  phone: string | null;
}

/** Search the shop's clients for the Client picker (reuses the clients list). */
export async function searchClientsAction(
  q: string,
): Promise<{ ok: boolean; clients?: ClientOption[]; error?: string }> {
  const res = await apiGet<{ clients: ClientOption[] }>(
    `/api/dashboard/clients?q=${encodeURIComponent(q)}`,
  );
  if (!res.ok || !res.data) return { ok: false, error: res.error ?? "failed" };
  return { ok: true, clients: res.data.clients };
}

export interface CreateApptInput {
  staffId: string;
  serviceId: string;
  startsAt: string;
  /** An offer code checked against this visit (apps/api engines/offers.ts). */
  offerCode?: string;
  /**
   * Email the client their confirmation (+ a push if they use the app) AND
   * wait to say whether it went (`clientConfirmation`). Only from "Didn't
   * finish booking", whose row must say whether the client heard.
   */
  confirmClient?: true;
  /**
   * Every other booking tells the client by itself (email + app push, only
   * for a time still to come). `false` = the barber unticked "Send them a
   * confirmation"; leave it out to send.
   */
  notifyClient?: false;
  clientId?: string;
  firstName?: string;
  lastName?: string;
  phone?: string;
  email?: string;
  note?: string;
  customTime?: boolean;
  /**
   * The barber's own price for a Custom time booking (his after-hours rate).
   * Replaces the service's price for this visit; add-ons still add. The API
   * refuses it on anything but a single Custom time booking.
   */
  price?: number;
  /**
   * Answers a refusal: the `confirmation` digest the API sent with an
   * `external_block` 409, replayed after the barber chose to go ahead. It
   * authorises the exact blocks that refusal named - if the conflict has
   * changed since, the API refuses again with the new one. Every confirmed
   * override is recorded server-side.
   */
  externalBlockConfirmation?: string;
  /**
   * "Book anyway": book over the bookings / visits / own specials a previous
   * `slot_taken` (code OVERLAP) named - its `confirmation`, replayed after the
   * barber answered yes to its question. Bound to exactly those rows; anything
   * new in the way is asked about again. Never covers a customer's live hold.
   */
  overlapConfirmation?: string;
  /**
   * Booking someone off the waitlist: the entry flips to BOOKED and takes
   * bookedAppointmentId INSIDE the same transaction that creates the
   * appointment, so a half-linked state cannot exist.
   */
  waitlistEntryId?: string;
  /**
   * The add-ons ticked for this visit. The API adds their minutes and price
   * and snapshots them onto the booking - and refuses (`invalid_add_on`) any
   * it will not carry, rather than booking without it. Never sent with a
   * special or a repeating series.
   */
  addOnIds?: string[];
  /**
   * Booking INTO one of the barber's specials. The server claims the slot in
   * the same transaction (as the website does) and books it at the special's
   * own length and price. Never combined with `recurrence`.
   */
  targetedSlotId?: string;
  // "Repeats every N weeks" — exactly one of count / until. Server generates the
  // occurrences and returns a series summary (booked + any skipped dates).
  recurrence?: {
    interval: number;
    count?: number;
    until?: string; // ISO
  };
  /**
   * One per submission, sent again unchanged when the form retries it: the
   * API hands back the booking the first copy made instead of a second one.
   * Single bookings only.
   */
  operationId?: string;
}

export interface SeriesSummary {
  id: string;
  booked: number;
  skipped: { startsAt: string; reason: string }[];
}

/** A booking as SAVED - what a retried request's id already made. */
export interface SavedBooking {
  id: string;
  startsAt: string;
  endsAt: string;
}

function readSavedBooking(raw: unknown): SavedBooking | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const b = raw as Record<string, unknown>;
  return typeof b.id === "string" && typeof b.startsAt === "string" && typeof b.endsAt === "string"
    ? { id: b.id, startsAt: b.startsAt, endsAt: b.endsAt }
    : undefined;
}

export type CreateApptResult = Result & {
  /** The new booking (a series: its first visit). */
  id?: string;
  /** The booking's SAVED times - what to say and where to go, never the form's. */
  startsAt?: string;
  endsAt?: string;
  /** A retry the API recognised: the booking an earlier copy already made. */
  replayed?: boolean;
  /**
   * operation_mismatch / operation_in_progress: the booking this submission's
   * id already made, as saved (the retry asked for something else, or that
   * booking's calendar protection has not settled yet).
   */
  booked?: SavedBooking;
  /**
   * False when the outcome is UNKNOWN - no answer at all, or a 5xx (a gateway
   * error can arrive after the API booked it). Retry the same submission.
   */
  answered?: boolean;
  series?: SeriesSummary;
  /** For `external_block`: the block, in words, in the shop's zone. */
  reason?: string;
  /** For `external_block` / OVERLAP: what to send back to confirm THAT conflict. */
  confirmation?: string;
  /**
   * The API's classification - `OVERLAP` marks a confirmable slot_taken,
   * `HELD` a customer's live hold (never confirmable).
   */
  code?: string;
  /** For OVERLAP: what the time sits on, one line each, in the shop's zone. */
  conflicts?: string[];
  /** For OVERLAP: only the turnover buffer is in the way, so no Double-booked tag. */
  bufferOnly?: boolean;
  /**
   * For OVERLAP: the one-line question "Book anyway" asks before it books
   * ("This overlaps Marcus R. at 10:00 AM. Book it anyway?"), server-worded.
   */
  message?: string;
  /** True when this booking was made over a conflict ("Book anyway"). */
  forced?: boolean;
  /** For a forced booking: the Acuity block outcome (active | unknown | failed | skipped). */
  mirror?: string;
  /**
   * Booked with `confirmClient`: "email" when ChairBack is emailing the client
   * their confirmation, "none" when it can't (no email on file, email off).
   */
  clientConfirmation?: "email" | "none";
  /** A back-to-back run: how many were booked. `id` is the first, `endsAt` the end of the last. */
  run?: { count: number };
};

export async function createAppointmentAction(
  input: CreateApptInput,
): Promise<CreateApptResult> {
  type Created = {
    id?: string | null;
    startsAt?: string;
    endsAt?: string;
    replayed?: boolean;
    series?: SeriesSummary;
    forced?: boolean;
    mirror?: string;
    clientConfirmation?: "email" | "none";
  };
  let res = await apiSend<Created>("POST", "/api/booking/appointments", input);
  // An API from before operationId / notifyClient (mid-deploy) refused them
  // and booked nothing: book the way this screen used to (lib/apiCompat.ts).
  // Such an API never told the client anyway, so dropping notifyClient: false
  // keeps exactly what the barber asked for.
  if (
    (input.operationId || input.notifyClient === false) &&
    refusedOnlyNewKeys(res, ["operationId", "notifyClient"])
  ) {
    const { operationId: _dropped, notifyClient: _old, ...legacy } = input;
    res = await apiSend<Created>("POST", "/api/booking/appointments", legacy);
  }
  if (res.ok) revalidatePath("/dashboard/booking");
  if (!res.ok) {
    const booked = readSavedBooking(res.booked);
    return {
      ok: false,
      // A gateway 502/504 (or any 5xx) can follow a booking the API already
      // committed: unknown, not refused (lib/apiAnswered.ts).
      answered: apiAnswered(res.status),
      error: res.error ?? "failed",
      ...(booked ? { booked } : {}),
      ...(res.reason ? { reason: res.reason } : {}),
      ...(res.confirmation ? { confirmation: res.confirmation } : {}),
      ...(res.code ? { code: res.code } : {}),
      ...(res.conflicts ? { conflicts: res.conflicts } : {}),
      ...(res.bufferOnly ? { bufferOnly: true } : {}),
      ...(res.message ? { message: res.message } : {}),
    };
  }
  return {
    ok: true,
    answered: true,
    ...(res.data?.id ? { id: res.data.id } : {}),
    ...(res.data?.startsAt ? { startsAt: res.data.startsAt } : {}),
    ...(res.data?.endsAt ? { endsAt: res.data.endsAt } : {}),
    ...(res.data?.replayed ? { replayed: true } : {}),
    series: res.data?.series,
    ...(res.data?.forced ? { forced: true, mirror: res.data.mirror } : {}),
    ...(res.data?.clientConfirmation ? { clientConfirmation: res.data.clientConfirmation } : {}),
  };
}

/**
 * New appointment's `- 1 +`: this many of one service, back to back, booked as
 * one. All of them land or none do. Answers as a single booking does, so the
 * form handles a refusal the same way.
 */
export async function createAppointmentRunAction(input: {
  staffId: string;
  serviceId: string;
  startsAt: string;
  count: number;
  clientId?: string;
  firstName?: string;
  phone?: string;
  email?: string;
  note?: string;
  notifyClient?: false;
  customTime?: boolean;
  externalBlockConfirmation?: string;
  overlapConfirmation?: string;
  operationId: string;
}): Promise<CreateApptResult> {
  const res = await apiSend<{
    id?: string;
    startsAt?: string;
    endsAt?: string;
    replayed?: boolean;
    forced?: boolean;
    mirror?: string;
    run?: { count: number };
  }>("POST", "/api/booking/appointments/run", input);
  if (res.ok) revalidatePath("/dashboard/booking");
  if (!res.ok) {
    const booked = readSavedBooking(res.booked);
    return {
      ok: false,
      answered: apiAnswered(res.status),
      error: res.error ?? "failed",
      ...(booked ? { booked } : {}),
      ...(res.reason ? { reason: res.reason } : {}),
      ...(res.confirmation ? { confirmation: res.confirmation } : {}),
      ...(res.code ? { code: res.code } : {}),
      ...(res.conflicts ? { conflicts: res.conflicts } : {}),
      ...(res.bufferOnly ? { bufferOnly: true } : {}),
      ...(res.message ? { message: res.message } : {}),
    };
  }
  return {
    ok: true,
    answered: true,
    ...(res.data?.id ? { id: res.data.id } : {}),
    ...(res.data?.startsAt ? { startsAt: res.data.startsAt } : {}),
    ...(res.data?.endsAt ? { endsAt: res.data.endsAt } : {}),
    ...(res.data?.replayed ? { replayed: true } : {}),
    ...(res.data?.forced ? { forced: true } : {}),
    ...(res.data?.mirror ? { mirror: res.data.mirror } : {}),
    ...(res.data?.run ? { run: res.data.run } : {}),
  };
}

/**
 * A group booking is ONE request: approving or declining any member answers
 * for the whole group, and `party` says how many people that was.
 */
type PartyResult = Result & { party?: number };

function withParty(res: { ok: boolean; error?: string; data: { party?: number } | null }): PartyResult {
  const out = done(res);
  return out.ok && typeof res.data?.party === "number" ? { ...out, party: res.data.party } : out;
}

/** Approve a PENDING request → BOOKED (fires the customer confirmation). */
export async function approveAppointmentAction(id: string): Promise<PartyResult> {
  return withParty(await apiSend<{ party?: number }>("POST", `/api/booking/appointments/${id}/approve`));
}

/** Decline a PENDING request → CANCELED (light flip, no refund/clawback). */
export async function declineAppointmentAction(id: string): Promise<PartyResult> {
  return withParty(await apiSend<{ party?: number }>("POST", `/api/booking/appointments/${id}/decline`));
}

/**
 * Cancel a recurring series by scope. "this"/"future" need the anchor
 * occurrence's appointment id; "all" cancels every still-booked occurrence.
 */
export async function cancelSeriesAction(
  seriesId: string,
  scope: "this" | "future" | "all",
  fromAppointmentId?: string,
): Promise<Result> {
  return done(
    await apiSend("POST", `/api/booking/series/${seriesId}/cancel`, {
      scope,
      ...(fromAppointmentId ? { fromAppointmentId } : {}),
    }),
  );
}

//  "This and future" on a repeat: preview, then apply exactly what was shown

export interface SeriesEditInput {
  fromAppointmentId: string;
  /** startMin = shop-local minutes after midnight. Only what changes is sent. */
  changes: { startMin?: number; serviceId?: string; staffId?: string };
  includeExceptions?: boolean;
  customTime?: boolean;
}

export type SeriesSkipReason =
  | "past"
  | "completed"
  | "cancelled"
  | "not_confirmed"
  | "external"
  | "edited_on_its_own";

export interface SeriesEditVisit {
  id: string;
  from: { startsAt: string; endsAt: string; staffId: string; serviceId: string };
  to: { startsAt: string; endsAt: string; staffId: string; serviceId: string };
  /**
   * What it was booked at and still costs after the change (a new service
   * never re-prices it). Absent from an older API - then nothing is claimed.
   */
  bookedPriceCents?: number | null;
  /** Why this date cannot take the change, already in words. */
  problem?: { code: string; text: string };
}

export interface SeriesEditPreview {
  /** Pins the apply to exactly these rows; handed back, never shown. */
  digest: string;
  alreadyDone: number;
  change: SeriesEditVisit[];
  skipped: { id: string; startsAt: string; reason: SeriesSkipReason }[];
}

export interface SeriesEditApplied {
  alreadyApplied?: boolean;
  /**
   * mirror: active | failed | unknown | skipped | observed, per visit.
   * "unknown" = Acuity has not confirmed it YET (no answer by the time the API
   * answered); never shown as done - see recheckSeriesEditMirrorAction.
   */
  changed: { id: string; startsAt: string; endsAt: string; mirror: string }[];
  skipped: SeriesEditPreview["skipped"];
  clientNotified?: boolean;
}

export async function previewSeriesEditAction(
  seriesId: string,
  input: SeriesEditInput,
): Promise<{ ok: boolean; data?: SeriesEditPreview; error?: string }> {
  const res = await apiSend<SeriesEditPreview>(
    "POST",
    `/api/booking/series/${encodeURIComponent(seriesId)}/edit/preview`,
    input,
  );
  if (!res.ok || !res.data) return { ok: false, error: res.error ?? "failed" };
  return { ok: true, data: res.data };
}

export async function applySeriesEditAction(
  seriesId: string,
  input: SeriesEditInput & { digest: string },
): Promise<{
  ok: boolean;
  data?: SeriesEditApplied;
  error?: string;
  /** On `series_conflict`: the dates again, each with what is in its way. */
  preview?: SeriesEditPreview;
}> {
  const res = await apiSend<SeriesEditApplied>(
    "POST",
    `/api/booking/series/${encodeURIComponent(seriesId)}/edit`,
    input,
  );
  // 🔴 NO revalidatePath HERE. Re-rendering the calendar page from the server
  // moves a visit whose time changed into another hour, which remounts its
  // card and closes the sheet showing this result. The sheet re-reads the
  // agenda itself when he leaves the result (SeriesEditView.tsx).
  if (res.ok && res.data) return { ok: true, data: res.data };
  const body = res.body as Partial<SeriesEditPreview> | undefined;
  return {
    ok: false,
    error: res.error ?? "failed",
    ...(res.error === "series_conflict" && body && Array.isArray(body.change)
      ? { preview: body as SeriesEditPreview }
      : {}),
  };
}

/**
 * Where applied dates stand with Acuity NOW. The apply answers without waiting
 * for a slow Acuity, so a date can come back "unknown" (still confirming); this
 * reads the outcome the API recorded since. A read - nothing is re-sent.
 */
export async function recheckSeriesEditMirrorAction(
  seriesId: string,
  ids: string[],
): Promise<{ ok: boolean; data?: Pick<SeriesEditApplied, "changed">; error?: string }> {
  const res = await apiGet<Pick<SeriesEditApplied, "changed">>(
    `/api/booking/series/${encodeURIComponent(seriesId)}/edit/mirror?ids=${ids.map(encodeURIComponent).join(",")}`,
  );
  if (!res.ok || !res.data || !Array.isArray(res.data.changed)) return { ok: false, error: res.error ?? "failed" };
  return { ok: true, data: res.data };
}

//  Service add-ons

export interface AddOnInput {
  name: string;
  durationMin: number;
  price?: number | null;
  // [] = offered on every service; non-empty = only with those services.
  serviceIds?: string[];
  active?: boolean;
  sortOrder?: number;
}

export async function createAddOnAction(input: AddOnInput): Promise<Result> {
  return done(await apiSend("POST", "/api/booking/addons", input));
}

export async function updateAddOnAction(
  id: string,
  input: Partial<AddOnInput>,
): Promise<Result> {
  return done(await apiSend("PATCH", `/api/booking/addons/${id}`, input));
}

export async function deleteAddOnAction(id: string): Promise<Result> {
  return done(await apiSend("DELETE", `/api/booking/addons/${id}`));
}

/**
 * BOOKING QUESTIONS - what the shop asks a customer before it can do the job.
 *
 * The kind list is the one in the database enum and in packages/config; a test
 * holds all three together (apps/api engines/bookingIntake.test.ts).
 */
export type BookingQuestionKind =
  | "text"
  | "textarea"
  | "address"
  | "select"
  | "phone"
  | "email"
  | "number";

export interface BookingQuestionInput {
  label?: string;
  helpText?: string | null;
  kind?: BookingQuestionKind;
  required?: boolean;
  options?: string[];
  /** [] = asked on every service; non-empty = only those. */
  serviceIds?: string[];
  sortOrder?: number;
  active?: boolean;
}

export async function createBookingQuestionAction(
  input: BookingQuestionInput,
): Promise<Result & { id?: string }> {
  const res = await apiSend<{ id: string }>("POST", "/api/booking/questions", input);
  const out = done(res);
  // The REAL id, so the card can edit or remove what it just added. A made-up
  // one meant Remove deleted nothing while saying "Removed."
  return out.ok ? { ...out, id: res.data?.id } : out;
}

export async function updateBookingQuestionAction(
  id: string,
  input: BookingQuestionInput,
): Promise<Result> {
  return done(await apiSend("PATCH", `/api/booking/questions/${id}`, input));
}

export async function deleteBookingQuestionAction(id: string): Promise<Result> {
  const res = await apiSend<{ ok?: boolean }>("DELETE", `/api/booking/questions/${id}`);
  // The route answers 200 { ok: false } when there was nothing to remove: that
  // is not a removal, and saying "Removed." left a live question on the form.
  if (res.ok && res.data?.ok === false) return { ok: false, error: "not_found" };
  return done(res);
}

/**
 * Add the suggested questions for this shop's business type. Idempotent - a
 * second tap adds nothing - so the button is safe to press again, and returns
 * how many were actually added so the page can say something true.
 */
export async function seedBookingQuestionsAction(): Promise<Result & { added?: number }> {
  const res = await apiSend<{ added: number }>("POST", "/api/booking/questions/seed");
  if (!res.ok) return { ok: false, error: res.error ?? "failed" };
  return { ok: true, added: res.data?.added ?? 0 };
}

/**
 * Block off time. The form sends SHOP-LOCAL day keys and minutes from
 * midnight, never instants: the API resolves every edge in the shop's zone,
 * per day, so a weekly noon block stays at noon across a clock change and a
 * device in another zone cannot block the wrong hours.
 *
 *   day         one day (all day, or fromMin-toMin), optionally repeated
 *               weekly a bounded number of times;
 *   daily       the same hours (or all day) on EACH day of a range - the
 *               time between stays bookable;
 *   continuous  one unbroken absence, from a day+time through a day+time.
 *
 * `toMin` 1440 means "through the end of the day". `requestId` is minted once
 * per Save and re-sent on a retry, so a save whose answer was lost is never
 * written twice. `confirmation` is the digest a previous
 * `appointments_overlap` refusal handed back.
 */
export type BlockWhenInput =
  | {
      kind: "day";
      date: string;
      fromMin?: number;
      toMin?: number;
      repeat?: { weeks: number } | { until: string };
    }
  | { kind: "daily"; fromDate: string; toDate: string; fromMin?: number; toMin?: number }
  | { kind: "continuous"; fromDate: string; fromMin: number; toDate: string; toMin: number };

export interface BlockOffInput {
  staffIds: string[];
  when: BlockWhenInput;
  /**
   * "Selected services": only these are refused over the time; every other
   * service stays bookable. Absent = All services (the whole chair).
   */
  serviceIds?: string[];
  reason?: string;
  requestId: string;
  confirmation?: string;
}

export interface BlockOffResult extends Result {
  /** The API's headline for a refusal it can be talked past. */
  reason?: string;
  /** One line per booking the block would sit on, in the shop's zone. */
  conflicts?: string[];
  /** The digest that authorises blocking over exactly those bookings. */
  confirmation?: string;
  /** How many rows the block became (one per barber per day). */
  created?: number;
  /** The API's own sentence for a refused input, when it sent one. */
  message?: string;
}

function blockRefusal(res: ApiResult<unknown>): BlockOffResult {
  return {
    ok: false,
    error: res.error ?? "failed",
    ...(res.reason ? { reason: res.reason } : {}),
    ...(res.conflicts ? { conflicts: res.conflicts } : {}),
    ...(res.confirmation ? { confirmation: res.confirmation } : {}),
    ...(res.issues?.[0]?.message ? { message: res.issues[0].message } : {}),
  };
}

/**
 * Block off time on one or more providers. A refusal over existing bookings
 * (`appointments_overlap`) is passed through whole so the form can show the
 * bookings and offer to block anyway - the bookings themselves are never
 * touched by this call.
 */
export async function addBlockAction(input: BlockOffInput): Promise<BlockOffResult> {
  const res = await apiSend<{ ok: boolean; created?: number }>("POST", "/api/booking/blocks", {
    staffIds: input.staffIds,
    when: input.when,
    ...(input.serviceIds && input.serviceIds.length > 0 ? { serviceIds: input.serviceIds } : {}),
    reason: input.reason,
    requestId: input.requestId,
    confirmation: input.confirmation,
  });
  if (res.ok) {
    revalidatePath("/dashboard/booking");
    return { ok: true, created: res.data?.created };
  }
  return blockRefusal(res);
}

/** A block as its sheet shows it, with the group it was saved in. */
export interface BlockDetail {
  id: string;
  staffId: string;
  staffName: string;
  startsAt: string;
  endsAt: string;
  reason: string | null;
  pattern: "single" | "daily" | "continuous" | "weekly" | "special_day" | null;
  groupId: string | null;
  /**
   * [] = All services. Optional so a web deploy ahead of the API reads a
   * block as the whole chair, which is what every block was before.
   */
  serviceIds?: string[];
  services?: { id: string; name: string }[];
  /** "All services", or "Shape-up and Kids' cut only". */
  scopeLabel?: string;
  group: {
    count: number;
    staff: { id: string; name: string }[];
    days: string[];
    timesEditable: boolean;
  };
}

export async function getBlockAction(
  id: string,
): Promise<{ ok: true; block: BlockDetail; timezone: string } | { ok: false; error: string }> {
  const res = await apiGet<{ block: BlockDetail; timezone: string }>(
    `/api/booking/blocks/${encodeURIComponent(id)}`,
  );
  if (res.ok && res.data?.block) {
    return { ok: true, block: res.data.block, timezone: res.data.timezone };
  }
  return { ok: false, error: res.error ?? "failed" };
}

export interface BlockEditInput {
  scope: "one" | "group";
  /** undefined = leave the note; "" = clear it. */
  reason?: string;
  /** A new time: a day and hours for one block, hours for the whole group. */
  timing?:
    | { kind: "day"; date: string; fromMin?: number; toMin?: number }
    | { kind: "window"; fromMin?: number; toMin?: number };
  /** undefined = leave which services it stops; null = All services; a list = only those. */
  serviceIds?: string[] | null;
  confirmation?: string;
}

/**
 * Change a block (or its whole group). A new time is checked against the
 * bookings it would sit on, exactly like a save; the same refusal comes back.
 */
export async function editBlockAction(id: string, input: BlockEditInput): Promise<BlockOffResult> {
  const res = await apiSend<{ ok: boolean; updated?: number }>(
    "PATCH",
    `/api/booking/blocks/${encodeURIComponent(id)}`,
    input,
  );
  if (res.ok) {
    revalidatePath("/dashboard/booking");
    return { ok: true, created: res.data?.updated };
  }
  return blockRefusal(res);
}

/**
 * Remove a block (the default), or its whole group: the blocks from the same
 * save that are still to come, plus this one. The id is the AgendaRow id of a
 * `source: "block"` row, which IS the AvailabilityException id.
 *
 * Only NATIVE blocks. Acuity/Square blocks are ExternalBlock rows owned by the
 * upstream calendar; deleting one here would be undone by the next re-sync, so
 * the UI points the barber at Acuity instead of pretending. An open window
 * (hours the barber ADDED) is never removed by this either.
 */
export async function removeBlockAction(
  exceptionId: string,
  scope: "one" | "group" = "one",
): Promise<Result & { removed?: number }> {
  const res = await apiSend<{ ok: boolean; removed?: number }>(
    "DELETE",
    `/api/booking/blocks/${encodeURIComponent(exceptionId)}?scope=${scope}`,
  );
  if (res.ok) {
    revalidatePath("/dashboard/booking");
    return { ok: true, removed: res.data?.removed };
  }
  return { ok: false, error: res.error ?? "failed" };
}

/**
 * Chair-side checkout: record what was collected and complete the cut.
 *
 * Returns the API's error string untouched so the caller can tell the double
 * -tap case apart — a 409 `paid_already` means the money DID land, and telling
 * the barber to "try again" would be exactly the wrong advice.
 */
export async function checkoutAppointmentAction(
  appointmentId: string,
  input: { amount: number; method: "cash" | "direct" | "card" | "other" },
): Promise<Result> {
  return done(
    await apiSend("POST", `/api/booking/appointments/${appointmentId}/checkout`, input),
  );
}

/** What a payment method can do for this cut, and why not when it cannot. */
export interface CheckoutMethodState {
  available: boolean;
  blocker?: string | null;
  /** The ONE amount this method may collect: the whole remaining balance. */
  dueCents?: number;
  card?: { brand: string | null; last4: string | null } | null;
  /** With `over_agreed_price`: the most the customer approved this card for. */
  approvedUpToCents?: number | null;
  /**
   * The card was saved for no-show fees only: charging it for the service
   * needs the barber to confirm the customer said yes. Optional = older API.
   */
  needsBarberOk?: boolean;
}

export interface CheckoutAttemptView {
  id: string;
  state: string;
  method: string;
  amountCents: number;
  currency: string;
  card: { brand: string; last4: string } | null;
  failureReason: string | null;
  settledAt: string | null;
  createdAt: string;
}

export interface CheckoutState {
  appointment: {
    id: string;
    clientName: string | null;
    serviceName: string | null;
    startsAt: string;
    endsAt: string;
    status: string;
    paidAt: string | null;
    paidMethod: string | null;
  };
  totalCents: number | null;
  collectedCents: number;
  remainingCents: number | null;
  methods: {
    savedCard: CheckoutMethodState;
    tapToPay: CheckoutMethodState;
    cashOther: CheckoutMethodState;
  };
  liveAttempt: CheckoutAttemptView | null;
  // No `refunds` here on purpose, although the API still sends them: this read
  // refuses a cancelled appointment. The Refund panel uses
  // `getCheckoutRefundsAction`.
}

/** One checkout card payment, as the refund button needs it. */
export interface CheckoutRefundable {
  paymentId: string;
  method: "tap_to_pay" | "saved_card";
  collectedCents: number;
  refundedCents: number;
  /** What the button would give back. 0 when it cannot. */
  refundableCents: number;
  /** null only when the button would actually work. */
  refundBlocker: "refunded" | "unconfirmed_charge" | "partially_refunded" | null;
  card: { brand: string; last4: string } | null;
  paidAt: string;
}

export interface RefundResult {
  ok: boolean;
  /** What happened to the money. `unconfirmed` = pressing again is safe. */
  result?: "refunded" | "already_refunded" | "unconfirmed";
  amountCents?: number;
  status?: "succeeded" | "pending";
  error?: string;
  reason?: string;
  code?: string;
}

/**
 * Give a checkout card payment back, from ChairBack.
 *
 * 🔴 Not "refund it in Stripe". On a destination charge the barber's own
 * dashboard shows a copy of the payment, and refunding the copy takes the money
 * back from the barber while the customer gets nothing. This refunds the real
 * charge. See the API's billing/serviceRefund.ts.
 *
 * Mapped field by field rather than spread: the API seam drops unknown fields
 * from error bodies, and a 202 "unconfirmed" is HTTP-ok while the refund is not.
 */
export async function refundCheckoutPaymentAction(
  appointmentId: string,
  input: { paymentId: string; amountCents: number; note?: string },
): Promise<RefundResult> {
  const res = await apiSend<{
    result?: RefundResult["result"];
    amountCents?: number;
    status?: RefundResult["status"];
  }>("POST", `/api/checkout/appointments/${appointmentId}/refund`, input);
  if (!res.ok) {
    return { ok: false, error: res.error ?? "failed", reason: res.reason, code: res.code };
  }
  const body = res.data ?? {};
  if (body.result === "unconfirmed") {
    return { ok: false, result: "unconfirmed", error: "unconfirmed" };
  }
  revalidatePath("/dashboard/booking");
  return { ok: true, result: body.result, amountCents: body.amountCents, status: body.status };
}

/**
 * Give back what a cancelled or no-show booking kept from its booking payment.
 *
 * On the booking router, not /api/checkout: a deposit is taken at booking by
 * every deposit-mode shop, and the checkout router answers only the shops its
 * canary allows. Same answers and same mapping as the checkout refund above,
 * plus `needs_support`. See the API's billing/depositRefund.ts.
 */
export async function refundDepositAction(
  appointmentId: string,
  input: { amountCents: number; note?: string },
): Promise<RefundResult> {
  const res = await apiSend<{
    result?: RefundResult["result"];
    amountCents?: number;
    status?: RefundResult["status"];
  }>("POST", `/api/booking/appointments/${encodeURIComponent(appointmentId)}/deposit-refund`, input);
  if (!res.ok) {
    return { ok: false, error: res.error ?? "failed", reason: res.reason, code: res.code };
  }
  const body = res.data ?? {};
  if (body.result === "unconfirmed") {
    return { ok: false, result: "unconfirmed", error: "unconfirmed" };
  }
  revalidatePath("/dashboard/booking");
  return { ok: true, result: body.result, amountCents: body.amountCents, status: body.status };
}

/**
 * Give back a tip the client left online. Same answers and mapping as the
 * deposit refund above; Stripe's fee stays with the shop (the API's
 * billing/depositRefund.ts, TIP).
 */
export async function refundTipAction(
  appointmentId: string,
  input: { amountCents: number; note?: string },
): Promise<RefundResult> {
  const res = await apiSend<{
    result?: RefundResult["result"];
    amountCents?: number;
    status?: RefundResult["status"];
  }>("POST", `/api/booking/appointments/${encodeURIComponent(appointmentId)}/tip-refund`, input);
  if (!res.ok) {
    return { ok: false, error: res.error ?? "failed", reason: res.reason, code: res.code };
  }
  const body = res.data ?? {};
  if (body.result === "unconfirmed") {
    return { ok: false, result: "unconfirmed", error: "unconfirmed" };
  }
  revalidatePath("/dashboard/booking");
  return { ok: true, result: body.result, amountCents: body.amountCents, status: body.status };
}

/**
 * What the checkout screen may offer for this cut.
 *
 * 🔴 Read fresh every time the screen opens. The amount and the methods are the
 * SERVER's answer, never the agenda row's - a stale figure is how a barber
 * confirms one number while another is charged.
 */
export async function getCheckoutAction(
  appointmentId: string,
): Promise<{ ok: boolean; data?: CheckoutState; error?: string }> {
  const res = await apiGet<CheckoutState>(`/api/checkout/appointments/${appointmentId}`);
  if (!res.ok || !res.data) return { ok: false, error: res.error ?? "failed" };
  return { ok: true, data: res.data };
}

/**
 * The card payments the Refund panel may offer back, for ANY appointment this
 * shop owns - cancelled included.
 *
 * 🔴 Not `getCheckoutAction`. That read refuses a cancelled appointment, since
 * there is nothing left to collect, and the panel used to borrow it. So
 * cancelling a paid appointment hid the only way to refund it, and cancelling
 * refunds nothing.
 */
export async function getCheckoutRefundsAction(
  appointmentId: string,
): Promise<{ ok: boolean; refunds?: CheckoutRefundable[]; error?: string }> {
  const res = await apiGet<{ refunds: CheckoutRefundable[] }>(
    `/api/checkout/appointments/${appointmentId}/refunds`,
  );
  if (!res.ok || !res.data) return { ok: false, error: res.error ?? "failed" };
  return { ok: true, refunds: res.data.refunds ?? [] };
}

/**
 * What a checkout route answered, success or not. Its refusals carry the
 * answer itself (`result`, `attempt`, `message`, `dueCents`), so reading only
 * a 2xx body turned "we could not confirm that charge" into a generic error
 * the screen worded as "Nothing was charged".
 */
function checkoutBody(res: { ok: boolean; data: unknown; body?: unknown }): Record<string, unknown> {
  const raw = res.ok ? res.data : res.body;
  return raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
}

export type ChargeCardResult = Result & {
  result?: "paid" | "requires_action" | "processing" | "ambiguous" | "declined" | "unavailable";
  amountCents?: number;
  card?: { brand: string | null; last4: string | null } | null;
  paidAt?: string | null;
  receiptReference?: string | null;
  replay?: boolean;
  attempt?: CheckoutAttemptView;
  message?: string;
  dueCents?: number;
};

/**
 * Charge the saved card. `requestId` identifies ONE press of the button: send
 * the same value again and the server replays the first answer instead of
 * charging twice, which is what makes a double tap and a lost response safe.
 */
export async function chargeSavedCardAction(
  appointmentId: string,
  input: { amountCents: number; requestId: string; barberConfirmedClientOk?: true },
): Promise<ChargeCardResult> {
  const res = await apiSend(
    "POST",
    `/api/checkout/appointments/${appointmentId}/charge-card`,
    input,
  );
  const body = checkoutBody(res);
  return {
    ok: res.ok,
    error: res.ok ? undefined : ((body.error as string) ?? res.error ?? "failed"),
    ...(body as object),
  } as ChargeCardResult;
}

export type TapToPayIntentResult = Result & {
  attemptId?: string;
  clientSecret?: string;
  paymentIntentId?: string;
  connectAccountId?: string;
  amountCents?: number;
  replay?: boolean;
  attempt?: CheckoutAttemptView;
  dueCents?: number;
  liveAttempt?: CheckoutAttemptView;
};

/**
 * Open a contactless collection and get the secret the phone collects against.
 *
 * 🔴 NO MONEY MOVES HERE, and the attempt is open the moment this returns. The
 * card has not been presented yet, but from now until the collection is
 * concluded every other method is blocked - because a card that is about to be
 * tapped can still take the money after a barber gives up and takes cash.
 */
export async function startTapToPayAction(
  appointmentId: string,
  input: { amountCents: number; requestId: string },
): Promise<TapToPayIntentResult> {
  const res = await apiSend(
    "POST",
    `/api/checkout/appointments/${appointmentId}/tap-to-pay-intent`,
    input,
  );
  const body = checkoutBody(res);
  return {
    ok: res.ok,
    error: res.ok ? undefined : ((body.error as string) ?? res.error ?? "failed"),
    ...(body as object),
  } as TapToPayIntentResult;
}

/** The shop's Terminal Location + a connection token, which only a session can get. */
export async function terminalConnectionTokenAction(): Promise<{
  ok: boolean;
  secret?: string;
  locationId?: string;
  connectAccountId?: string;
  error?: string;
}> {
  const res = await apiSend("POST", `/api/payments/terminal/connection-token`, {});
  const body = checkoutBody(res);
  return {
    ok: res.ok,
    error: res.ok ? undefined : ((body.error as string) ?? res.error ?? "failed"),
    ...(body as object),
  };
}

/**
 * Ask the server what actually happened to a tap.
 *
 * 🔴 The phone's answer is a HINT. This is the only thing that decides whether
 * money arrived, because it reads Stripe rather than believing a device.
 */
export async function settleTapToPayAction(
  appointmentId: string,
  input: { attemptId: string },
): Promise<ChargeCardResult> {
  const res = await apiSend(
    "POST",
    `/api/checkout/appointments/${appointmentId}/tap-to-pay-settle`,
    input,
  );
  const body = checkoutBody(res);
  return {
    ok: res.ok,
    error: res.ok ? undefined : ((body.error as string) ?? res.error ?? "failed"),
    ...(body as object),
  } as ChargeCardResult;
}

/** Record money taken in person. Creates no Stripe charge of any kind. */
export async function recordCashCheckoutAction(
  appointmentId: string,
  input: {
    amountCents: number;
    /** `card` = run on the barber's own reader. Recorded, never charged here. */
    method: "cash" | "direct" | "card" | "other";
    requestId: string;
    confirmed: true;
  },
): Promise<ChargeCardResult> {
  const res = await apiSend("POST", `/api/checkout/appointments/${appointmentId}/cash`, input);
  const body = checkoutBody(res);
  return {
    ok: res.ok,
    error: res.ok ? undefined : ((body.error as string) ?? res.error ?? "failed"),
    ...(body as object),
  } as ChargeCardResult;
}

/**
 * Conclude an attempt that is waiting on customer authentication, so another
 * method becomes available. The API refuses this for an `ambiguous` attempt -
 * that one may only be resolved by reading Stripe's own answer.
 */
export async function cancelCheckoutAttemptAction(
  appointmentId: string,
  attemptId: string,
): Promise<Result> {
  return done(
    await apiSend("POST", `/api/checkout/appointments/${appointmentId}/cancel-attempt`, {
      attemptId,
    }),
  );
}

/**
 * Correct a booking's price from the sheet. `collected` is accepted by the API
 * only once the booking has been checked out — before that, checkout owns the
 * chair figure. Dollars with at most two decimals; the API refuses more.
 */
/**
 * The Tip row: record a tip the shop received in cash or through another app.
 * A record only - the server never charges a card for it. `expectedCents` is
 * the recorded tip the sheet was showing (null = none), so an edit made from a
 * stale figure is refused instead of overwriting another device's. Null
 * `amountCents` takes a recorded tip off.
 */
export async function recordTipAction(
  appointmentId: string,
  input:
    | { amountCents: number; method: "cash" | "other"; expectedCents: number | null }
    | { amountCents: null; expectedCents: number },
): Promise<Result> {
  return done(
    await apiSend(
      "POST",
      `/api/booking/appointments/${encodeURIComponent(appointmentId)}/recorded-tip`,
      input,
    ),
  );
}

export async function updateAppointmentPriceAction(
  appointmentId: string,
  input: { amount: number; collected?: number },
): Promise<Result> {
  return done(
    await apiSend("POST", `/api/booking/appointments/${appointmentId}/price`, input),
  );
}

//  Waitlist (phase E admin)

export type WaitlistSection =
  | "WAITING"
  | "CONTACTED"
  | "BOOKED"
  | "EXPIRED"
  | "REMOVED";
export type WaitlistSort = "joined" | "requested";

/** One preference window, exactly as stored (NULL dates = legacy). */
export interface WaitlistWindowView {
  startDate: string | null;
  endDate: string | null;
  startMin: number | null;
  endMin: number | null;
}

/** A waitlist entry as the admin board reads it. */
export interface WaitlistEntry {
  id: string;
  firstName: string;
  lastName: string | null;
  /** Bare Instagram handle, when they gave one instead of (or with) a last name. */
  instagram?: string | null;
  phone: string | null;
  email: string | null;
  serviceId: string | null;
  staffId: string | null;
  serviceName: string | null;
  staffName: string | null;
  preferredTime: string | null;
  note: string | null;
  status: string;
  createdAt: string;
  windows: WaitlistWindowView[];
  timezone: string | null;
  minHoursNotice: number | null;
  notifiedAt: string | null;
  requestedDate: string | null;
  /** Joined before fixed 14-day windows - eligible with no end date. */
  legacyAnyDate: boolean;
  bookedAppointmentId: string | null;
  /** Null on a BOOKED entry means it was booked OUTSIDE ChairBack. */
  bookedAppointment: {
    id: string;
    startsAt: string;
    status: string;
    staffName: string | null;
    serviceName: string | null;
  } | null;
}

export interface WaitlistPage {
  ok: true;
  waitlist: WaitlistEntry[];
  counts: Record<WaitlistSection, number>;
  nextCursor: string | null;
}

/** One page of the board, filtered + sorted. Keyset - no offset, no cap. */
export async function getWaitlistAction(opts: {
  status?: WaitlistSection;
  staffId?: string;
  sort?: WaitlistSort;
  cursor?: string;
  limit?: number;
}): Promise<WaitlistPage | { ok: false; error: string }> {
  const q = new URLSearchParams();
  if (opts.status) q.set("status", opts.status);
  if (opts.staffId) q.set("staffId", opts.staffId);
  if (opts.sort) q.set("sort", opts.sort);
  if (opts.cursor) q.set("cursor", opts.cursor);
  if (opts.limit) q.set("limit", String(opts.limit));
  const res = await apiGet<{
    waitlist: WaitlistEntry[];
    counts: Record<WaitlistSection, number>;
    nextCursor: string | null;
  }>(`/api/dashboard/waitlist?${q.toString()}`);
  if (!res.ok || !res.data) return { ok: false, error: res.error ?? "failed" };
  return {
    ok: true,
    waitlist: res.data.waitlist,
    counts: res.data.counts,
    nextCursor: res.data.nextCursor,
  };
}

/**
 * Staff-side create. No consent field exists on purpose - a barber cannot
 * consent to texts on a customer's behalf (see the API route).
 */
export async function createWaitlistEntryAction(input: {
  firstName: string;
  lastName?: string;
  phone?: string;
  email?: string;
  serviceId?: string;
  staffId?: string;
  note?: string;
  minHoursNotice?: number | null;
  windows?: { startDate: string | null; endDate: string | null; startMin: number | null; endMin: number | null }[];
}): Promise<Result> {
  return done(await apiSend("POST", "/api/dashboard/waitlist", input));
}

/**
 * Status only. BOOKED through THIS action means "booked outside ChairBack" and
 * deliberately leaves bookedAppointmentId null; booking inside the app links
 * atomically in the create transaction instead (see createAppointmentAction's
 * waitlistEntryId).
 */
export async function setWaitlistStatusAction(
  id: string,
  status: WaitlistSection,
): Promise<Result> {
  return done(await apiSend("POST", `/api/dashboard/waitlist/${id}`, { status }));
}

//  Appointments

export async function cancelAppointmentAction(id: string): Promise<Result> {
  return done(await apiSend("POST", `/api/booking/appointments/${id}/cancel`));
}

/**
 * Cancel a booking the CLIENT cancelled late (by text or call): the late-cancel
 * fee on this booking's own terms is charged to the kept card, exactly as if
 * they had cancelled from their link. `card` is what the card did.
 */
export async function lateCancelAppointmentAction(
  id: string,
): Promise<{ ok: boolean; error?: string; message?: string; card?: NoShowChargeResult | null }> {
  const res = await apiSend<{ card?: NoShowChargeResult | null }>(
    "POST",
    `/api/booking/appointments/${encodeURIComponent(id)}/cancel`,
    { lateCancelFee: true },
  );
  if (!res.ok) return { ok: false, error: res.error ?? "failed", message: res.message };
  revalidatePath("/dashboard/booking");
  return { ok: true, card: res.data?.card ?? null };
}

/**
 * The barber's answer to a client's late-cancel fee that waited for them:
 * charge the figure fixed when the client cancelled, or waive it (the card is
 * let go). `card` is what happened to the card on a Charge.
 */
export async function decideCardFeeAction(
  id: string,
  decision: "charge" | "waive",
): Promise<{ ok: boolean; error?: string; message?: string; card?: NoShowChargeResult | null }> {
  const res = await apiSend<{ card?: NoShowChargeResult | null }>(
    "POST",
    `/api/booking/appointments/${encodeURIComponent(id)}/card-fee`,
    { decision },
  );
  if (!res.ok) return { ok: false, error: res.error ?? "failed", message: res.message };
  revalidatePath("/dashboard/booking");
  return { ok: true, card: res.data?.card ?? null };
}

/**
 * Undo a cancel.
 *
 * Narrow by design (see the route): the server refuses anything already
 * refunded, already promoted to a Visit, outside the window, or whose slot has
 * since been taken. So this returns the REASON rather than a bare boolean - the
 * caller has to be able to say which of those happened, and "couldn't undo" is
 * a useless thing to tell a barber whose slot was just claimed.
 */
export async function restoreAppointmentAction(
  id: string,
): Promise<{ ok: boolean; error?: string }> {
  const res = await apiSend("POST", `/api/booking/appointments/${id}/restore`);
  return { ok: res.ok, error: res.error };
}

/** Clear a cancelled / no-show row off the day view. Never a delete. */
export async function dismissAppointmentAction(id: string): Promise<Result> {
  return done(await apiSend("POST", `/api/booking/appointments/${id}/dismiss`));
}

/**
 * Take a walk-in recorded by mistake off the schedule and out of the takings.
 * Tells nobody and moves no money: a walk-in with a card payment or tip is
 * refused, and `message` carries the server's own sentence saying why.
 */
export async function removeWalkInAction(
  id: string,
): Promise<{ ok: boolean; error?: string; message?: string }> {
  const res = await apiSend(
    "POST",
    `/api/booking/appointments/${encodeURIComponent(id)}/remove-walk-in`,
  );
  if (!res.ok) return { ok: false, error: res.error ?? "failed", message: res.message };
  revalidatePath("/dashboard/booking");
  return { ok: true };
}

/**
 * Mark a visit the completion sweep already finished as a no-show, or cancel
 * it, after the fact. Tells nobody, charges and refunds nothing; a visit with
 * money on it is refused and `message` carries the server's own sentence.
 */
export async function correctCompletedVisitAction(
  id: string,
  outcome: "no_show" | "canceled",
): Promise<{ ok: boolean; error?: string; message?: string }> {
  const res = await apiSend(
    "POST",
    `/api/booking/appointments/${encodeURIComponent(id)}/correct-completed`,
    { outcome },
  );
  if (!res.ok) return { ok: false, error: res.error ?? "failed", message: res.message };
  revalidatePath("/dashboard/booking");
  return { ok: true };
}

/**
 * Mark a no-show. `card` is what the kept card actually did (charged,
 * declined, a setup problem, nothing) - null when no card was settled, and
 * from an older API that does not send it.
 */
export async function noShowAppointmentAction(
  id: string,
  opts: { waiveFee?: boolean } = {},
): Promise<{ ok: boolean; error?: string; message?: string; card?: NoShowChargeResult | null }> {
  // `waiveFee`: mark it without charging the no-show fee (the card is let go).
  // Sent only when asked for, so a plain mark sends exactly what it always did.
  const res = await apiSend<{ card?: NoShowChargeResult | null }>(
    "POST",
    `/api/booking/appointments/${encodeURIComponent(id)}/no-show`,
    opts.waiveFee === true ? { waiveFee: true } : undefined,
  );
  if (!res.ok) return { ok: false, error: res.error ?? "failed", message: res.message };
  revalidatePath("/dashboard/booking");
  return { ok: true, card: res.data?.card ?? null };
}

/**
 * Put a no-show back on the calendar. `notes` are the server's own sentences
 * for what stays as it is (a fee already charged, a refunded deposit) - money
 * never moves here.
 */
export async function undoNoShowAction(
  id: string,
): Promise<{ ok: boolean; error?: string; message?: string; notes?: string[] }> {
  const res = await apiSend<{ notes?: string[] }>(
    "POST",
    `/api/booking/appointments/${encodeURIComponent(id)}/undo-no-show`,
  );
  if (!res.ok) return { ok: false, error: res.error ?? "failed", message: res.message };
  revalidatePath("/dashboard/booking");
  return { ok: true, notes: Array.isArray(res.data?.notes) ? res.data.notes : [] };
}

export async function completeAppointmentAction(id: string): Promise<Result> {
  return done(await apiSend("POST", `/api/booking/appointments/${id}/complete`));
}

/**
 * Record a nameless walk-in and what they paid, in one call. No client row, no
 * service pick, no availability check - see the route for why.
 *
 * `staffId` is omitted when the shop has one barber: the API resolves a solo
 * shop or the signed-in barber itself and only answers `staff_required` when it
 * genuinely cannot tell, so the UI asks only when it has to.
 */
export type WalkInResult =
  | { ok: true; conflict?: { withAppointmentIds: string[] } }
  | { ok: false; error: string };

export async function recordWalkInAction(input: {
  amount: number;
  staffId?: string;
  method?: "cash" | "direct" | "card" | "other";
  /**
   * Minted by the caller ONCE per submission and reused by every retry of it,
   * so a timeout or a double tap collapses to one receipt while two real cuts
   * seconds apart stay two.
   */
  operationId?: string;
  /**
   * When the cut happened (UTC ISO), for one written down after the fact.
   * Omitted means now - the ordinary walk-in. The server refuses the future.
   */
  occurredAt?: string;
}): Promise<WalkInResult> {
  const res = await apiSend<{
    ok: boolean;
    id: string;
    conflict?: { withAppointmentIds: string[] };
  }>("POST", "/api/booking/appointments/walk-in", input);
  if (!res.ok) return { ok: false, error: res.error ?? "failed" };
  revalidatePath("/dashboard/booking");
  // 🔴 NOT `done()`. That helper throws the response BODY away and returns
  // only {ok}, which is exactly how a recorded-but-conflicting receipt reached
  // the barber as a plain success toast. The conflict has to survive the trip
  // or none of the server-side detection is worth anything.
  return res.data?.conflict
    ? { ok: true, conflict: res.data.conflict }
    : { ok: true };
}

/** Barber marks the client as physically arrived (check-in pill -> Arrived). */
export async function markArrivedAction(id: string): Promise<Result> {
  return done(await apiSend("POST", `/api/booking/appointments/${id}/arrived`));
}

/**
 * Apply a ready reward to a client from the day view ("Reward ready - apply to
 * this visit?"). Reuses the client-page redeem endpoint; Skip is UI-only (the
 * reward stays ready).
 */
export async function applyRewardAction(
  clientId: string,
  rewardId: string,
  /** One per tap, re-sent unchanged on a retry: the API redeems it once. */
  requestId?: string,
): Promise<Result & { answered: boolean }> {
  const path = `/api/dashboard/redeem/${clientId}`;
  let res = await apiSend("POST", path, { rewardId, ...(requestId ? { requestId } : {}) });
  // An API from before requestId (mid-deploy) refused it and redeemed
  // nothing: redeem the way this screen used to (lib/apiCompat.ts).
  if (requestId && refusedOnlyNewKeys(res, ["requestId"])) {
    res = await apiSend("POST", path, { rewardId });
  }
  // No answer or a 5xx can follow a redemption the API already wrote: the
  // outcome is unknown, not refused (lib/apiAnswered.ts).
  return { ...done(res), answered: apiAnswered(res.status) };
}

//  Targeted slots (one-off special-priced bookable slots)

export interface TargetedSlotRow {
  id: string;
  staffId: string;
  serviceId: string;
  /** Every service this slot is bookable as. serviceId is the primary and is
   *  always a member; the API is authoritative via the join table. */
  serviceIds?: string[];
  label: string | null;
  startsAt: string;
  durationMin: number;
  price: number;
  active: boolean;
  // The weekly series this row was materialized from (null = one-off).
  ruleId: string | null;
  booked: boolean;
}

/** One time-of-day in a rule's weekly schedule (shop-local minutes).
 *  durationMin/price fall back to the rule's base when absent. */
export interface RuleScheduleTime {
  startMin: number;
  durationMin?: number;
  price?: number;
  /** Present = this entry is a WINDOW of repeating `slotMin`-minute slots
   *  packed inside `durationMin`; absent = one slot exactly that long. */
  slotMin?: number;
}

/** A weekly series ("every night 9pm", "Mon+Sat mornings"), condensed to one
 *  dashboard card. `schedule` keys are shop-local weekdays "0"(Sun).."6". */
export interface TargetedSlotRuleRow {
  id: string;
  staffId: string;
  /** Duplicated but never published: no slots, no public availability, and it
   *  goes live only when the barber saves it. */
  draft?: boolean;
  /** Published by the Special day card: changed and removed there, because
   *  its blocks close the rest of the chair's day and must go with it. */
  specialDay?: boolean;
  serviceId: string;
  /** Every service this slot is bookable as. serviceId is the primary and is
   *  always a member; the API is authoritative via the join table. */
  serviceIds?: string[];
  label: string | null;
  schedule: Record<string, RuleScheduleTime[]>;
  durationMin: number;
  price: number;
  // true = repeats until turned off; false = a finite "N more weeks" batch.
  indefinite: boolean;
}

/**
 * Duplicate a weekly series. The copy is a DRAFT: same configuration, new id,
 * zero materialized slots, invisible to the public page until published.
 */
export async function duplicateTargetedRuleAction(
  id: string,
): Promise<Result & { ruleId?: string }> {
  const r = await apiSend<{ ruleId: string }>(
    "POST",
    `/api/booking/targeted-slots/rules/${id}/duplicate`,
    {},
  );
  // The new id comes back so the caller can open the copy in edit mode - the
  // barber has to review and publish it, so landing them anywhere else would
  // strand a draft they cannot see the point of.
  return { ...done(r), ruleId: r.data?.ruleId };
}

/** Duplicate a one-off slot. The copy is INACTIVE and carries no booking. */
export async function duplicateTargetedSlotAction(id: string): Promise<Result> {
  return done(await apiSend("POST", `/api/booking/targeted-slots/${id}/duplicate`, {}));
}

export async function listTargetedSlotsAction(): Promise<{
  ok: boolean;
  slots?: TargetedSlotRow[];
  rules?: TargetedSlotRuleRow[];
}> {
  const res = await apiGet<{
    targetedSlots: TargetedSlotRow[];
    rules: TargetedSlotRuleRow[];
  }>("/api/booking/targeted-slots");
  if (!res.ok || !res.data) return { ok: false };
  return { ok: true, slots: res.data.targetedSlots, rules: res.data.rules };
}

export async function createTargetedSlotAction(input: {
  staffId: string;
  serviceId: string;
  /** Every service this ONE slot is bookable as. Omitted => just serviceId. */
  serviceIds?: string[];
  label?: string;
  startsAt: string;
  durationMin: number;
  price: number;
  repeatWeeks?: number;
  repeatForever?: boolean;
}): Promise<Result> {
  return done(await apiSend("POST", "/api/booking/targeted-slots", input));
}

/**
 * The schedule-shaped create: any weekdays x times per week in ONE rule
 * ("every night at 9pm", "mornings and afternoons daily"). Times are shop-tz
 * wall clock "HH:MM"; a per-time price/duration overrides the base.
 */
export async function createTargetedScheduleAction(input: {
  staffId: string;
  serviceId: string;
  serviceIds?: string[];
  label?: string;
  durationMin: number;
  price: number;
  schedule: Record<string, { start: string; durationMin?: number; price?: number; slotMin?: number }[]>;
  startDate?: string; // YYYY-MM-DD, shop-local; defaults to today
  repeatWeeks?: number;
  repeatForever?: boolean;
}): Promise<Result> {
  return done(await apiSend("POST", "/api/booking/targeted-slots", input));
}

export async function deleteTargetedSlotAction(id: string): Promise<Result> {
  return done(await apiSend("DELETE", `/api/booking/targeted-slots/${id}`));
}

/**
 * Edit a series in place: label/price/base duration/schedule. The server
 * regenerates the FUTURE UNBOOKED occurrences from the new values; booked and
 * past ones keep what the client claimed. Staff/service are deliberately not
 * editable - that's a different special (turn off + republish).
 */
export async function updateTargetedSlotRuleAction(
  id: string,
  input: {
    label?: string; // "" clears it
    /** The whole set the series is bookable as; replaces the old set. */
    serviceIds?: string[];
    durationMin?: number;
    price?: number;
    schedule?: Record<string, { start: string; durationMin?: number; price?: number; slotMin?: number }[]>;
  },
): Promise<Result> {
  return done(await apiSend("PATCH", `/api/booking/targeted-slots/rules/${id}`, input));
}

/** Edit one UNBOOKED occurrence (move/reprice/relabel). Booked ones 409. */
export async function updateTargetedSlotAction(
  id: string,
  input: { startsAt?: string; durationMin?: number; price?: number; label?: string },
): Promise<Result> {
  return done(await apiSend("PATCH", `/api/booking/targeted-slots/${id}`, input));
}

/** Turn a series off / remove a finite batch (future unbooked rows deleted). */
export async function deleteTargetedSlotRuleAction(id: string): Promise<Result> {
  return done(await apiSend("DELETE", `/api/booking/targeted-slots/rules/${id}`));
}

/** Remove several hand-picked unbooked slots at once. */
export async function bulkDeleteTargetedSlotsAction(ids: string[]): Promise<Result> {
  return done(await apiSend("POST", "/api/booking/targeted-slots/bulk-delete", { ids }));
}

/**
 * Push a "come early" nudge to the appointment's client. Max 2 per appointment
 * (server-enforced; surfaces as error "nudge_limit"). delivered:false = the
 * client has no registered push device.
 */
export async function nudgeAppointmentAction(
  id: string,
  body: string,
): Promise<Result & { delivered?: boolean }> {
  const res = await apiSend<{ ok: boolean; delivered?: boolean }>(
    "POST",
    `/api/booking/appointments/${id}/nudge`,
    { body },
  );
  if (!res.ok) return { ok: false, error: res.error ?? "failed" };
  return { ok: true, delivered: res.data?.delivered };
}

/* ------------------------------------------------------------------ */
/* Upgrade prompts                                                     */
/* ------------------------------------------------------------------ */

/** "Book any of sourceServiceIds, get offered destinationServiceId." */
export interface UpgradeRuleRow {
  id: string;
  sourceServiceIds: string[];
  destinationServiceId: string;
  active: boolean;
}

export async function listUpgradeRulesAction(): Promise<{
  ok: boolean;
  rules?: UpgradeRuleRow[];
}> {
  const res = await apiGet<{ rules: UpgradeRuleRow[] }>("/api/booking/upgrade-rules");
  return res.ok ? { ok: true, rules: res.data?.rules ?? [] } : { ok: false };
}

export async function createUpgradeRuleAction(input: {
  sourceServiceIds: string[];
  destinationServiceId: string;
}): Promise<Result> {
  // The API answers self_upgrade / cycle with a human message; surface it
  // rather than a generic failure, because the barber can act on it.
  const res = await apiSend<{ ruleId: string }>(
    "POST",
    "/api/booking/upgrade-rules",
    input,
  );
  return done(res);
}

export async function updateUpgradeRuleAction(
  id: string,
  input: { active?: boolean; sourceServiceIds?: string[]; destinationServiceId?: string },
): Promise<Result> {
  return done(await apiSend("PATCH", `/api/booking/upgrade-rules/${id}`, input));
}

export async function deleteUpgradeRuleAction(id: string): Promise<Result> {
  return done(await apiSend("DELETE", `/api/booking/upgrade-rules/${id}`));
}

//  Appointment detail (the sheet's own read)

/** The contact channels the sheet can act on. null = the action disappears. */
export interface DetailContact {
  /** E.164, ready for `tel:` / `sms:`. */
  phone: string | null;
  /** The same number formatted for a human to read. */
  phoneDisplay: string | null;
  email: string | null;
}

/**
 * MAY this shop TEXT this client - the same TCPA gate the nudge engine
 * enforces, surfaced so the sheet can disable Text with a true reason rather
 * than offer a tap that would either do nothing or break the rule.
 * `opted_out` and `no_consent` are genuinely different: only the CLIENT can
 * undo a STOP, while a missing opt-in is something the barber can go and ask
 * for.
 */
export interface DetailSms {
  state: "ok" | "no_phone" | "no_consent" | "opted_out" | "no_client";
  consentAt: string | null;
}

/** One line of the client's history. Deliberately carries no contact detail. */
export interface DetailHistoryItem {
  id: string;
  source: "appointment" | "visit";
  startsAt: string;
  serviceName: string | null;
  status: string;
  price: number | null;
}

/**
 * ONLY what ChairBack can verify about this booking's money. `external` means
 * another system took it (or didn't) and we refuse to guess - see the API's
 * engines/appointmentPayment.ts for the whole honesty rule.
 */
export interface DetailPayment {
  state: "external" | "unpaid" | "deposit" | "paid" | "refunded";
  totalCents: number | null;
  collectedCents: number;
  onlineCents: number;
  inPersonCents: number;
  refundedCents: number;
  /** An UNCAPTURED card hold: not collected, and it does not reduce the balance. */
  authorizedCents: number;
  /** A card kept at booking (card on file) and what became of it; null when none. Optional: a web deploy ahead of the API renders the plain label. */
  cardOnFile?: { status: string } | null;
  remainingCents: number | null;
  method: string | null;
  /** Always null - ChairBack persists no card data. Rendered only if it ever isn't. */
  card: { brand: string; last4: string } | null;
  receiptUrl: string | null;
}

export interface AppointmentDetail {
  id: string;
  source: "appointment" | "visit";
  /** WHERE it came from - a separate fact from its status. */
  origin: "chairback" | "external";
  originLabel: string;
  status: "pending" | "upcoming" | "completed" | "canceled" | "no_show";
  checkInStatus: "en_route" | "arrived" | null;
  clientId: string | null;
  clientName: string;
  /** Bare Instagram handle, so two clients with one name can be told apart. */
  clientInstagram?: string | null;
  /** Group members only: the BOOKER's handle (the member is someone else). */
  bookedByInstagram?: string | null;
  serviceName: string | null;
  staffName: string | null;
  startsAt: string;
  endsAt: string | null;
  durationMin: number | null;
  timezone: string;
  price: number | null;
  notes: string | null;
  /** Frozen when chosen: minutes and price as this booking carries them. */
  addOns: { id: string; name: string; durationMin?: number; price?: number | null }[];
  /**
   * What the customer answered to the shop's OWN booking questions - the
   * address a mobile mechanic is driving to, the vehicle he is quoting parts
   * for. Read from the booking's frozen snapshot, so it says what was answered
   * then even if the question has since been renamed or deleted.
   */
  intake: { label: string; value: string; kind: string }[];
  /**
   * The shop's checklist as the customer ticked it when booking - frozen then,
   * so a later edit to the policy never rewrites it. Null (or absent from an
   * older API) when nothing was asked.
   */
  policyAgreement?: {
    acceptedAt: string;
    text: string | null;
    checklist: string[];
    /**
     * Set when they were NOT asked on this booking: their phone remembered
     * them ticking these same words on an earlier one, on this date. Absent
     * from an older API.
     */
    agreedEarlierAt?: string | null;
  } | null;
  contact: DetailContact;
  /** Whether Text is a real action here, and why not when it isn't. */
  sms: DetailSms;
  /** The client's other bookings with this shop - 3 back, 3 forward. */
  history: { previous: DetailHistoryItem[]; upcoming: DetailHistoryItem[] };
  payment: DetailPayment;
  /**
   * What a cancelled or no-show booking still holds from its booking payment -
   * the figure the Refund deposit button offers back. Null (or absent, from an
   * API that predates it) when there is nothing to give back.
   */
  keptDeposit?: { amountCents: number; nonRefundable: boolean } | null;
  /**
   * A tip the client left online after the visit - never part of `payment`
   * (money toward the service). Null or absent = none.
   */
  tip?: {
    amountCents: number;
    /** Stripe's fee, taken out of the tip. */
    feeCents: number;
    refundedCents: number;
    /** What Refund tip would give back; 0 when nothing is left. */
    refundableCents: number;
    processing: boolean;
  } | null;
  /**
   * THE TIP ROW: every tip this visit collected - the online tip (what Stripe
   * settled) plus one the shop recorded by hand - added by the server's one
   * formula. Never part of `payment`. Absent from an API that predates it, in
   * which case the row is not shown.
   */
  tips?: {
    totalCents: number;
    onlineCents: number;
    recordedCents: number;
    /** "cash" | "other"; null when none was recorded by hand. */
    recordedMethod: string | null;
    /** Whether the server would accept a recorded tip here. */
    recordable: boolean;
  };
  /**
   * When the barber closed the chair moment. Null = never checked out, which
   * is the ONLY state in which "Start checkout" is a real action - the endpoint
   * is idempotent and 409s a second attempt.
   */
  checkedOutAt: string | null;
  /**
   * Whether the post-service checkout surface exists for this deploy. False
   * keeps the ORIGINAL chair-checkout screen, so the kill switch takes the new
   * flow away without taking checkout away. Optional so an API that predates
   * the flag reads as "off" rather than crashing the sheet.
   */
  serviceCheckoutEnabled?: boolean;
  editable: boolean;
  readOnlyReason: "external" | "not_editable" | null;
  externalManageUrl: string | null;
  /**
   * A walk-in this shop recorded in ChairBack - the one finished visit the
   * sheet offers to remove. The server decides; the sheet never guesses from
   * the service name. Optional so an older API reads as "not a walk-in".
   */
  walkIn?: boolean;
  /**
   * A completed visit that may still be marked a no-show or cancelled after
   * the fact (no money on it, recent enough). The server decides; optional so
   * an older API reads as "no".
   */
  correctable?: boolean;
  /** Mark no-show may be offered now (its start has come). Optional = older API. */
  noShowAllowed?: boolean;
  /** A no-show the shop may put back on the calendar. Optional = older API. */
  undoNoShow?: boolean;
  /** What marking it a no-show now charges the kept card; null = nothing. */
  noShowFee?: { cents: number; last4: string | null } | null;
  /**
   * What marking it a no-show does to the card: the charge, or the one reason
   * nothing is charged. Set whenever a no-show can be marked (live or after
   * the fact). Optional = older API.
   */
  noShowCard?: NoShowCardOutcome | null;
  /**
   * What Cancel → "The client cancelled late" would charge the kept card now,
   * or the one reason it would charge nothing. Upcoming native bookings only.
   * Optional = older API.
   */
  lateCancelCard?: LateCancelCardOutcome | null;
  /** Proof of a no-show / late-cancel fee taken from the card on file. */
  cardFee?: {
    cents: number;
    state: "charged" | "pending" | "declined" | "not_charged" | "refunded";
    reason: "no_show" | "late_cancel";
    last4: string | null;
    at: string;
  } | null;
  /**
   * The client cancelled inside the cutoff and the shop approves fees first:
   * the fee waits for Charge or Waive. Nothing is charged until Charge.
   * `lapsesAt` = when the card is let go undecided. Optional = older API.
   */
  cardFeeAwaiting?: { cents: number; last4: string | null; since: string; lapsesAt: string } | null;
  /** A waiting fee the barber waived, or that lapsed undecided. Optional = older API. */
  cardFeeWaivedAt?: string | null;
  /**
   * Stripe holds money from this booking (a service payment, a card-on-file
   * fee or an online tip, net of refunds), in the shop's own Stripe account.
   * `payoutsPaused` = Stripe is not paying it out yet. Optional = older API.
   */
  inPayoutBalance?: { payoutsPaused: boolean } | null;
}

/**
 * Load ONE booking in full for the appointment sheet.
 *
 * Deliberately its own round trip rather than fattening the agenda: contact
 * details are the most sensitive thing on a barber's calendar, and a month
 * view pulls up to 2000 rows. They travel only when a sheet is actually
 * opened, for the one booking that was opened.
 */
export async function getAppointmentDetailAction(
  id: string,
  source: "appointment" | "visit",
): Promise<{ ok: boolean; data?: AppointmentDetail; error?: string }> {
  const base = source === "visit" ? "visits" : "appointments";
  const res = await apiGet<AppointmentDetail>(
    `/api/booking/${base}/${encodeURIComponent(id)}/detail`,
  );
  if (!res.ok || !res.data) return { ok: false, error: res.error ?? "failed" };
  return { ok: true, data: res.data };
}

//  Appointment editing

export interface EditContext {
  timezone: string;
  services: { id: string; name: string; durationMin: number }[];
  staff: { id: string; name: string }[];
  /**
   * The shop's ACTIVE add-ons and the services each goes with ([] = every
   * service) - the same rule the API honours (`addOnOffersService`).
   * Optional: an older API answers without it, and the sheet then shows none.
   */
  addOns?: { id: string; name: string; durationMin: number; price: number | null; serviceIds: string[] }[];
  clients: { id: string; name: string; phone: string | null }[];
}

/**
 * Everything the edit sheet needs to prefill, in one round trip: the shop's
 * timezone (wall-clock edits are meaningless without it), the active service
 * and staff lists, and the client book for the explicit change-client search.
 */
export async function getEditContextAction(): Promise<{
  ok: boolean;
  data?: EditContext;
  error?: string;
}> {
  const res = await apiGet<EditContext>("/api/booking/appointments/edit-context");
  if (!res.ok || !res.data) return { ok: false, error: res.error ?? "failed" };
  return { ok: true, data: res.data };
}

export interface EditResult {
  ok: boolean;
  error?: string;
  status?: string;
  /** Acuity mirror outcome: active | failed | unknown | skipped | observed. */
  mirror?: string;
  /**
   * For `external_block`: the block in words, in the SHOP's zone, exactly as
   * the server wrote it. The sheet shows this - it never rebuilds the sentence
   * from parts, and never renders it as markup.
   */
  reason?: string;
  /** For `external_block` / OVERLAP: what to send back to confirm THAT conflict. */
  confirmation?: string;
  /** `OVERLAP` = a confirmable slot_taken; `HELD` = a customer's live hold. */
  code?: string;
  /** For OVERLAP: what the new time sits on, one line each, in the shop's zone. */
  conflicts?: string[];
  /** For OVERLAP: only the turnover buffer is in the way, so no Double-booked tag. */
  bufferOnly?: boolean;
  /** For OVERLAP: the question "Book anyway" asks before it moves the booking. */
  message?: string;
}

/**
 * Save an appointment edit. Sends ONLY the changed fields, so an untouched
 * price or note is never rewritten. The mirror outcome comes straight back so
 * the sheet can be honest when Acuity did not confirm a move.
 */
export async function editAppointmentAction(
  id: string,
  patch: Record<string, unknown>,
): Promise<EditResult> {
  const res = await apiSend<{ status?: string; mirror?: string }>(
    "PATCH",
    `/api/booking/appointments/${encodeURIComponent(id)}`,
    patch,
  );
  if (res.ok) revalidatePath("/dashboard/booking");
  return {
    ok: res.ok,
    error: res.ok ? undefined : (res.error ?? "failed"),
    status: res.data?.status,
    mirror: res.data?.mirror,
    ...(res.reason ? { reason: res.reason } : {}),
    ...(res.confirmation ? { confirmation: res.confirmation } : {}),
    ...(res.code ? { code: res.code } : {}),
    ...(res.conflicts ? { conflicts: res.conflicts } : {}),
    ...(res.bufferOnly ? { bufferOnly: true } : {}),
    ...(res.message ? { message: res.message } : {}),
  };
}

//  Walk-In Mode: the Live Queue board (PR 3)

export interface WalkInServiceView {
  serviceId: string;
  name: string;
  durationMin: number;
  price: number | null;
  sortOrder: number;
}

export interface WalkInEntryRow {
  id: string;
  status: string;
  source: string;
  position: number;
  firstName: string;
  lastName: string | null;
  phone: string | null;
  clientId: string | null;
  note: string | null;
  preferredStaffId: string | null;
  assignedStaffId: string | null;
  appointmentId: string | null;
  quotedWaitMin: number | null;
  joinedAt: string;
  startedAt: string | null;
  completedAt: string | null;
  services: WalkInServiceView[];
  totalDurationMin: number;
  estimate: {
    projectedStaffId: string | null;
    startsAt: string | null;
    waitMin: number | null;
  };
}

export interface WalkInQueueData {
  acceptingNow: boolean;
  now: string;
  entries: WalkInEntryRow[];
  done?: Omit<WalkInEntryRow, "estimate">[];
}

/** The live queue (plus today's finished entries for the Done section).
 *  409 walk_in_disabled is a NORMAL answer - the board renders the
 *  "turned off" state from it, so it is surfaced, not swallowed. */
export async function getWalkInQueueAction(): Promise<{
  ok: boolean;
  data?: WalkInQueueData;
  error?: string;
}> {
  const res = await apiGet<WalkInQueueData>("/api/walk-ins/queue?includeDone=1");
  if (!res.ok || !res.data) return { ok: false, error: res.error ?? "failed" };
  return { ok: true, data: res.data };
}

export type WalkInSimpleAction =
  | "ready"
  | "return"
  | "leave"
  | "no-show"
  | "cancel"
  | "complete";

export async function walkInTransitionAction(
  id: string,
  action: WalkInSimpleAction,
): Promise<Result> {
  const res = await apiSend("POST", `/api/walk-ins/${id}/${action}`);
  return done(res);
}

export async function walkInAssignAction(
  id: string,
  staffId: string,
): Promise<Result> {
  const res = await apiSend("POST", `/api/walk-ins/${id}/assign`, { staffId });
  return done(res);
}

export async function walkInStartAction(
  id: string,
  staffId?: string,
): Promise<Result> {
  const res = await apiSend(
    "POST",
    `/api/walk-ins/${id}/start`,
    staffId ? { staffId } : {},
  );
  return done(res);
}

export async function walkInReorderAction(
  id: string,
  afterEntryId: string | null,
  expectedPosition: number,
): Promise<Result> {
  const res = await apiSend("POST", `/api/walk-ins/${id}/reorder`, {
    afterEntryId,
    expectedPosition,
  });
  return done(res);
}

/** Walk-In Mode settings (manager-gated field-level on the API). */
export async function saveWalkInSettingsAction(input: {
  walkInEnabled?: boolean;
  walkInAcceptingNow?: boolean;
}): Promise<Result> {
  return done(await apiSend("PATCH", "/api/shops/me", input));
}

/**
 * Mint (or ROTATE) the kiosk URL. The raw credential appears exactly once -
 * in this response - because only its hash is stored; rotating kills every
 * tablet holding the old URL at once.
 */
export async function mintWalkInKioskUrlAction(): Promise<{
  ok: boolean;
  url?: string;
  error?: string;
}> {
  const res = await apiSend<{ ok: true; url: string }>(
    "POST",
    "/api/shops/me/walk-in-kiosk-token",
  );
  if (!res.ok || !res.data) return { ok: false, error: res.error ?? "failed" };
  return { ok: true, url: res.data.url };
}

// --- Openings held for a loyalty tier ---------------------------------------------

export type TierKey = "BRONZE" | "SILVER" | "GOLD";

export interface TierOpeningRow {
  id: string;
  staffName: string | null;
  serviceName: string | null;
  startsAt: string;
  endsAt: string;
  minTier: TierKey;
  heldUntil: string;
  state: "held" | "claimed" | "released" | "open";
  recipients: number;
  claimedBy: string | null;
}

/** Who would hear about a hold for this tier - asked before anything is held. */
export async function previewTierOpeningAction(
  minTier: TierKey,
): Promise<{ ok: boolean; members?: number; inApp?: number }> {
  const res = await apiSend<{ members: number; inApp: number }>("POST", "/api/tier-openings/preview", { minTier });
  if (!res.ok || !res.data) return { ok: false };
  return { ok: true, members: res.data.members, inApp: res.data.inApp };
}

/** Hold a slot for a tier and tell its members. `error` is the API's code. */
export async function createTierOpeningAction(input: {
  staffId: string;
  serviceId: string;
  startsAt: string;
  minTier: TierKey;
  holdMinutes: number;
}): Promise<{ ok: boolean; heldUntil?: string; recipients?: number; error?: string }> {
  const res = await apiSend<{ heldUntil: string; recipients: number }>("POST", "/api/tier-openings", input);
  if (!res.ok || !res.data) return { ok: false, error: res.error ?? "failed" };
  revalidatePath("/dashboard/booking");
  return { ok: true, heldUntil: res.data.heldUntil, recipients: res.data.recipients };
}

export async function listTierOpeningsAction(): Promise<{ ok: boolean; openings?: TierOpeningRow[] }> {
  const res = await apiGet<{ openings: TierOpeningRow[] }>("/api/tier-openings");
  if (!res.ok || !res.data) return { ok: false };
  return { ok: true, openings: res.data.openings };
}

/** End a hold early: the slot goes straight back on the booking page. */
export async function releaseTierOpeningAction(id: string): Promise<Result> {
  return done(await apiSend("POST", `/api/tier-openings/${encodeURIComponent(id)}/release`));
}

/* ------------------------------------------------------------------ */
/* Holidays + Special days                                             */
/* ------------------------------------------------------------------ */

/**
 * Add, edit or remove a holiday in ONE server transaction: `removeDates` come
 * off every service first, then `dates` are priced on `serviceIds`, and the
 * shop's name for those dates is set (blank clears it). Nothing half-lands.
 */
export async function saveHolidayAction(input: {
  removeDates?: string[];
  dates?: string[];
  price?: number;
  serviceIds?: string[];
  /** Each service its own price those days (id -> dollars). */
  prices?: Record<string, number>;
  name?: string;
}): Promise<Result> {
  return done(await apiSend("PUT", "/api/booking/holidays", input));
}

export interface SpecialDayRow {
  ruleId: string;
  staffId: string;
  date: string;
  name: string | null;
  price: number;
  cutMin: number;
  firstStart: string | null;
  lastEnd: string | null;
  openings: number;
  booked: number;
  /** Optional: an API from before per-opening prices does not send them. */
  minPrice?: number;
  maxPrice?: number;
}

export async function listSpecialDaysAction(): Promise<{ ok: boolean; specialDays?: SpecialDayRow[] }> {
  const res = await apiGet<{ specialDays: SpecialDayRow[] }>("/api/booking/special-days");
  if (!res.ok || !res.data) return { ok: false };
  return { ok: true, specialDays: res.data.specialDays };
}

/* The LIVE VIEW of one special day (apps/api engines/specialDayView.ts). */

export interface DayViewItem {
  startMin: number;
  endMin: number;
  label: string;
  /** Blocks only: the barber's own block-off, wholly inside this date - openings may replace it. */
  ownBlockId?: string;
}

export interface DayViewOpening {
  id: string;
  startMin: number;
  durationMin: number;
  price: number;
  booked: boolean;
}

export interface DayViewChair {
  staffId: string;
  ruleIds: string[];
  hours: { startMin: number; endMin: number }[];
  openings: DayViewOpening[];
  bookings: DayViewItem[];
  external: DayViewItem[];
  blocks: DayViewItem[];
}

export interface DayView {
  date: string;
  timezone: string;
  bufferMin: number;
  nowMin: number | null;
  name: string | null;
  serviceIds: string[];
  chairs: DayViewChair[];
  basis: string;
}

export interface SaveDayInput {
  date: string;
  name?: string;
  serviceIds: string[];
  chairs: {
    staffId: string;
    openings: { id?: string; startMin: number; durationMin: number; price: number }[];
  }[];
  basis: string;
  requestId?: string;
  /** Openings may replace the barber's own block-off that day (he chose it in the live view). */
  overOwnBlocks?: boolean;
}

export interface SaveDaySummary {
  added: number;
  removed: number;
  repriced: number;
  bookedKept: number;
}

type DayFailure = { ok: false; error: string; message?: string; view?: DayView };

function dayFailure(res: { error?: string; body?: unknown }): DayFailure {
  const b = (res.body ?? {}) as { message?: unknown; view?: unknown };
  return {
    ok: false,
    error: res.error ?? "failed",
    ...(typeof b.message === "string" ? { message: b.message } : {}),
    ...(b.view && typeof b.view === "object" ? { view: b.view as DayView } : {}),
  };
}

/** One date, every chair: what is already there and the special openings. */
export async function getSpecialDayViewAction(date: string): Promise<{ ok: true; view: DayView } | DayFailure> {
  const res = await apiGet<{ view: DayView }>(`/api/booking/special-days/day?date=${encodeURIComponent(date)}`);
  if (!res.ok || !res.data) return dayFailure(res);
  return { ok: true, view: res.data.view };
}

/**
 * Save the live view - one server transaction under the calendar locks. A 409
 * `changed` carries the fresh view; nothing was written.
 */
export async function saveSpecialDayViewAction(
  input: SaveDayInput,
): Promise<{ ok: true; view: DayView; summary: SaveDaySummary; replay: boolean } | DayFailure> {
  const res = await apiSend<{ view: DayView; summary: SaveDaySummary; replay: boolean }>(
    "PUT",
    "/api/booking/special-days/day",
    input,
  );
  if (!res.ok || !res.data) return dayFailure(res);
  revalidatePath("/dashboard/booking");
  return { ok: true, view: res.data.view, summary: res.data.summary, replay: res.data.replay };
}

/** Take special days down. Booked openings stay booked. */
export async function removeSpecialDaysAction(
  ruleIds: string[],
): Promise<{ ok: true; openingsRemoved: number; bookedKept: number } | { ok: false; error: string }> {
  const res = await apiSend<{ openingsRemoved: number; bookedKept: number }>(
    "POST",
    "/api/booking/special-days/remove",
    { ruleIds },
  );
  if (!res.ok || !res.data) return { ok: false, error: res.error ?? "failed" };
  revalidatePath("/dashboard/booking");
  return { ok: true, openingsRemoved: res.data.openingsRemoved, bookedKept: res.data.bookedKept };
}
