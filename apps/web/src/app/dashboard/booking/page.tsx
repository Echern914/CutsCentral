import type { Metadata } from "next";
import { headers } from "next/headers";
import type { BookingModeKey } from "@chairback/config/constants";
import { API_BASE, apiGet } from "@/lib/api";
import { defaultCalendarView } from "@/lib/calendarDefault";
import { DemoTour } from "@/components/tour/DemoTour";
import { BookingManager } from "./BookingManager";
import type { SquareSyncStatus } from "./squareSyncStatus";

export const metadata: Metadata = { title: "Booking" };

export interface BookingShop {
  /** The shop's own domain while it works (verified, page on). Optional = older API. */
  shareDomain?: string | null;
  shareSubdomain?: string | null;
  /** IANA zone (Booking → Settings → Time zone). Optional: an older API payload. */
  timezone?: string;
  /** Already on the wire from /api/shops/me (serializeShop) - the interface
   *  just never declared it. Printed on the QR card. */
  name: string;
  /** Offers & codes is switched on (absent from an older API = off). */
  offersEnabled?: boolean;
  slug: string | null;
  bookingMode: BookingModeKey;
  bookingUrl: string | null;
  /** Legacy whole hours (rounded up); the card uses minutes when answered. */
  bookingLeadHours: number;
  /** Minimum notice in MINUTES. Optional = an older API that answers hours only. */
  bookingLeadMinutes?: number;
  bookingMaxDays: number;
  bookingBufferMin: number;
  /** How close to the start a client may still move it themselves. Optional = older API. */
  rescheduleCutoffHours?: number;
  /** Whether clients may move / cancel online, and until when. Optional = older API. */
  customerCanReschedule?: boolean;
  customerCanCancel?: boolean;
  cancelCutoffHours?: number;
  waitlistEnabled: boolean;
  slotOpenedTextsEnabled: boolean;
  /** "Fill cancellations automatically". Optional = an older API (shown off). */
  autoFillEnabled?: boolean;
  /** Why it could not run right now (codes, config/fillCancellations.ts). Absent = an older API: no card. */
  autoFillBlockers?: string[];
  requireBookingApproval: boolean;
  /** "Join shop" in the customer app waits for the shop's OK. */
  approveNewClients: boolean;
  bookingGroupsFirst: boolean;
  pushReminder24hEnabled: boolean;
  pushReminder2hEnabled: boolean;
  // Walk-In Mode (already on the wire from serializeShop since the domain
  // PR): the Live line tab renders its enabled/off state from these.
  walkInEnabled: boolean;
  walkInAcceptingNow: boolean;
  /** Rewards on = the shop has tiers, so "Offer to a tier" is offered. */
  rewardsEnabled: boolean;
  /**
   * The shop's own policies + the checklist customers tick before booking.
   * Optional so a web deploy ahead of the API renders an empty editor.
   */
  bookingPolicyText?: string | null;
  bookingPolicyChecklist?: string[];
  /** The note every confirmation carries. Optional for the same reason. */
  clientNote?: string | null;
  /** The shop's own email wording. Absent from an older API: the card stays away. */
  confirmEmailSubject?: string | null;
  confirmEmailMessage?: string | null;
  reminderEmailSubject?: string | null;
  reminderEmailMessage?: string | null;
  emailShowPrice?: boolean;
}

/** Live connect status for the branded platform cards. */
export interface ConnectStatus {
  acuityConnected: boolean;
  /** Connected, but Acuity refuses the sign-in: show "Reconnect Acuity", not "Connected". */
  acuityNeedsReconnect: boolean;
  acuityAvailable: boolean;
  squareConnected: boolean;
  squareAvailable: boolean;
  /** What the Square sync actually did (null: an older API, or not connected). */
  squareSync: SquareSyncStatus | null;
}
export interface StaffRow {
  id: string;
  name: string;
  bio: string | null;
  imageUrl: string | null;
  active: boolean;
  sortOrder: number;
}
export interface ServiceRow {
  id: string;
  name: string;
  description: string | null;
  // Per-service booking-card photo (https URL in the public bucket), or null.
  imageUrl: string | null;
  durationMin: number;
  price: number | null;
  // Per-weekday price overrides ({ "0": 55 } = Sunday $55). {} = base every day.
  priceOverrides: Record<string, number>;
  dateOverrides: Record<string, number>;
  /**
   * Per-DATE hours ({"2026-11-24": {w: [{s,e}], staff: []}}): this service's
   * own hours on a chosen date, replacing its usual day. Edited only through
   * the "Change some days" sheet. Optional so a web deploy ahead of the API
   * reads none. `n` is what the shop calls the change ("Thanksgiving week"):
   * its own label, never shown to a client.
   */
  dateHours?: Record<string, { w: { s: number; e: number }[]; staff: string[]; n?: string }>;
  // Per-weekday duration overrides ({ "5": 20 } = Friday 20 min). {} = base.
  durationOverrides: Record<string, number>;
  /**
   * Per-weekday cap on how many of this service may be booked in one
   * shop-local day: {"0": 3} = at most 3 on Sundays. A weekday absent is
   * UNLIMITED. Enforced server-side on the customer paths only.
   */
  dailyLimits: Record<string, number>;
  // Per-weekday available-hours restriction ({ "1": [{ s: 600, e: 840 }] } =
  // "Mondays only 10:00-14:00"). Weekday absent = unrestricted; [] = closed that
  // day. {} = no restriction on any day (the default).
  hoursWindows: Record<string, { s: number; e: number }[]>;
  // Time-of-day price/duration windows ([{s,e,price,durationMin}] in shop-local
  // minutes, e exclusive, every day) layered over the weekday overrides. [] =
  // none (the default for every existing service).
  timeOverrides: { s: number; e: number; price: number | null; durationMin: number | null }[];
  // Calendar color-coding: a SERVICE_COLORS key, or null for no color.
  color: string | null;
  // True = offered by every active barber, kept in sync as staff change (staffIds
  // still lists the current concrete set). False = the hand-picked staffIds.
  offeredByAll: boolean;
  active: boolean;
  /**
   * "public" | "hidden" (config/serviceVisibility.ts). Hidden = only the
   * barber books it. Optional so a web deploy ahead of the API reads public.
   */
  visibility?: string;
  sortOrder: number;
  // Display-only daily slot target driving the calendar day gauge ("Fades 6/8").
  // NOT a cap - the slot engine never reads it, so a 7th booking just reads 7/6.
  // Only consulted while ungrouped; a grouped service uses its group's target.
  dailyTarget: number | null;
  staffIds: string[];
  // Non-null = this service belongs to a group; the group's hoursWindows + booking
  // limits override this service's own. null = ungrouped (the default for every
  // existing service, so zero behavior change).
  serviceGroupId: string | null;
}
/**
 * A group bundles several services under ONE shared set of BOOKING LIMITS
 * (maxPerDay = total bookings/shop-local-day across all members; maxConcurrent =
 * overlapping bookings at once across the group; either null = no cap).
 * serviceIds = current membership. A group does NOT carry hours - those belong to
 * the service and are edited in Services -> Edit.
 */
export interface ServiceGroupRow {
  id: string;
  name: string;
  maxPerDay: number | null;
  maxConcurrent: number | null;
  // Display-only daily slot target for the calendar day gauge, counted across
  // all member services. NOT a cap - see maxPerDay for the enforced ceiling.
  dailyTarget: number | null;
  active: boolean;
  sortOrder: number;
  serviceIds: string[];
}
export interface AddOnRow {
  id: string;
  name: string;
  durationMin: number;
  price: number | null;
  // [] = offered on every service; non-empty = only with those services.
  serviceIds: string[];
  active: boolean;
  sortOrder: number;
}
/** One question this shop asks a customer at booking. */
export interface BookingQuestionRow {
  id: string;
  label: string;
  helpText: string | null;
  kind: "text" | "textarea" | "address" | "select" | "phone" | "email" | "number";
  required: boolean;
  options: string[];
  /** [] = asked on every service; non-empty = only these. */
  serviceIds: string[];
  sortOrder: number;
  active: boolean;
  /** Non-null = it came from the business type's suggestions. */
  templateKey: string | null;
}

/**
 * One row of the barber's day-agenda calendar. Normalized on the server from
 * EITHER a native `Appointment` or a synced `Visit` (see /api/booking/agenda), so
 * the calendar renders identically regardless of how the shop takes bookings.
 * `source` gates the row actions: only native ("appointment") rows can be
 * marked done / no-show / canceled here; synced ("visit") rows are read-only.
 */
export interface AgendaRow {
  id: string;
  source: "appointment" | "visit" | "block";
  /**
   * A synced Acuity/Square booking shown on a NATIVE shop's calendar (a shop
   * mid-transition). Read-only like any visit row, but badged so the barber
   * knows where it came from — and why that time is blocked for native booking.
   */
  syncedExternal?: boolean;
  /**
   * Booked INTO one of the barber's specials (a targeted slot): a chip by the
   * client's name. Native appointment rows only. Cleared when the CUSTOMER
   * moves it to a regular time through their manage link.
   */
  special?: boolean;
  /**
   * That special starts outside the barber's regular hours, so the chip says
   * "After hours" rather than "Special". Only ever true when `special` is.
   */
  afterHours?: boolean;
  premium?: boolean;
  /**
   * Booked OVER another booking on purpose ("Book anyway"). The card says
   * "Double-booked" so a deliberate double is never read as an ordinary slot.
   * Native appointment rows only.
   */
  doubleBooked?: boolean;
  /**
   * Block rows only: how many IDENTICAL external blocks this row stands for.
   * 1 (or absent) is the normal case. Higher means the external calendar holds
   * several byte-identical blocks for the same span — shown as a "×N" chip
   * rather than N indistinguishable bands down the day.
   */
  duplicateCount?: number;
  start: string; // ISO
  end: string | null; // ISO
  clientName: string; // for a block: the reason (or "Blocked")
  /**
   * A native block only: the services it stops. [] or absent = the whole
   * chair; a list = only those, and the chair is open for everything else.
   */
  blockServiceIds?: string[];
  /** A native block only: "All services", or "Shape-up and Kids' cut only". */
  blockScope?: string;
  /** Bare Instagram handle of the row's own client (never a group booker's). */
  clientInstagram?: string | null;
  serviceName: string | null;
  // Ids the edit sheet prefills from. Absent on visit/block rows, which are
  // never editable here.
  serviceId?: string | null;
  staffId?: string | null;
  /** Barber's private note on THIS booking (never the client's profile note). */
  notes?: string | null;
  /** The client wrote something when booking. The words live in the details. */
  clientNote?: boolean;
  serviceColor: string | null; // SERVICE_COLORS key for the calendar accent
  price: number | null;
  status: "pending" | "upcoming" | "completed" | "canceled" | "no_show" | "blocked";
  // Non-null = part of a recurring series (drives the ↻ badge + cancel-scope menu).
  seriesId?: string | null;
  // Check-in sub-state of an upcoming native appointment (live pill:
  // Booked -> En route -> Arrived). null/absent on visit + block rows.
  checkInStatus?: "en_route" | "arrived" | null;
  etaMinutes?: number | null;
  runningLate?: boolean;
  // Nudge affordance: false = client has no push device ("Notifications off");
  // nudgesSent/nudgeLimit drive the remaining-nudges state (max 2, server-enforced).
  hasPush?: boolean;
  nudgesSent?: number;
  nudgeLimit?: number;
  // For the Apply-reward action (redeem is client-keyed).
  clientId?: string | null;
  // Cheapest reward the row's client can afford right now (rewards shops only).
  // Drives "Reward ready - apply to this visit?" Apply/Skip on the row.
  rewardReady?: { rewardId: string; rewardName: string; punchCost: number } | null;
  // Which AgendaCategory this row counts toward on the day gauge. null =
  // uncategorized (a block, or a synced visit whose service name matched
  // nothing); those still count in the "All" total.
  categoryId?: string | null;
  // Add-ons chosen at booking. Names only — their price is already folded into
  // `price`, so the checkout itemises them without ever re-adding them.
  addOns?: { id: string; name: string }[];
  // Chair-side checkout. `paid` = dollars collected in person (null = not
  // checked out yet), `prepaid` = dollars Stripe already holds. They never
  // overlap, so what the chair still owes is price - prepaid - (paid ?? 0).
  paid?: number | null;
  paidMethod?: string | null;
  prepaid?: number;
  // Tip dollars left on this booking (online and recorded), for the day's
  // "+ $40 tips". Absent = no tip.
  tip?: number;
  // A card is kept that a no-show fee could be charged to: the card's
  // No-show opens the sheet's confirm (charge or no fee). Absent = none.
  cardKept?: true;
}

/**
 * One bucket of the calendar day gauge: an active service group, or an active
 * UNGROUPED service. `target` is the barber's display-only daily slot target -
 * null means this bucket shows a plain count instead of a fraction.
 */
export interface AgendaCategory {
  id: string;
  name: string;
  target: number | null;
}

export interface AgendaResponse {
  agenda: AgendaRow[];
  source: "appointment" | "visit";
  timezone: string;
  // Absent on a cached/older payload - the calendar treats that as "no
  // categories", falling back to the plain appointment count.
  categories?: AgendaCategory[];
  /**
   * The window this payload covers (ISO instants), as the API resolved it.
   * Optional because an older cached payload predates it: without a window the
   * calendar merges additively and never retracts, which is exactly how it
   * behaved before - stale, but never wrongly blank.
   */
  from?: string;
  to?: string;
  /**
   * The answer hit a server row cap, so a row's absence proves nothing. The
   * calendar merges additively when this is set rather than retracting rows it
   * would otherwise conclude were cancelled.
   */
  truncated?: boolean;
}

/** One person waiting for a spot (barber-facing). */
export interface WaitlistRow {
  id: string;
  firstName: string;
  lastName: string | null;
  phone: string | null;
  email: string | null;
  serviceName: string | null;
  staffName: string | null;
  preferredTime: string | null;
  note: string | null;
  status: "WAITING" | "CONTACTED" | "BOOKED" | "REMOVED";
  createdAt: string;
}

export default async function BookingPage({
  searchParams,
}: {
  // `?tab=Appointments` lets the dashboard's "Book appointment" CTA land on the
  // calendar instead of the default Settings tab. An unknown or absent value
  // falls back to the default, so a stale or hand-typed link can't render blank.
  // `?appointment=<id>&day=YYYY-MM-DD` is a barber alert's link: open that
  // booking, on its day. `day` (and `view=day`) are also where the calendar
  // keeps the day being looked at, so a refresh reopens on it.
  searchParams?: { tab?: string; appointment?: string; day?: string; view?: string };
}) {
  // The month calendar loads the current month on first paint (with a week of
  // padding on each side so the visible grid's leading/trailing days are filled),
  // then fetches other months on demand via getAgendaAction as the barber pages.
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  const agendaFrom = new Date(monthStart.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const agendaTo = new Date(monthEnd.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();

  const [
    shopRes,
    staffRes,
    servicesRes,
    groupsRes,
    addOnsRes,
    questionsRes,
    agendaRes,
    waitlistRes,
    acuityRes,
    squareRes,
  ] =
    await Promise.all([
      apiGet<BookingShop>("/api/shops/me"),
      apiGet<{ staff: StaffRow[] }>("/api/booking/staff"),
      apiGet<{ services: ServiceRow[]; holidayNames?: Record<string, string> }>("/api/booking/services"),
      apiGet<{ groups: ServiceGroupRow[] }>("/api/booking/groups"),
      apiGet<{ addOns: AddOnRow[] }>("/api/booking/addons"),
      apiGet<{ questions: BookingQuestionRow[] }>("/api/booking/questions"),
      apiGet<AgendaResponse>(
        `/api/booking/agenda?from=${encodeURIComponent(agendaFrom)}&to=${encodeURIComponent(agendaTo)}`,
      ),
      apiGet<{ waitlist: WaitlistRow[]; waitingCount: number }>("/api/dashboard/waitlist"),
      // Connect status for the branded cards. These can 404/503 when a platform
      // isn't configured; treat any non-ok as "not connected / unavailable".
      apiGet<{ connected: boolean; needsReconnect?: boolean }>("/api/acuity/oauth/status"),
      apiGet<{ connected: boolean; available: boolean } & Partial<SquareSyncStatus>>(
        "/api/square/oauth/status",
      ),
    ]);

  if (!shopRes.ok || !shopRes.data) {
    return <main className="p-8 text-muted">Could not load your booking setup.</main>;
  }

  const connect: ConnectStatus = {
    acuityConnected: Boolean(acuityRes.data?.connected),
    acuityNeedsReconnect: Boolean(acuityRes.data?.needsReconnect),
    // Acuity has no "available" flag (it's always configured); treat reachable as available.
    acuityAvailable: acuityRes.ok,
    squareConnected: Boolean(squareRes.data?.connected),
    squareAvailable: Boolean(squareRes.data?.available),
    squareSync:
      squareRes.data?.connected && typeof squareRes.data.importedVisits === "number"
        ? {
            backfilledAt: squareRes.data.backfilledAt ?? null,
            lastSyncedAt: squareRes.data.lastSyncedAt ?? null,
            lastSyncError: squareRes.data.lastSyncError ?? null,
            importedVisits: squareRes.data.importedVisits,
          }
        : null,
  };

  return (
    <main className="mx-auto w-full max-w-4xl px-5 py-8 lg:has-[[data-qa=week-view]]:max-w-[96rem]">
      {/* Barber-side guided tour — anchors live inside BookingManager. */}
      <DemoTour tour="dashboard" route="agenda" />
      <header className="mb-6">
        <h1 className="font-display text-3xl tracking-tight">Booking</h1>
        <p className="mt-1 text-sm text-muted">
          Run your own online booking: add your staff, services, and hours, then
          flip booking on. Customers book real times at your page and earn loyalty
          automatically.
        </p>
      </header>
      <BookingManager
        shop={shopRes.data}
        initialTab={searchParams?.tab}
        openAppointmentId={searchParams?.appointment}
        openDay={searchParams?.day}
        openView={
          searchParams?.view === "day" || searchParams?.view === "week" || searchParams?.view === "month"
            ? searchParams.view
            : undefined
        }
        defaultView={defaultCalendarView(headers().get("user-agent"))}
        appBase={process.env.APP_BASE_URL ?? ""}
        apiBase={API_BASE}
        connect={connect}
        initialStaff={staffRes.data?.staff ?? []}
        initialServices={servicesRes.data?.services ?? []}
        holidayNames={servicesRes.data?.holidayNames ?? {}}
        initialServiceGroups={groupsRes.data?.groups ?? []}
        initialAddOns={addOnsRes.data?.addOns ?? []}
        initialQuestions={questionsRes.data?.questions ?? []}
        initialAgenda={
          agendaRes.data ?? {
            agenda: [],
            source: shopRes.data.bookingMode === "native" ? "appointment" : "visit",
            timezone: "America/New_York",
          }
        }
        initialWaitlist={waitlistRes.data?.waitlist ?? []}
      />
    </main>
  );
}
