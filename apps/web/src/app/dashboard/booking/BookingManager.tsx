"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
  type MutableRefObject,
  type ReactNode,
} from "react";
import { SERVICE_COLORS, SERVICE_COLOR_KEYS, serviceColorHex } from "@chairback/config/constants";
import { cap, useVocab } from "@/components/VocabProvider";
import { zonedDateKey, zonedWallTimeToUtc } from "@chairback/config/time";
import { parseWeeklyHours, type HoursWindow as PastedWindow } from "@chairback/config/clientImportParse";
import { Card, CardHeader } from "@/components/ui/Card";
import { FormError } from "@/components/ui/FormError";
import { LoadFailed } from "@/components/ui/LoadFailed";
import { loadAction, type LoadFailure } from "@/lib/loadAction";
import { targetedSlotHoursConflicts } from "./targetedSlotHoursConflicts";
import { NumberField } from "@/components/ui/NumberField";
import { useToast } from "@/components/ui/Toast";
import { BookingQuestionsCard } from "./BookingQuestionsCard";
import { BookingPolicyCard } from "./BookingPolicyCard";
import { ClientEmailsCard, EMAILS_LEAVE_MESSAGE } from "./ClientEmailsCard";
import { ClientNoteCard } from "./ClientNoteCard";
import { FillCancellationsCard } from "./FillCancellationsCard";
import { useDemoTour } from "@/components/tour/state";
import { useUrlTab } from "./useUrlTab";
import {
  SERVICES_SECTIONS,
  SERVICES_SECTION_OPTIONS,
  asServicesSection,
  menuSections,
  type ServicesSection,
} from "./servicesMenu";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { cn } from "@/lib/cn";
import { useLeaveGuard } from "@/lib/useLeaveGuard";
import type {
  AddOnRow,
  BookingQuestionRow,
  AgendaResponse,
  BookingShop,
  ConnectStatus,
  ServiceGroupRow,
  ServiceRow,
  StaffRow,
  WaitlistRow,
} from "./page";
import { BookingCalendar } from "./BookingCalendar";
import { UnfinishedBookings } from "./UnfinishedBookings";
import { ConflictInbox, ConflictTabBadge, useUnresolvedConflictCount } from "./ConflictInbox";
import { ShopQrCard } from "./ShopQrCard";
import { NoBookingLinkBanner } from "./NoBookingLinkBanner";
import { HolidayPricing } from "./HolidayPricing";
import { SpecialDayCard } from "./SpecialDayCard";
import { LiveDayView } from "./LiveDayView";
import { SpecialDatesList, ToolShell, type AddKind } from "./SpecialDatesList";
import { buildSpecialDates, byMonth, type SpecialDateEntry } from "./specialDateRows";
import { ServiceDatesSheet } from "./ServiceDatesSheet";
import { ConnectPlatforms } from "./ConnectPlatforms";
import { AcuityCalendarMap } from "./AcuityCalendarMap";
import { AcuityServiceImport } from "./AcuityServiceImport";
import { PasteMenu } from "./PasteMenu";
import { ShopTimezoneCard } from "./ShopTimezoneCard";
import { Sheet } from "./AppointmentForm";
import { StaffEditSheet } from "./StaffEditSheet";
import { useJustSaved } from "./justSaved";
import { TimeSelect } from "@/components/ui/TimeSelect";
import { ImageField } from "../site/ImageField";
import { Segmented } from "@/components/ui/Segmented";
import { WaitlistBoard } from "./WaitlistBoard";
import { useWaitlistBookHandoff } from "./useWaitlistBookHandoff";
import { WalkInQueueBoard } from "./WalkInQueueBoard";
import { WalkInSettingsCard } from "./WalkInSettingsCard";
import {
  bulkDeleteTargetedSlotsAction,
  createAddOnAction,
  createServiceAction,
  createServiceGroupAction,
  createStaffAction,
  createTargetedScheduleAction,
  createTargetedSlotAction,
  deleteAddOnAction,
  deleteServiceGroupAction,
  deleteStaffAction,
  deleteTargetedSlotAction,
  deleteTargetedSlotRuleAction,
  type AvailabilityData,
  getAvailabilityAction,
  duplicateTargetedRuleAction,
  duplicateTargetedSlotAction,
  listSpecialDaysAction,
  listTargetedSlotsAction,
  saveAvailabilityAction,
  saveBookingSettingsAction,
  updateAddOnAction,
  updateServiceAction,
  updateServiceGroupAction,
  updateTargetedSlotAction,
  updateTargetedSlotRuleAction,
  type ServiceGroupInput,
  type TargetedSlotRow,
  type TargetedSlotRuleRow,
  type RuleScheduleTime,
  type SpecialDayRow,
} from "./actions";

import {
  MinutesField,
  MinutesNumberField,
  MoneyField,
} from "@/components/ui/UnitField";
import { TargetedSlotCard } from "./TargetedSlotCard";
import { ServiceCard, serviceSummary } from "./ServiceCard";
import { GoRow, InfoRow, ServiceOwnActions, SettingGroup, SettingRow, SwitchRow } from "./ServicePage";
import { copyText } from "@/lib/contactUri";
import {
  addOnsValue,
  byDayValue,
  byTimeValue,
  colorValue,
  datePricesValue,
  detailsValue,
  limitsValue,
  whoValue,
} from "./serviceRowValues";
import { ServiceOrderList, inSavedOrder } from "./ServiceOrder";
import { isHiddenService } from "@chairback/config/serviceVisibility";
import { shareLinks } from "@chairback/config/bookingLinks";
import { RESCHEDULE_CUTOFF_MAX_HOURS, formatCutoffHours } from "@chairback/config/rescheduleCutoff";
import { CANCEL_CUTOFF_MAX_HOURS } from "@chairback/config/customerChangeRules";
import {
  bufferOptions,
  cutoffOptions,
  describeBuffer,
  describeLead,
  describeMaxDays,
  leadMinutesToLegacyHours,
  leadOptions,
  maxDaysOptions,
  type RuleOption,
} from "@chairback/config/bookingRuleUnits";
import { UpgradeRules } from "./UpgradeRules";
import {
  MAX_ADD_ON_MINUTES,
  MAX_SERVICE_MINUTES,
  MIN_SERVICE_MINUTES,
  formatPrice,
  parseDuration,
  parsePrice,
} from "@/lib/serviceFields";

const field =
  "min-h-[44px] w-full rounded-xl border border-subtle-strong bg-charcoal-800 px-3 py-2 text-sm text-offwhite placeholder:text-muted outline-none focus:border-gold/50";
const labelCls = "text-xs text-muted";
// A group's name over its services in the menu.
const menuGroupCls = "text-xs font-semibold uppercase tracking-wide text-muted";


// Order is the order a barber needs them in: the day's book first, the things
// that shape it next, the one-time configuration last. Settings led for
// historical reasons - it was the first tab that existed - so opening Booking
// always landed on shop config instead of on today's appointments.
// Kept in step with BOOKING_TABS in @chairback/config (the registry pins the
// ?tab= deep links against that list).
const tabs = ["Appointments", "Waitlist", "Walk-ins", "Conflicts", "Staff", "Services", "Settings"] as const;
type Tab = (typeof tabs)[number];

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/**
 * Curated color picker for a service's calendar color. A row of swatches from
 * SERVICE_COLORS + a "None" option; the selected one gets a ring. Stores the
 * palette KEY (or null). Used in the service editor.
 */
function ColorSwatchPicker({
  value,
  onChange,
}: {
  value: string | null;
  onChange: (next: string | null) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={() => onChange(null)}
        title="No color"
        aria-label="No color"
        aria-pressed={value === null}
        className={cn(
          "grid h-7 w-7 place-items-center rounded-full border border-subtle text-[10px] text-muted transition-transform",
          value === null ? "ring-2 ring-gold ring-offset-2 ring-offset-charcoal-800" : "hover:scale-110",
        )}
      >
        ✕
      </button>
      {SERVICE_COLOR_KEYS.map((key) => {
        const c = SERVICE_COLORS[key];
        const selected = value === key;
        return (
          <button
            key={key}
            type="button"
            onClick={() => onChange(key)}
            title={c.label}
            aria-label={c.label}
            aria-pressed={selected}
            style={{ backgroundColor: c.hex }}
            className={cn(
              "h-7 w-7 rounded-full transition-transform",
              selected ? "ring-2 ring-gold ring-offset-2 ring-offset-charcoal-800" : "hover:scale-110",
            )}
          />
        );
      })}
    </div>
  );
}

// State the open deferred-save editor reports to the collapse / switch-group /
// tab-switch guards: prompt on dirty, and IGNORE the tap while a save is in
// flight (unmounting mid-flight would both cry wolf — dirty stays true until
// the action resolves — and, on a failed save, discard the draft the failure
// toast promises is still there).
type EditorGuardState = { dirty: boolean; saving: boolean };

// The leave guard (beforeunload + Link-click + server-action-submit
// interception) lives in @/lib/useLeaveGuard now, shared with PageEditor and
// any other deferred-save editor.

export function BookingManager({
  shop,
  initialTab,
  appBase,
  apiBase,
  connect,
  initialStaff,
  initialServices,
  holidayNames,
  initialServiceGroups,
  initialAddOns,
  initialQuestions,
  openAppointmentId,
  openDay,
  openView,
  defaultView,
  initialAgenda,
  initialWaitlist,
}: {
  shop: BookingShop;
  /** Raw `?tab=` value; validated against `tabs` before it's trusted. */
  initialTab?: string;
  appBase: string;
  apiBase: string;
  connect: ConnectStatus;
  initialStaff: StaffRow[];
  initialServices: ServiceRow[];
  /** The shop's names for its holiday dates (Holiday pricing card). */
  holidayNames?: Record<string, string>;
  initialServiceGroups: ServiceGroupRow[];
  initialAddOns: AddOnRow[];
  initialQuestions: BookingQuestionRow[];
  /** A booking to open on arrival, from a barber alert's deep link. */
  openAppointmentId?: string;
  /** Its shop-local day (YYYY-MM-DD), so the calendar opens on it. */
  openDay?: string;
  /** The view the address says the calendar was on. */
  openView?: "day" | "week" | "month";
  /** What it opens on when the address names none: Week on a computer. */
  defaultView?: "week" | "month";
  initialAgenda: AgendaResponse;
  initialWaitlist: WaitlistRow[];
}) {
  const { toast } = useToast();
  // Narrow the untrusted query value to a real tab; anything else (typo, stale
  // link) falls back to the default rather than rendering nothing.
  const [tab, setTab] = useState<Tab>(() =>
    // Default is the book, not the config. ?tab= still wins when present, so
    // the existing deep links (QuickActions, a client's upcoming visits) are
    // unaffected - they already point at Appointments.
    tabs.includes(initialTab as Tab) ? (initialTab as Tab) : "Appointments",
  );
  // What the owner OPENS to look at their own booking page: always
  // getchairback.com, where their session is. What they HAND OUT (the link
  // they copy, the share sheet, the QR code): the shop's own domain when it
  // has a working one.
  const previewUrl = `${appBase}/book/${shop.slug ?? "your-shop"}`;
  const bookUrl = shareLinks(shop, appBase).book ?? previewUrl;
  const needsSetup = initialStaff.length === 0 || initialServices.length === 0;

  // How many double-booked chairs are waiting, for the tab badge. Fetched on
  // MOUNT (see the hook) so the count is there before anyone finds the tab.
  const [unresolvedConflicts, setUnresolvedConflicts] = useUnresolvedConflictCount();

  // Dirty-check registered by the OPEN service-group editor (null = none open).
  // Group edits persist only on Save, and switching tabs unmounts the Services
  // tab — without this guard a mid-configuration tab tap silently discarded
  // every unsaved hours window (the "I spent so much time doing it all over"
  // trap, same class #128 fixed for the old Hours tab).
  const groupUnsavedRef = useRef<(() => EditorGuardState) | null>(null);
  // The same, for wording being written on the Settings tab's email card.
  const emailsUnsavedRef = useRef<(() => EditorGuardState) | null>(null);
  // An Acuity or Square calendar feeds this shop bookings of its own.
  const synced = connect.acuityConnected || connect.squareConnected;

  // "Book appointment" on the Waitlist tab, where the calendar isn't mounted
  // to hear it: switch to the calendar and hand the entry over.
  const switchTabRef = useRef<(next: Tab) => void>(() => {});
  const waitlistHandoff = useWaitlistBookHandoff(tab === "Appointments", () =>
    switchTabRef.current("Appointments"),
  );

  function switchTab(next: Tab): boolean {
    if (next === tab) return true;
    // At most one is set: each lives on its own tab, and only one is mounted.
    const st = groupUnsavedRef.current?.() ?? emailsUnsavedRef.current?.();
    const leaving = groupUnsavedRef.current
      ? "You have unsaved group edits. Leave and lose them?"
      : EMAILS_LEAVE_MESSAGE;
    // Mid-save: ignore the tap. Unmounting now would prompt about edits that
    // are already on the wire (dirty clears only when the action resolves) —
    // and if that save then failed, the draft the toast promises is kept
    // would already be gone. The save settles within a beat; tap again.
    if (st?.saving) return false;
    if (st?.dirty && !window.confirm(leaving)) return false;
    setTab(next);
    return true;
  }

  switchTabRef.current = switchTab;

  // A link to another tab of THIS page (the "Everything else" menu, the
  // Assistant) switches to it, and the address follows the tab bar.
  useUrlTab({ tabs, current: tab, onRequest: switchTab });

  // Dashboard demo tour: its steps on this page live behind tabs, so follow
  // the tour by switching to the tab that hosts the active step's anchor —
  // through switchTab, so an active tour can't silently discard a dirty
  // editor's draft (the one caller that used to bypass the guard).
  const { stepId: dashTourStepId } = useDemoTour("dashboard");
  useEffect(() => {
    if (dashTourStepId === "dash-agenda") switchTab("Appointments");
    else if (dashTourStepId === "dash-services") switchTab("Services");
    // switchTab is redefined per render but reads current state; the effect
    // only needs to run when the tour step changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dashTourStepId]);

  return (
    <div className="flex flex-col gap-5">
      {shop.bookingMode === "native" && needsSetup && (
        <Card className="border-gold/30 bg-gold/5 px-5 py-4">
          <p className="text-sm text-gold">
            Booking is on, but you need at least one staff member and one service
            before customers can book. Add them in the tabs below.
          </p>
        </Card>
      )}

      {/* Any external mode with no link = a public page with no way to book
          (Acuity/Square sync appointments but store no booking-site URL — the
          Book button opens Shop.bookingUrl). Nudge the barber to paste their
          link OR switch to ChairBack's own booking. */}
      {shop.bookingMode !== "native" && !shop.bookingUrl && (
        <NoBookingLinkBanner
          mode={shop.bookingMode}
          onOpenSettings={tab === "Settings" ? null : () => void switchTab("Settings")}
        />
      )}

      <div className="flex items-center gap-1 overflow-x-auto">
        {tabs.map((t) => (
          <button
            key={t}
            onClick={() => switchTab(t)}
            className={cn(
              "flex shrink-0 items-center gap-1.5 rounded-xl px-4 py-1.5 text-sm font-medium transition-colors duration-150 ease-out",
              tab === t
                ? "bg-gold/15 text-gold"
                : "text-muted hover:bg-charcoal-700 hover:text-offwhite",
            )}
          >
            {t}
            {/* 🔴 THE ENTRY POINT. A double-booked chair is only useful if
                somebody notices it, so the count sits on the tab itself rather
                than waiting to be found. Renders nothing at zero. */}
            {t === "Conflicts" && <ConflictTabBadge count={unresolvedConflicts} />}
          </button>
        ))}
      </div>

      {tab === "Conflicts" && <ConflictInbox onUnresolvedCount={setUnresolvedConflicts} />}

      {tab === "Settings" && (
        <div className="flex flex-col gap-5">
          <SettingsTab
            shop={shop}
            bookUrl={bookUrl}
            previewUrl={previewUrl}
            connect={connect}
            apiBase={apiBase}
            toast={toast}
          />
          {/* Set from the owner's device at setup; put right here. */}
          {shop.timezone && <ShopTimezoneCard current={shop.timezone} />}
          {/* What the booking form asks. Lives with the other booking settings
              because that is what it is - and only matters for the shops whose
              job needs more than a name (a mobile mechanic's address, the
              vehicle he is quoting). */}
          <BookingQuestionsCard
            initial={initialQuestions}
            services={initialServices}
            toast={toast}
          />
          {/* The shop's own policies and the checklist customers tick on the
              booking page's last step. Blank = nothing shown. */}
          <BookingPolicyCard
            initialText={shop.bookingPolicyText ?? null}
            initialChecklist={shop.bookingPolicyChecklist ?? []}
            toast={toast}
          />
          {/* What every confirmation says after booking - "Please arrive 10
              minutes early". Blank = nothing shown. */}
          <ClientNoteCard shopName={shop.name} initialNote={shop.clientNote ?? null} toast={toast} />
          {/* The emails those confirmations go out in: their own subject and
              message, and the price. Not drawn for an API that can't save it,
              or for a shop that only links out: we email none of its clients. */}
          {shop.emailShowPrice !== undefined && (shop.bookingMode !== "link" || synced) && (
            <ClientEmailsCard
              calendar={shop.bookingMode !== "native" ? "elsewhere" : synced ? "both" : "here"}
              initial={{
                confirmEmailSubject: shop.confirmEmailSubject ?? null,
                confirmEmailMessage: shop.confirmEmailMessage ?? null,
                reminderEmailSubject: shop.reminderEmailSubject ?? null,
                reminderEmailMessage: shop.reminderEmailMessage ?? null,
                emailShowPrice: shop.emailShowPrice,
              }}
              toast={toast}
              unsavedRef={emailsUnsavedRef}
            />
          )}
        </div>
      )}
      {tab === "Staff" && <StaffTab initial={initialStaff} toast={toast} />}
      {tab === "Services" && (
        /* data-tour: keep in sync with packages/config/src/demoTour.ts */
        <div data-tour="booking-setup">
          <ServicesTab
            initial={initialServices}
            holidayNames={holidayNames}
            staff={initialStaff}
            initialServiceGroups={initialServiceGroups}
            initialAddOns={initialAddOns}
            timezone={initialAgenda.timezone}
            toast={toast}
            groupUnsavedRef={groupUnsavedRef}
            acuityConnected={connect.acuityConnected}
          />
        </div>
      )}
      {tab === "Waitlist" && (
        <WaitlistBoard
          staff={initialStaff}
          services={initialServices}
          timezone={initialAgenda.timezone}
          toast={toast}
        />
      )}
      {tab === "Walk-ins" && (
        <WalkInQueueBoard
          staff={initialStaff}
          walkInEnabled={shop.walkInEnabled}
          timezone={initialAgenda.timezone}
          toast={toast}
        />
      )}
      {tab === "Appointments" && (
        <div className="flex flex-col gap-4">
          {/* Clients whose payment hold ran out before they finished: they may
              think they're booked. Renders nothing when there is nobody. Mounted
              here, not inside the calendar, so the calendar's tests (which mock
              ./actions export by export) never meet it. */}
          <UnfinishedBookings isNative={shop.bookingMode === "native"} toast={toast} />
          <div data-tour="agenda">
            <BookingCalendar
              initial={initialAgenda}
              initialWaitlist={initialWaitlist}
              onOpenWaitlist={() => switchTab("Waitlist")}
              isNative={shop.bookingMode === "native"}
              acuityConnected={connect.acuityConnected}
              staff={initialStaff}
              services={initialServices}
              addOns={initialAddOns}
              toast={toast}
              openAppointmentId={openAppointmentId}
              openDay={openDay}
              openView={openView}
              defaultView={defaultView}
              tierOpenings={shop.rewardsEnabled}
              offersEnabled={Boolean(shop.offersEnabled)}
              pendingWaitlistBooking={waitlistHandoff.pending}
              onPendingWaitlistBookingTaken={waitlistHandoff.taken}
            />
          </div>
        </div>
      )}
    </div>
  );
}

type Toast = (msg: string, kind?: "success" | "error") => void;

//  Settings

/** The client-change fields a save sends - each only when the API answered it. */
function clientChangeFields(
  moves: boolean | null,
  cancels: boolean | null,
  cancelHours: number | null,
): { customerCanReschedule?: boolean; customerCanCancel?: boolean; cancelCutoffHours?: number } {
  return {
    ...(moves !== null ? { customerCanReschedule: moves } : {}),
    ...(cancels !== null ? { customerCanCancel: cancels } : {}),
    ...(cancelHours !== null ? { cancelCutoffHours: cancelHours } : {}),
  };
}

/**
 * One booking rule as a dropdown whose every choice says its unit ("15
 * minutes", "2 hours", "1 week"), with the sentence that explains it beneath.
 * It replaced bare number boxes ("Min notice (hours, 0 to 720)"): a barber
 * typed 15 meaning minutes and got 15 hours. The options come from
 * config/bookingRuleUnits.ts and always include the shop's current value, so
 * opening the card and saving never silently changes a rule.
 */
function RuleSelect({
  label,
  value,
  options,
  onChange,
  helpId,
  help,
}: {
  label: string;
  value: number;
  options: RuleOption[];
  onChange: (n: number) => void;
  helpId: string;
  help: string;
}) {
  return (
    <label className="block min-w-0">
      <span className={labelCls}>{label}</span>
      <select
        className={field}
        value={String(value)}
        onChange={(e) => onChange(Number(e.target.value))}
        aria-describedby={helpId}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <p id={helpId} className="mt-1 text-[11px] text-muted">
        {help}
      </p>
    </label>
  );
}

/**
 * One "Clients can ... online" rule in Booking rules: the switch (saves on its
 * own, like every other switch on this page) and the cutoff dropdown (saved
 * with the booking rules). Either half is left out when the API never
 * answered it.
 */
function ClientChangeRule({
  title,
  on,
  onToggle,
  pending,
  hours,
  onHours,
  hoursOptions,
  hoursLabel,
  helpId,
  help,
  always,
  footer,
}: {
  title: string;
  on: boolean | null;
  onToggle: () => void;
  pending: boolean;
  hours: number | null;
  onHours: (n: number) => void;
  hoursOptions: RuleOption[];
  hoursLabel: string;
  helpId: string;
  help: string;
  always: string;
  footer?: ReactNode;
}) {
  return (
    <div className="border-b border-subtle px-3.5 py-3 last:border-b-0">
      <div className="flex items-center justify-between gap-4">
        <p className="min-w-0 text-sm text-offwhite">{title}</p>
        {on !== null && (
          <button
            type="button"
            role="switch"
            aria-checked={on}
            aria-label={title}
            onClick={onToggle}
            disabled={pending}
            className={cn(
              "min-h-[44px] shrink-0 rounded-md px-4 text-xs font-medium transition-colors duration-150 ease-out disabled:opacity-50",
              on
                ? "bg-emerald-soft/15 text-emerald-soft"
                : "border border-subtle text-muted hover:bg-charcoal-700",
            )}
          >
            {on ? "On" : "Off"}
          </button>
        )}
      </div>
      {hours !== null && on !== false && (
        <label className="mt-3 block min-w-0 sm:max-w-sm">
          <span className={labelCls}>{hoursLabel}</span>
          <select
            className={field}
            value={String(hours)}
            onChange={(e) => onHours(Number(e.target.value))}
            aria-describedby={helpId}
          >
            {hoursOptions.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
      )}
      <p id={helpId} className="mt-2 text-[11px] text-muted">
        {help} {always}
      </p>
      {footer && <p className="mt-1 text-[11px] text-muted">{footer}</p>}
    </div>
  );
}

export function SettingsTab({
  shop,
  bookUrl,
  previewUrl = bookUrl,
  connect,
  apiBase,
  toast,
}: {
  shop: BookingShop;
  /** The link the owner hands out: shown, copied and put in the QR code. */
  bookUrl: string;
  /**
   * The link the owner OPENS to look at their own booking page. Always on
   * getchairback.com, where their session is - never the shop's own domain.
   */
  previewUrl?: string;
  connect: ConnectStatus;
  apiBase: string;
  toast: Toast;
}) {
  const [mode, setMode] = useState(shop.bookingMode);
  const [bookingUrl, setBookingUrl] = useState(shop.bookingUrl ?? "");
  // Minimum notice, in MINUTES. An older API answers only whole hours: the
  // card then offers whole hours only and saves them the old way, so nothing
  // it shows is rounded on the way out.
  const leadInMinutes = shop.bookingLeadMinutes !== undefined;
  const [lead, setLead] = useState(shop.bookingLeadMinutes ?? shop.bookingLeadHours * 60);
  // Options from what the shop HAS (not the live pick), so its current value
  // always stays a choice, labelled in its unit.
  const ruleOptions = useMemo(
    () => ({
      lead: leadOptions(shop.bookingLeadMinutes ?? shop.bookingLeadHours * 60).filter(
        (o) => leadInMinutes || o.value % 60 === 0,
      ),
      maxDays: maxDaysOptions(shop.bookingMaxDays),
      buffer: bufferOptions(shop.bookingBufferMin),
      reschedule: cutoffOptions(shop.rescheduleCutoffHours, RESCHEDULE_CUTOFF_MAX_HOURS),
      cancel: cutoffOptions(shop.cancelCutoffHours, CANCEL_CUTOFF_MAX_HOURS),
    }),
    [shop, leadInMinutes],
  );
  const [maxDays, setMaxDays] = useState(shop.bookingMaxDays);
  const [buffer, setBuffer] = useState(shop.bookingBufferMin);
  // Null = an older API that never answered it: nothing shown, nothing sent.
  const [cutoff, setCutoff] = useState<number | null>(shop.rescheduleCutoffHours ?? null);
  // What clients may change themselves (config/customerChangeRules.ts). Null
  // = an older API that never answered: no control shown, nothing sent.
  const [clientMoves, setClientMoves] = useState<boolean | null>(shop.customerCanReschedule ?? null);
  const [clientCancels, setClientCancels] = useState<boolean | null>(shop.customerCanCancel ?? null);
  const [cancelCutoff, setCancelCutoff] = useState<number | null>(shop.cancelCutoffHours ?? null);
  const [slotOpened, setSlotOpened] = useState(shop.slotOpenedTextsEnabled);
  const [requireApproval, setRequireApproval] = useState(shop.requireBookingApproval);
  // Older API answers lack the field: that is "off", the default.
  const [approveClients, setApproveClients] = useState(shop.approveNewClients ?? false);
  const [groupsFirst, setGroupsFirst] = useState(shop.bookingGroupsFirst);
  const [remind24h, setRemind24h] = useState(shop.pushReminder24hEnabled);
  const [remind2h, setRemind2h] = useState(shop.pushReminder2hEnabled);
  const [pending, start] = useTransition();
  // What the Copy button last did, said beside it (null = nothing yet).
  const [copied, setCopied] = useState<"ok" | "failed" | null>(null);

  function persist(
    next: Partial<{
      mode: typeof mode;
      bookingUrl: string;
      slotOpened: boolean;
      requireApproval: boolean;
      approveClients: boolean;
      groupsFirst: boolean;
      remind24h: boolean;
      remind2h: boolean;
      clientMoves: boolean;
      clientCancels: boolean;
    }> = {},
    // Undo the caller's own optimistic flip when the save is refused, so a
    // toggle never reads On while the server still has it Off.
    onFail?: () => void,
  ) {
    start(async () => {
      const r = await saveBookingSettingsAction({
        bookingMode: next.mode ?? mode,
        // Only the "Your booking link" card sends the URL; toggles omit it so a
        // half-typed link can never fail an unrelated save (schema is partial).
        ...(next.bookingUrl !== undefined ? { bookingUrl: next.bookingUrl } : {}),
        ...(leadInMinutes
          ? { bookingLeadMinutes: lead }
          : { bookingLeadHours: leadMinutesToLegacyHours(lead) }),
        bookingMaxDays: maxDays,
        bookingBufferMin: buffer,
        ...(cutoff !== null ? { rescheduleCutoffHours: cutoff } : {}),
        // Each sent only when the API answered it (an older API refuses an
        // unknown field, which would fail every booking-rule save).
        ...clientChangeFields(next.clientMoves ?? clientMoves, next.clientCancels ?? clientCancels, cancelCutoff),
        slotOpenedTextsEnabled: next.slotOpened ?? slotOpened,
        requireBookingApproval: next.requireApproval ?? requireApproval,
        // Only its own toggle sends it, like the booking link: an unrelated
        // save never depends on it.
        ...(next.approveClients !== undefined ? { approveNewClients: next.approveClients } : {}),
        bookingGroupsFirst: next.groupsFirst ?? groupsFirst,
        pushReminder24hEnabled: next.remind24h ?? remind24h,
        pushReminder2hEnabled: next.remind2h ?? remind2h,
      });
      if (!r.ok) onFail?.();
      toast(r.ok ? "Booking settings saved" : "Couldn't save", r.ok ? "success" : "error");
    });
  }

  // "" clears the link (the API stores null); anything else must be http(s).
  const bookingUrlTrimmed = bookingUrl.trim();
  const bookingUrlValid =
    bookingUrlTrimmed === "" || /^https?:\/\/\S+$/i.test(bookingUrlTrimmed);

  function saveBookingUrl() {
    persist({ bookingUrl: bookingUrlTrimmed });
  }

  // Flip the "notify waitlist when a slot opens" toggle and save immediately.
  function toggleSlotOpened() {
    const next = !slotOpened;
    setSlotOpened(next);
    persist({ slotOpened: next }, () => setSlotOpened(!next));
  }

  // Flip "require my approval before a booking is confirmed" and save.
  function toggleRequireApproval() {
    const next = !requireApproval;
    setRequireApproval(next);
    persist({ requireApproval: next }, () => setRequireApproval(!next));
  }

  // Flip "approve new clients who join from the app" and save.
  function toggleApproveClients() {
    const next = !approveClients;
    setApproveClients(next);
    persist({ approveClients: next }, () => setApproveClients(!next));
  }

  // Flip "open the public menu with group cards" and save.
  function toggleGroupsFirst() {
    const next = !groupsFirst;
    setGroupsFirst(next);
    persist({ groupsFirst: next }, () => setGroupsFirst(!next));
  }

  // Flip "Clients can reschedule / cancel online" and save.
  function toggleClientMoves() {
    if (clientMoves === null) return;
    const next = !clientMoves;
    setClientMoves(next);
    persist({ clientMoves: next }, () => setClientMoves(!next));
  }
  function toggleClientCancels() {
    if (clientCancels === null) return;
    const next = !clientCancels;
    setClientCancels(next);
    persist({ clientCancels: next }, () => setClientCancels(!next));
  }

  // Flip one of the automatic push-reminder tiers (24h / 2h) and save.
  function toggleRemind24h() {
    const next = !remind24h;
    setRemind24h(next);
    persist({ remind24h: next }, () => setRemind24h(!next));
  }
  function toggleRemind2h() {
    const next = !remind2h;
    setRemind2h(next);
    persist({ remind2h: next }, () => setRemind2h(!next));
  }

  function save() {
    persist();
  }

  // Picking a platform card both selects AND saves the mode (so the choice
  // sticks without a separate Save click); native config below has its own Save.
  function pickMode(next: typeof mode) {
    const prev = mode;
    setMode(next);
    persist({ mode: next }, () => setMode(prev));
  }

  return (
    <div className="flex flex-col gap-5">
      <ConnectPlatforms mode={mode} onPick={pickMode} connect={connect} apiBase={apiBase} />

      {/* Mixed mode only: ChairBack owns the bookings AND Acuity is still
          connected. That is the shape that double-books a chair, and mapping
          each chair to its Acuity calendar is the prerequisite for holding the
          time on both sides. Hidden everywhere else - a shop on Acuity-only or
          with no connection has nothing to map. */}
      {mode === "native" && connect.acuityConnected && <AcuityCalendarMap />}

      {mode !== "native" && (
        <Card className="p-5">
          <CardHeader
            title="Your booking link"
            subtitle={
              mode === "square"
                ? "The Book button on your public page opens this link. Find yours in Square Dashboard → Online Booking → Booking site."
                : mode === "acuity"
                  ? "The Book button on your public page opens this link — your Acuity client scheduling page."
                  : "The Book button on your public page opens this link (Acuity, Booksy, Square, or any booking site)."
            }
          />
          <div className="mt-4 flex flex-col gap-2">
            <input
              value={bookingUrl}
              onChange={(e) => setBookingUrl(e.target.value)}
              placeholder="https://squareup.com/appointments/book/…"
              maxLength={500}
              aria-label="Booking link"
              aria-invalid={!bookingUrlValid || undefined}
              aria-describedby={bookingUrlValid ? undefined : "err-booking-url"}
              className={field}
            />
            {!bookingUrlValid && (
              <FormError id="err-booking-url">
                Must be a full link starting with https://
              </FormError>
            )}
            <div className="flex items-center gap-3">
              <button
                onClick={saveBookingUrl}
                disabled={pending || !bookingUrlValid}
                className="rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-on-primary disabled:opacity-50"
              >
                {pending ? "Saving…" : "Save link"}
              </button>
              <p className="text-xs text-muted">
                Leave blank to remove the Book button
                {mode === "link" ? "" : " (appointments keep syncing either way)"}.
              </p>
            </div>
          </div>
        </Card>
      )}

      {/* The link every client books through, with Copy right beside it:
          it is the one thing on this tab a barber reaches for daily. */}
      {mode === "native" && (
        <div className="flex items-center gap-3 rounded-2xl border border-subtle bg-charcoal-800/40 px-3.5 py-3">
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold uppercase tracking-wider text-muted">Your booking link</p>
            <a
              href={`${previewUrl}?from=dashboard`}
              target="_blank"
              rel="noreferrer"
              className="block truncate text-sm text-offwhite underline-offset-2 hover:underline"
            >
              {bookUrl.replace(/^https?:\/\//, "")}
            </a>
            {copied && (
              <p
                role={copied === "ok" ? "status" : "alert"}
                className={cn("mt-0.5 text-xs", copied === "ok" ? "text-emerald-soft" : "text-danger-soft")}
              >
                {copied === "ok" ? "Copied. Paste it anywhere clients find you." : "Couldn't copy. Press and hold the link to copy it."}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              void copyText(bookUrl).then((ok) => setCopied(ok ? "ok" : "failed"));
            }}
            aria-label="Copy your booking link"
            className="min-h-[44px] shrink-0 rounded-xl border border-gold/50 px-4 text-sm font-semibold text-gold transition-colors duration-150 ease-out hover:bg-gold/10"
          >
            Copy
          </button>
        </div>
      )}

      {/* The QR code IS the link, so it sits right under it. */}
      {mode === "native" && (
        <ShopQrCard bookUrl={bookUrl} shopName={shop.name} toast={toast} />
      )}

      {/* WHEN AND HOW CLIENTS BOOK, AND WHAT THEY MAY CHANGE.
          The pickers in these two groups save together, with the one button
          under them; a switch saves the moment it is flipped. */}
      {mode === "native" && (
        <SettingGroup title="When clients can book">
          <div className="grid gap-4 border-b border-subtle px-3.5 py-4 sm:grid-cols-3">
            <RuleSelect
              label="Last-minute booking limit"
              value={lead}
              options={ruleOptions.lead}
              onChange={setLead}
              helpId="lead-help"
              help={describeLead(lead)}
            />
            <RuleSelect
              label="Future booking limit"
              value={maxDays}
              options={ruleOptions.maxDays}
              onChange={setMaxDays}
              helpId="max-days-help"
              help={describeMaxDays(maxDays)}
            />
            {/* The buffer must FIT after every slot, including the day's
                last - so it silently retreats the final bookable time
                (pilot: "no 7pm slot" on a 7:30 close with a buffer). Say it
                here, the one place it is set. */}
            <RuleSelect
              label="Buffer between appointments"
              value={buffer}
              options={ruleOptions.buffer}
              onChange={setBuffer}
              helpId="buffer-help"
              help={describeBuffer(buffer)}
            />
          </div>
          <SwitchRow
            id="setting-approve-bookings"
            label="Approve each booking first"
            hint={
              requireApproval
                ? "On: an online booking is a request until you say yes on your calendar."
                : "Off: clients get a confirmed time the moment they book."
            }
            on={requireApproval}
            onToggle={toggleRequireApproval}
            disabled={pending}
          />
        </SettingGroup>
      )}

      {mode === "native" && (
        <div className="flex flex-col gap-3">
          <SettingGroup title="Changes and cancellations">
            {/* WHAT CLIENTS MAY CHANGE THEMSELVES (config/customerChangeRules.ts):
                from their link, their group link, or by text. The barber is
                never limited. Each control appears only when the API answered
                it - an older API refuses a field it doesn't know. */}
            {(clientMoves !== null || cutoff !== null) && (
              <ClientChangeRule
                title="Clients can reschedule online"
                on={clientMoves}
                onToggle={toggleClientMoves}
                pending={pending}
                hours={cutoff}
                onHours={setCutoff}
                hoursOptions={ruleOptions.reschedule}
                hoursLabel="Clients can reschedule up to"
                helpId="cutoff-help"
                help={
                  clientMoves === false
                    ? "Off: clients can't move their appointment from their link or by text. They see a note to contact you instead of a Reschedule button."
                    : cutoff !== null && cutoff > 0
                      ? `Closer than ${formatCutoffHours(cutoff)} to the appointment, clients can't move it from their link or by text. They're asked to contact you.`
                      : "No limit: clients can move their appointment any time before it starts."
                }
                always="You can always move any appointment yourself."
              />
            )}
            {(clientCancels !== null || cancelCutoff !== null) && (
              <ClientChangeRule
                title="Clients can cancel online"
                on={clientCancels}
                onToggle={toggleClientCancels}
                pending={pending}
                hours={cancelCutoff}
                onHours={setCancelCutoff}
                hoursOptions={ruleOptions.cancel}
                hoursLabel="Clients can cancel up to"
                helpId="cancel-cutoff-help"
                help={
                  clientCancels === false
                    ? "Off: clients can't cancel from their link or by text. They see a note to contact you instead of a Cancel button."
                    : cancelCutoff !== null && cancelCutoff > 0
                      ? `Closer than ${formatCutoffHours(cancelCutoff)} to the appointment, clients can't cancel it from their link or by text. They're asked to contact you.`
                      : "No limit: clients can cancel any time before the appointment starts."
                }
                always="You can always cancel any appointment yourself."
                footer={
                  <>
                    This only decides whether clients can cancel themselves. Whether a late cancel
                    costs a fee is set in{" "}
                    <Link href="/dashboard/payments" className="text-gold underline">
                      Payments
                    </Link>
                    .
                  </>
                }
              />
            )}
            <Link
              href="/dashboard/payments"
              className="flex min-h-[52px] items-center gap-3 px-3.5 py-2 transition-colors duration-150 ease-out hover:bg-charcoal-700/40"
            >
              <span className="min-w-0 flex-1">
                <span className="block text-sm text-offwhite">Deposits and late-cancel fees</span>
                <span className="block text-xs text-muted">Set in Payments, with how clients pay.</span>
              </span>
              <svg
                aria-hidden="true"
                width="14"
                height="14"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="shrink-0 text-muted"
              >
                <path d="M6 3l5 5-5 5" />
              </svg>
            </Link>
          </SettingGroup>
          <div className="flex flex-wrap items-center gap-3">
            <button
              onClick={save}
              disabled={pending}
              className="min-h-[44px] rounded-xl bg-primary px-5 text-sm font-semibold text-on-primary disabled:opacity-50"
            >
              {pending ? "Saving…" : "Save booking rules"}
            </button>
            <p className="min-w-0 flex-1 text-xs text-muted">
              Saves the limits above. Each switch saves as you flip it.
            </p>
          </div>
        </div>
      )}

      {/* WHAT GOES OUT on its own: reminders and the waitlist alert. */}
      {mode === "native" && (
        <SettingGroup title="What goes out">
          <SwitchRow
            id="setting-remind-24h"
            label="Reminder a day before"
            hint="A free notification to the client's phone, 24 hours ahead. No texts."
            on={remind24h}
            onToggle={toggleRemind24h}
            disabled={pending}
          />
          <SwitchRow
            id="setting-remind-2h"
            label="Reminder 2 hours before"
            hint="A free notification to the client's phone. No texts."
            on={remind2h}
            onToggle={toggleRemind2h}
            disabled={pending}
          />
          <SwitchRow
            id="setting-waitlist-opened"
            label="Tell the waitlist when a time opens"
            hint={
              slotOpened
                ? "On: when a booking cancels, matching waitlisters get a push and an email. You get the alert either way."
                : "Off: only you are alerted when a time opens."
            }
            on={slotOpened}
            onToggle={toggleSlotOpened}
            disabled={pending}
          />
        </SettingGroup>
      )}

      {/* Beside the waitlist switch: both are "what happens when someone
          cancels". Not gated on the mode picker - a shop that books
          elsewhere is told that is why it cannot run. An older API that does
          not answer the blockers gets no card at all. */}
      {shop.autoFillBlockers && (
        <FillCancellationsCard
          initialEnabled={shop.autoFillEnabled ?? false}
          blockers={shop.autoFillBlockers}
        />
      )}

      {/* WHO CAN BOOK, AND WHAT THE PAGE ASKS. Approving new clients is in
          every booking mode: joining from the app is about who is a client,
          not how they book. */}
      <SettingGroup title="Your booking page">
        {mode === "native" && (
          <SwitchRow
            id="setting-date-first"
            label="Clients pick a date first"
            hint={
              groupsFirst
                ? "On: clients pick a day, then see only your service groups with openings that day."
                : "Off: your page lists every service first."
            }
            on={groupsFirst}
            onToggle={toggleGroupsFirst}
            disabled={pending}
          />
        )}
        <SwitchRow
          id="setting-approve-clients"
          label="Approve new clients"
          hint={
            approveClients
              ? "On: people who join your shop in the ChairBack app wait for you to accept them on Clients."
              : "Off: anyone who joins your shop in the ChairBack app is a client straight away."
          }
          on={approveClients}
          onToggle={toggleApproveClients}
          disabled={pending}
        />
      </SettingGroup>

      <WalkInSettingsCard
        initialEnabled={shop.walkInEnabled}
        initialAccepting={shop.walkInAcceptingNow}
        toast={toast}
      />
    </div>
  );
}

//  Staff

export function StaffTab({ initial, toast }: { initial: StaffRow[]; toast: Toast }) {
  const [name, setName] = useState("");
  const [pending, start] = useTransition();
  // The staff member whose weekly-hours Sheet is open (null = closed).
  const [hoursFor, setHoursFor] = useState<StaffRow | null>(null);
  // The staff member whose name and photo are being edited.
  const [editing, setEditing] = useState<StaffRow | null>(null);

  // Return in the name box calls add() directly, past the disabled button, so
  // a second Return while the first add was in flight added the person twice.
  const adding = useRef(false);
  function add() {
    if (!name.trim() || adding.current) return;
    adding.current = true;
    start(async () => {
      try {
        const r = await createStaffAction({ name: name.trim() });
        if (r.ok) {
          toast("Staff member added", "success");
          setName("");
        } else toast("Couldn't add", "error");
      } finally {
        adding.current = false;
      }
    });
  }
  function remove(id: string) {
    // One tap used to take a barber off booking for good: nothing here brings a
    // removed person back, and adding the name again starts from no hours.
    const person = initial.find((s) => s.id === id);
    if (
      !window.confirm(
        `Remove ${person?.name ?? "this staff member"}? They stop taking bookings, and their hours and service setup can't be brought back from here.`,
      )
    ) {
      return;
    }
    start(async () => {
      const r = await deleteStaffAction(id);
      toast(r.ok ? "Staff member removed" : "Couldn't remove", r.ok ? "success" : "error");
    });
  }

  return (
    <Card className="p-5">
      <CardHeader title="Staff" subtitle="Everyone who takes appointments." />
      <div className="mt-3 flex gap-2">
        <input
          className={field}
          placeholder="Staff member name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && add()}
        />
        <button
          onClick={add}
          disabled={pending}
          className="shrink-0 rounded-xl bg-primary px-4 text-sm font-semibold text-on-primary disabled:opacity-50"
        >
          Add
        </button>
      </div>
      <ul className="mt-4 flex flex-col gap-2">
        {initial.filter((s) => s.active).map((s) => (
          <li
            key={s.id}
            className="flex items-center justify-between gap-3 rounded-xl border border-subtle px-4 py-2.5"
          >
            <span className="flex min-w-0 items-center gap-2.5">
              {s.imageUrl && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={s.imageUrl} alt="" className="h-7 w-7 shrink-0 rounded-full object-cover" />
              )}
              <span className="min-w-0 truncate text-sm">{s.name}</span>
            </span>
            <div className="flex shrink-0 items-center gap-3">
              <button
                onClick={() => setEditing(s)}
                aria-label={`Edit ${s.name}`}
                className="rounded-md border border-subtle px-3 py-1 text-xs text-muted hover:text-offwhite"
              >
                Edit
              </button>
              <button
                onClick={() => setHoursFor(s)}
                className="rounded-md border border-subtle px-3 py-1 text-xs text-muted hover:text-offwhite"
              >
                Hours
              </button>
              <button
                onClick={() => remove(s.id)}
                disabled={pending}
                className="text-xs text-danger-soft hover:underline disabled:opacity-50"
              >
                Remove
              </button>
            </div>
          </li>
        ))}
        {initial.filter((s) => s.active).length === 0 && (
          <li className="text-sm text-muted">No staff yet.</li>
        )}
      </ul>
      {hoursFor && (
        <StaffHoursSheet
          key={hoursFor.id}
          staffId={hoursFor.id}
          staffName={hoursFor.name}
          // Everyone else here: a shop whose people keep the same week sets it
          // once and copies it, instead of seven days per person.
          copyFrom={initial.filter((x) => x.active && x.id !== hoursFor.id)}
          toast={toast}
          onClose={() => setHoursFor(null)}
        />
      )}
      {editing && (
        <StaffEditSheet
          key={editing.id}
          staff={editing}
          onSaved={() => {
            setEditing(null);
            toast("Saved", "success");
          }}
          onClose={() => setEditing(null)}
        />
      )}
    </Card>
  );
}

//  Services

/** How many of a service's dated days are still ahead, today included. */
function upcomingDatedDays(s: Pick<ServiceRow, "dateHours">, today: string): number {
  return Object.keys(s.dateHours ?? {}).filter((d) => d >= today).length;
}

export function ServicesTab({
  initial,
  holidayNames,
  staff,
  initialServiceGroups,
  initialAddOns,
  timezone,
  toast,
  groupUnsavedRef,
  acuityConnected,
  initialSection,
  initialDatesTool,
}: {
  /** Which section opens first when the address names none (default: Menu). */
  initialSection?: ServicesSection;
  /** Which tool under the Special dates list starts open (default: none). */
  initialDatesTool?: DatesTool;
  initial: ServiceRow[];
  holidayNames?: Record<string, string>;
  staff: StaffRow[];
  initialServiceGroups: ServiceGroupRow[];
  initialAddOns: AddOnRow[];
  timezone: string; // IANA shop tz (targeted-slot times are shop wall clock)
  toast: Toast;
  // Registered by the open group editor; BookingManager's tab guard reads it.
  groupUnsavedRef: MutableRefObject<(() => EditorGuardState) | null>;
  /** An Acuity account is connected: offer to import its services. */
  acuityConnected: boolean;
}) {
  const vocab = useVocab();
  // Menu / Special dates / Extras. The address can name one (`?section=`), so
  // a link from help or the Assistant lands on the section it is about, and
  // the address follows the control (see useUrlTab for why both ways).
  const params = useSearchParams();
  const [section, setSection] = useState<ServicesSection>(
    () => asServicesSection(params?.get("section")) ?? initialSection ?? "menu",
  );
  useUrlTab({
    tabs: SERVICES_SECTIONS,
    current: section,
    param: "section",
    onRequest: (next) => {
      setSection(next);
      return true;
    },
  });
  // The "Add a service" sheet. The draft below lives here, not in the sheet,
  // so closing it by accident loses nothing.
  const [adding, setAdding] = useState(false);
  const closeAdding = useCallback(() => setAdding(false), []);
  const openAdding = useCallback(() => {
    setAddError(null);
    setAdding(true);
  }, []);
  // Shown IN the sheet: a toast raised from inside a dialog sits behind it on
  // a phone.
  const [addError, setAddError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [duration, setDuration] = useState(30);
  const [price, setPrice] = useState("");
  // Per-weekday overrides the barber sets explicitly (weekday -> string).
  // Empty = that day uses the base price/length. Built into the API payload.
  const [dayPrices, setDayPrices] = useState<Record<number, string>>({});
  const [dayDurations, setDayDurations] = useState<Record<number, string>>({});
  // Time-of-day windows ("after 9 PM: $60 / 20 min"); none by default.
  const [timeRows, setTimeRows] = useState<TimeWindowRow[]>([]);
  // Empty = "offered by everyone" (resolved at submit). Starting empty avoids a
  // stale snapshot of the staff list - a barber added later is included by default.
  const [staffIds, setStaffIds] = useState<string[]>([]);
  // The service whose page is open (null = closed). The close is stable on
  // purpose: the Sheet re-runs its focus effect whenever onClose changes,
  // which would pull focus out of a field mid-edit.
  const [editing, setEditing] = useState<ServiceRow | null>(null);
  const closeEditing = useCallback(() => setEditing(null), []);
  // A service's row as its last save wrote it, until the page's refresh lands -
  // so neither the list nor a reopened editor shows the pre-save values (and
  // a second save can't write them back). See justSaved.ts.
  const justSaved = useJustSaved<ServiceRow>();
  // Every service as its last save wrote it - what the Special dates list reads.
  const currentOf = justSaved.current;
  const currentServices = useMemo(() => initial.map((s) => currentOf(s)), [initial, currentOf]);
  const [pending, start] = useTransition();
  const activeStaff = staff.filter((s) => s.active);
  // Reorder mode: the list turns into ≡ / ▲ / ▼ rows (ServiceOrder.tsx).
  const [reordering, setReordering] = useState(false);
  // The order the last reorder SAVED, held only while `initial` is still the
  // list that save replaced - the page's refresh takes seconds on prod, and
  // until it lands `initial` is in the old order. When the refreshed list
  // arrives it is already in the saved order, and the server wins again
  // (same idea as justSaved).
  const [savedOrder, setSavedOrder] = useState<{ ids: string[]; over: ServiceRow[] } | null>(null);
  const activeRows = initial.filter((s) => s.active);
  const activeServices =
    savedOrder && savedOrder.over === initial ? inSavedOrder(activeRows, savedOrder.ids) : activeRows;
  // The shop's date today, for counting dated days still ahead.
  const today = zonedDateKey(new Date(), timezone);

  function add() {
    if (!name.trim()) {
      setAddError("Give the service a name.");
      return;
    }
    // Length and price go through the SAME parsers the edit Sheet uses, so a
    // value that is refused here is refused there and vice versa. They used to
    // be checked in one form and not the other, which is how a service could be
    // created with a NaN price (saved as null, i.e. free) that the edit form
    // would then refuse to save.
    const parsedDuration = parseDuration(String(duration), {
      min: MIN_SERVICE_MINUTES,
      max: MAX_SERVICE_MINUTES,
    });
    if (!parsedDuration.ok) {
      setAddError(parsedDuration.error);
      return;
    }
    const parsedPrice = parsePrice(price);
    if (!parsedPrice.ok) {
      setAddError(parsedPrice.error);
      return;
    }
    const dayErr = dayOverridesError(dayPrices, dayDurations);
    if (dayErr) {
      setAddError(dayErr);
      return;
    }
    // Time windows get the same specific validation as the edit Sheet.
    const timeErr = timeRowsError(timeRows);
    if (timeErr) {
      setAddError(timeErr);
      return;
    }
    // No explicit selection -> offer via every barber as a LIVE intent
    // (offeredByAll), so a barber added later is auto-included. An explicit
    // selection pins the hand-picked set.
    const all = staffIds.length === 0;
    const overrides = buildPriceOverrides(dayPrices);
    const durOverrides = buildDurationOverrides(dayDurations);
    setAddError(null);
    start(async () => {
      const r = await createServiceAction({
        name: name.trim(),
        durationMin: parsedDuration.value ?? MIN_SERVICE_MINUTES,
        price: parsedPrice.value,
        priceOverrides: Object.keys(overrides).length > 0 ? overrides : undefined,
        durationOverrides:
          Object.keys(durOverrides).length > 0 ? durOverrides : undefined,
        timeOverrides: timeRows.length > 0 ? buildTimeOverrides(timeRows) : undefined,
        offeredByAll: all,
        staffIds: all ? undefined : staffIds,
      });
      if (r.ok) {
        // Close first: the toast is drawn under an open sheet on a phone.
        setAdding(false);
        toast("Service added", "success");
        setName("");
        setPrice("");
        setDayPrices({});
        setDayDurations({});
        setTimeRows([]);
        setStaffIds([]);
      } else {
        setAddError(
          r.error === "network_error"
            ? "Couldn't connect. Check your connection and tap Add to menu again - nothing was added."
            : "Couldn't add this service. Nothing was added - check the details and try again.",
        );
      }
    });
  }
  function toggleStaff(id: string) {
    setStaffIds((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  }

  // The menu drawn the way the booking page draws it: each group with its
  // services, then whatever is in no group. No groups = the flat list.
  const menu = menuSections(activeServices, initialServiceGroups);

  // One row of the menu, the same whether the menu is grouped or flat. The
  // whole card opens the service's page; show/hide, duplicate and remove live
  // there now (ServicePage.tsx).
  function serviceRow(listed: ServiceRow) {
    const s = justSaved.current(listed);
    // Hours the ENGINE will use for this service (a group overrides it).
    // Restricted => ★ + the windows spelled out, so the barber can spot
    // his evening/weekend-only services without opening a single editor.
    const { windows } = effectiveServiceHours(s, initialServiceGroups);
    const offHours = hasCustomHours(windows);
    // Days still ahead that run on their own hours.
    const dated = upcomingDatedDays(s, today);
    return (
      <ServiceCard
        key={s.id}
        name={s.name}
        color={serviceColorHex(s.color)}
        flagged={offHours}
        flagTitle="Not on regular hours"
        hidden={isHiddenService(s)}
        note={dated > 0 ? `${dated} special ${dated === 1 ? "date" : "dates"}` : null}
        onOpen={() => setEditing(s)}
        summary={serviceSummary({
          vocab,
          durationMin: s.durationMin,
          price: s.price,
          priceOverrides: s.priceOverrides,
          durationOverrides: s.durationOverrides,
          timeOverrides: s.timeOverrides,
          offeredByAll: s.offeredByAll ?? false,
          staffNames: (s.staffIds ?? [])
            .map((id) => staff.find((m) => m.id === id)?.name)
            .filter((n): n is string => Boolean(n)),
          customHours: offHours ? hoursWindowsSummary(windows) : null,
        })}
      />
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <Segmented
        options={SERVICES_SECTION_OPTIONS}
        value={section}
        onChange={setSection}
        ariaLabel="Services sections"
        size="comfortable"
      />

      {/* All three sections stay mounted; the two not on screen are `hidden`.
          Switching must not throw away a half-typed add-on or an open group
          editor. The wrapper has no display class of its own on purpose: a
          `flex` there out-ranks the hidden attribute and shows all three. */}
      <div hidden={section !== "menu"}>
        <div className="flex flex-col gap-5">
          {acuityConnected && <AcuityServiceImport toast={toast} />}
          <Card className="p-5">
            <CardHeader
              title="Services"
              subtitle="What customers can book, with a length."
              action={
                <button
                  type="button"
                  onClick={openAdding}
                  className="min-h-[44px] shrink-0 rounded-xl bg-primary px-4 text-sm font-semibold text-on-primary"
                >
                  Add service
                </button>
              }
            />

            {activeServices.length > 1 && (
              <div className="mt-5 flex justify-end">
                <button
                  type="button"
                  onClick={() => setReordering((r) => !r)}
                  aria-pressed={reordering}
                  className={cn(
                    "flex min-h-[44px] items-center gap-2 rounded-xl border px-4 text-sm font-medium transition-colors",
                    reordering
                      ? "border-gold bg-primary text-on-primary"
                      : "border-gold/40 text-gold hover:border-gold/70",
                  )}
                >
                  {reordering ? (
                    "Done"
                  ) : (
                    <>
                      <span aria-hidden="true">≡</span> Reorder
                    </>
                  )}
                </button>
              </div>
            )}

            {reordering && activeServices.length > 1 ? (
              <ServiceOrderList
                services={activeServices.map((row) => {
                  const s = justSaved.current(row);
                  return { id: s.id, name: s.name, hidden: isHiddenService(s) };
                })}
                hasGroups={initialServiceGroups.some((g) => g.active && g.serviceIds.length > 0)}
                onSaved={(ids) => setSavedOrder({ ids, over: initial })}
                toast={toast}
              />
            ) : menu.sections.length === 0 ? (
              <ul className="mt-5 flex flex-col gap-2">
                {activeServices.map((s) => serviceRow(s))}
                {activeServices.length === 0 && (
                  <li className="text-sm text-muted">No services yet.</li>
                )}
              </ul>
            ) : (
              <div className="mt-5 flex flex-col gap-5">
                {menu.sections.map((sec) => (
                  <section key={sec.id}>
                    <h3 className={menuGroupCls}>{sec.name}</h3>
                    <ul className="mt-2 flex flex-col gap-2">
                      {sec.services.map((s) => serviceRow(s))}
                    </ul>
                  </section>
                ))}
                {menu.ungrouped.length > 0 && (
                  <section>
                    <h3 className={menuGroupCls}>More services</h3>
                    <ul className="mt-2 flex flex-col gap-2">
                      {menu.ungrouped.map((s) => serviceRow(s))}
                    </ul>
                  </section>
                )}
              </div>
            )}

            <div className="mt-5">
              {/* Switching apps: paste the old menu instead of typing it. Open from the
                  start while the menu is still empty - the first thing a new shop needs. */}
              <PasteMenu existingNames={initial.map((s) => s.name)} defaultOpen={initial.length === 0} toast={toast} />
            </div>
          </Card>
        </div>
      </div>

      {adding && (
        <Sheet title="Add a service" onClose={closeAdding}>
          <div className="flex flex-col">
            {/* All three carry a real label above the box. The unit lives INSIDE the
                box as chrome (see UnitField), so it is still on screen after a value
                is typed - a placeholder reading "Length" or "Price ($)" vanished on
                the first keystroke and left a bare number meaning nothing. */}
            <div className="grid gap-2 sm:grid-cols-[1fr_110px_110px]">
              <label className="block min-w-0">
                <span className={cn(labelCls, "block")}>Service name</span>
                <input
                  className={cn(field, "mt-1")}
                  placeholder={`e.g. ${cap(vocab.serviceNoun)} - Classic`}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <MinutesNumberField
                value={duration}
                onChange={setDuration}
                min={MIN_SERVICE_MINUTES}
                placeholder="30"
              />
              <MoneyField value={price} onChange={setPrice} placeholder="45" />
            </div>
            {activeStaff.length > 0 && (
              <div className="mt-3">
                <span className={labelCls}>
                  Offered by {staffIds.length === 0 ? "(all staff)" : ""}
                </span>
                <div className="mt-1 flex flex-wrap gap-2">
                  {activeStaff.map((s) => (
                    <button
                      key={s.id}
                      onClick={() => toggleStaff(s.id)}
                      className={cn(
                        "rounded-md border px-3 py-1 text-xs transition-colors",
                        staffIds.includes(s.id)
                          ? "border-gold/60 bg-gold/10 text-gold"
                          : "border-subtle text-muted",
                      )}
                    >
                      {s.name}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Optional per-day overrides ("Vary by day"). Leave a day blank to use
                the base price/length; fill one in to differ (e.g. Sunday premium, or
                "Friday cuts are 20 min"). Duration drives the slot grid: a 20-min
                Friday makes Friday book in 20-min blocks. */}
            <div className="mt-3">
              <VaryByDayEditor
                dayPrices={dayPrices}
                dayDurations={dayDurations}
                basePrice={price}
                baseDuration={duration}
                onPrice={(wd, v) => setDayPrices((cur) => ({ ...cur, [wd]: v }))}
                onDuration={(wd, v) => setDayDurations((cur) => ({ ...cur, [wd]: v }))}
              />
            </div>

            {/* Time-of-day windows ("after 9 PM: $60 / 20 min") — same editor as the
                edit Sheet so a special evening rate can be set at create time. */}
            <div className="mt-3">
              <VaryByTimeEditor
                rows={timeRows}
                onChange={setTimeRows}
                basePrice={price}
                baseDuration={duration}
              />
            </div>

            {/* In the sheet, never a toast: see addError. */}
            <FormError className="mt-4">{addError}</FormError>
            <button
              type="button"
              onClick={add}
              disabled={pending}
              className="mt-4 min-h-[44px] self-start rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-on-primary disabled:opacity-50"
            >
              {pending ? "Adding…" : "Add to menu"}
            </button>
          </div>
        </Sheet>
      )}

      {editing && (
        <ServiceEditForm
          key={editing.id}
          service={editing}
          services={initial}
          staff={staff}
          addOns={initialAddOns}
          groupName={
            editing.serviceGroupId
              ? (initialServiceGroups.find((g) => g.id === editing.serviceGroupId)
                  ?.name ?? null)
              : null
          }
          timezone={timezone}
          toast={toast}
          onClose={closeEditing}
          onSaved={(row) => justSaved.remember(initial.find((r) => r.id === row.id) ?? row, row)}
        />
      )}

      <div hidden={section !== "dates"}>
        {/* One list of every date that runs differently, then the three tools
            that change them. The rows are the just-saved ones: a date-hours
            save from here shows on the list before the page has refetched. */}
        <SpecialDatesSection
          services={currentServices}
          staff={staff}
          names={holidayNames ?? {}}
          timezone={timezone}
          toast={toast}
          initialTool={initialDatesTool}
          onServiceSaved={(row) => justSaved.remember(initial.find((r) => r.id === row.id) ?? row, row)}
        />
      </div>

      <div hidden={section !== "extras"}>
        <div className="flex flex-col gap-5">
          <AddOnsManager initial={initialAddOns} services={initial} toast={toast} />

          {/* Upsells. Beside the service list because it is read as part of the
              menu: which service leads to which. */}
          <UpgradeRules services={initial} toast={toast} />

          <ServiceGroupsManager
            initial={initialServiceGroups}
            services={initial}
            // Through the same just-saved view as the list's own Edit button.
            onEditService={(s) => setEditing(justSaved.current(s))}
            toast={toast}
            unsavedRef={groupUnsavedRef}
          />
        </div>
      </div>
    </div>
  );
}

//  Special dates - one list of every date that runs differently, and under it
//  the three tools that change them.

/** The tools under the list. Each is a row; one is open at a time. */
export type DatesTool = "price" | "day" | "slots";

function SpecialDatesSection({
  services,
  staff,
  names,
  timezone,
  toast,
  initialTool,
  onServiceSaved,
}: {
  services: ServiceRow[];
  staff: StaffRow[];
  /** The shop's names for its dates ({"2026-11-26": "Thanksgiving"}). */
  names: Record<string, string>;
  timezone: string;
  toast: Toast;
  initialTool?: DatesTool;
  /** A service's dated hours or prices were saved from here. */
  onServiceSaved: (row: ServiceRow) => void;
}) {
  const today = zonedDateKey(new Date(), timezone);
  const [tool, setTool] = useState<DatesTool | null>(initialTool ?? null);

  // Upcoming special days, one row per staff member. null = still loading.
  const [days, setDays] = useState<SpecialDayRow[] | null>(null);
  const [daysFailed, setDaysFailed] = useState(false);
  // The published slots as the Targeted slots tool last read them: undefined
  // until its first read answers, null when that read failed. ONE read feeds
  // both the tool and the list, so they cannot disagree.
  const [slotData, setSlotData] = useState<
    { slots: TargetedSlotRow[]; rules: TargetedSlotRuleRow[] } | null | undefined
  >(undefined);
  // Bumped when a special day is saved or removed: it publishes slots, so the
  // tool re-reads (and hands the new read up).
  const [slotsVersion, setSlotsVersion] = useState(0);

  const [live, setLive] = useState<{ dates: string[]; name?: string; price?: number | null } | null>(null);
  // The service whose "Change some days" sheet is open.
  const [datesFor, setDatesFor] = useState<string | null>(null);
  const closeDates = useCallback(() => setDatesFor(null), []);
  // What the list asked a tool to do. Each ask carries a new number, so the
  // same ask twice (tap a row, close the form, tap it again) works twice.
  const asks = useRef(0);
  const [priceAsk, setPriceAsk] = useState<{ n: number; edit?: string[] } | null>(null);
  const [planAsk, setPlanAsk] = useState(0);
  const [focusSlot, setFocusSlot] = useState<{ id: string; n: number } | null>(null);

  // Loads on its own, never behind a busy flag: a reload after a save must
  // not be dropped.
  function loadDays() {
    void listSpecialDaysAction()
      .then((r) => {
        if (r.ok && r.specialDays) {
          setDays(r.specialDays);
          setDaysFailed(false);
        } else setDaysFailed(true);
      })
      .catch(() => setDaysFailed(true));
  }
  useEffect(() => {
    loadDays();
  }, []);

  function daysChanged() {
    loadDays();
    // The tool is about to be mounted afresh; an old "show this slot" must
    // not fire again on the new one.
    setFocusSlot(null);
    setSlotsVersion((v) => v + 1);
  }

  // Per date, across staff - the badge on a holiday row.
  const dayTotals = useMemo(() => {
    const out: Record<string, { openings: number; booked: number }> = {};
    for (const r of days ?? []) {
      const cur = out[r.date] ?? { openings: 0, booked: 0 };
      out[r.date] = { openings: cur.openings + r.openings, booked: cur.booked + r.booked };
    }
    return out;
  }, [days]);

  const entries = useMemo(
    () =>
      buildSpecialDates({
        services,
        staff,
        names,
        specialDays: days ?? [],
        slots: slotData?.slots ?? [],
        rules: slotData?.rules ?? [],
        today,
        timezone,
      }),
    [services, staff, names, days, slotData, today, timezone],
  );
  const months = useMemo(() => byMonth(entries, today), [entries, today]);
  const count = (kind: SpecialDateEntry["kind"]) => entries.filter((e) => e.kind === kind).length;

  /**
   * Open a tool's row and put it at the top of the screen. The list sits
   * above the tools; without the move, a tap on a row opened a form somewhere
   * below the screen and looked dead on a phone. After the draw, so the row
   * is already open when it is measured.
   */
  function show(next: DatesTool) {
    setTool(next);
    setTimeout(() => document.getElementById(`dates-${next}`)?.scrollIntoView?.({ block: "start" }), 0);
  }

  function openEntry(e: SpecialDateEntry) {
    const t = e.target;
    if (t.kind === "day") setLive({ dates: [t.date], name: t.name ?? names[t.date] });
    else if (t.kind === "hours") setDatesFor(t.serviceId);
    else if (t.kind === "price") {
      setPriceAsk({ n: ++asks.current, edit: t.dates });
      show("price");
    } else {
      // The tool brings the slot itself into view a tick after this.
      setFocusSlot({ id: t.slotId, n: ++asks.current });
      show("slots");
    }
  }

  function add(kind: AddKind, serviceId?: string) {
    if (kind === "price") {
      setPriceAsk({ n: ++asks.current });
      show("price");
    } else if (kind === "day") {
      setPlanAsk(++asks.current);
      show("day");
    } else if (kind === "opening") show("slots");
    else if (serviceId) setDatesFor(serviceId);
  }

  const toggle = (next: DatesTool) => setTool((cur) => (cur === next ? null : next));
  const datesService = datesFor ? services.find((s) => s.id === datesFor) : undefined;
  const series = (slotData?.rules ?? []).filter((r) => !r.specialDay && !r.draft).length;
  const oneTime = count("opening");

  return (
    <div className="flex flex-col gap-5">
      <SpecialDatesList
        months={months}
        services={services}
        loading={(days === null && !daysFailed) || slotData === undefined}
        missing={[
          ...(daysFailed ? ["special days"] : []),
          ...(slotData === null ? ["one-time openings"] : []),
        ]}
        onShowMissing={() => show(slotData === null ? "slots" : "day")}
        onOpen={openEntry}
        onAdd={add}
      />

      <SettingGroup
        title="Set up and change"
        note="Each tool lists what it holds. Openings that repeat every week live in Targeted slots."
      >
        <SettingRow
          id="dates-price"
          label="Holiday pricing"
          value={count("price") === 0 ? "None" : `${count("price")} coming up`}
          open={tool === "price"}
          onToggle={() => toggle("price")}
        >
          <HolidayPricing
            embedded
            request={priceAsk}
            services={services}
            names={names}
            timezone={timezone}
            toast={toast}
            specialDays={dayTotals}
            onOpenLiveView={(dates, name, price) => setLive({ dates, name, price })}
          />
        </SettingRow>
        <SettingRow
          id="dates-day"
          label="Special day"
          value={
            days === null
              ? daysFailed
                ? "Couldn't load"
                : "Loading…"
              : count("day") === 0
                ? "None"
                : `${count("day")} planned`
          }
          open={tool === "day"}
          onToggle={() => toggle("day")}
        >
          <SpecialDayCard
            embedded
            planRequest={planAsk}
            rows={days}
            loadFailed={daysFailed}
            onReload={loadDays}
            staff={staff}
            timezone={timezone}
            toast={toast}
            onOpen={(date, name) => setLive({ dates: [date], name: name ?? names[date] })}
            onChanged={daysChanged}
          />
        </SettingRow>
        <SettingRow
          id="dates-slots"
          label="Targeted slots"
          value={
            slotData === undefined
              ? "Loading…"
              : slotData === null
                ? "Couldn't load"
                : [series > 0 ? `${series} weekly` : null, oneTime > 0 ? `${oneTime} one-time` : null]
                    .filter(Boolean)
                    .join(", ") || "None"
          }
          open={tool === "slots"}
          onToggle={() => toggle("slots")}
        >
          <TargetedSlotsManager
            key={slotsVersion}
            embedded
            onData={setSlotData}
            focusSlot={focusSlot}
            services={services}
            staff={staff}
            timezone={timezone}
            toast={toast}
          />
        </SettingRow>
      </SettingGroup>

      {live && (
        <LiveDayView
          open
          dates={live.dates}
          defaultName={live.name}
          defaultPrice={live.price}
          services={services}
          staff={staff}
          toast={toast}
          onClose={() => setLive(null)}
          onSaved={daysChanged}
        />
      )}
      {datesService && (
        <ServiceDatesSheet
          // The sheet reads the service once, when it opens.
          key={datesService.id}
          service={datesService}
          staff={staff}
          timezone={timezone}
          onClose={closeDates}
          onSaved={(dateHours, dateOverrides) => onServiceSaved({ ...datesService, dateHours, dateOverrides })}
        />
      )}
    </div>
  );
}

//  Edit an existing service (pencil) - name, price, per-day price/duration,
//  offered-by staff, AND the per-service available-hours restriction. Wires to
//  the existing updateServiceAction (PATCH /services/:id). The list refreshes
//  via revalidatePath on save, so no local list sync is needed.

export function ServiceEditForm({
  service,
  services,
  staff,
  addOns = [],
  groupName,
  timezone,
  toast,
  onClose,
  onSaved,
}: {
  service: ServiceRow;
  /** The shop's add-ons: the page says which ones go with this service. */
  addOns?: AddOnRow[];
  /** The whole menu, for "Copy hours from" (retyping 7 days of custom windows
   *  per service was the pilot's exact complaint). */
  services: ServiceRow[];
  staff: StaffRow[];
  // Non-null = this service is in a group. The group only shares its "at once"
  // cap; the hours editor stays, with a note naming the group.
  groupName: string | null;
  /** The shop's IANA zone: which date is "today" for its holiday prices. */
  timezone?: string;
  toast: Toast;
  onClose: () => void;
  /** The row as it was just written - the list shows it until the page refresh lands. */
  onSaved: (row: ServiceRow) => void;
}) {
  const vocab = useVocab();
  const zone = timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const shopToday = zonedDateKey(new Date(), zone);
  // Which row's editor is open. One at a time: opening a row closes the last.
  const [openRow, setOpenRow] = useState<string | null>(null);
  const toggleRow = (id: string) => setOpenRow((cur) => (cur === id ? null : id));
  // The service as the SERVER holds it now. It starts as the row the page
  // opened with and moves when something here saves on its own (show/hide,
  // the dates sheet) - so the final Save hands back a row that includes them.
  const [base, setBase] = useState(service);
  const [datesOpen, setDatesOpen] = useState(false);
  // Stable: the Sheet re-runs its focus effect whenever onClose changes.
  const closeDates = useCallback(() => setDatesOpen(false), []);
  const [copiedFrom, setCopiedFrom] = useState<string | null>(null);
  const activeStaff = staff.filter((s) => s.active);
  const [name, setName] = useState(service.name);
  // Public-card content: a multi-line description (supports an "INCLUDES:" list)
  // and a menu photo. Both optional; empty = the card renders without them.
  const [description, setDescription] = useState(service.description ?? "");
  const [imageUrl, setImageUrl] = useState(service.imageUrl ?? "");
  const [duration, setDuration] = useState(service.durationMin);
  const [price, setPrice] = useState(service.price !== null ? String(service.price) : "");
  // Seed the per-day override inputs from the stored maps (weekday -> string).
  const [dayPrices, setDayPrices] = useState<Record<number, string>>(() => {
    const out: Record<number, string> = {};
    for (const [wd, p] of Object.entries(service.priceOverrides ?? {})) out[Number(wd)] = String(p);
    return out;
  });
  const [dayDurations, setDayDurations] = useState<Record<number, string>>(() => {
    const out: Record<number, string> = {};
    for (const [wd, m] of Object.entries(service.durationOverrides ?? {})) out[Number(wd)] = String(m);
    return out;
  });
  // Holiday pricing: named calendar dates, not weekdays. Held as an ORDERED
  // ARRAY rather than the stored map so a half-typed row keeps its identity
  // while the barber edits it - keying rows by date would make the row jump or
  // collide the moment two rows briefly share a value.
  const [specialDates, setSpecialDates] = useState<SpecialDateRow[]>(() =>
    dateRowsFrom(service.dateOverrides),
  );
  // "Offered by all" is a live intent (see the API): when on, the chips show all
  // active barbers lit and a barber added later is auto-included. Toggling any
  // single chip switches to a hand-picked set. Seed from the stored flag; the
  // chip selection is seeded from the resolved staffIds so the UI matches state.
  const [offeredByAll, setOfferedByAll] = useState<boolean>(service.offeredByAll ?? false);
  const [staffIds, setStaffIds] = useState<string[]>(
    service.offeredByAll ? activeStaff.map((s) => s.id) : (service.staffIds ?? []),
  );
  // Calendar color (a SERVICE_COLORS key, or null = no color).
  const [color, setColor] = useState<string | null>(service.color ?? null);
  // Display-only daily slot target (0 = none). Only meaningful while UNGROUPED —
  // a grouped service is gauged by its group's target, so the field is hidden
  // and the value left untouched, exactly like the hours editor above.
  // Per-weekday HARD caps. Strings so a box can genuinely be empty, which is
  // what "no limit" is - a number cannot express it (0 would mean "closed").
  const [dayLimits, setDayLimits] = useState<Record<number, string>>(() => {
    const out: Record<number, string> = {};
    for (const [wd, n] of Object.entries(service.dailyLimits ?? {})) {
      out[Number(wd)] = String(n);
    }
    return out;
  });
  // Per-service available-hours rows (one window/day in v1), seeded from storage.
  const [hoursRows, setHoursRows] = useState<ServiceHoursRow[]>(() =>
    hoursRowsFromWindows(service.hoursWindows),
  );
  // Time-of-day price/duration windows ("after 9 PM: $60 / 20 min").
  const [timeRows, setTimeRows] = useState<TimeWindowRow[]>(() =>
    timeRowsFromOverrides(service.timeOverrides),
  );
  // The staff weekly hours behind this service, per weekday. The engine can
  // only offer times INSIDE them - a service window reaching past them is a
  // silent no-op the barber can't see anywhere else (the pilot set service
  // hours to extend his evening and concluded the site was broken when nothing
  // changed). Fetched once; capped at 4 barbers so a big shop doesn't fan out
  // requests - past that the union is wide enough that the warning is noise.
  const [staffSpans, setStaffSpans] = useState<Record<
    number,
    { startMin: number; endMin: number }[]
  > | null>(null);
  useEffect(() => {
    const relevant = (
      service.offeredByAll || (service.staffIds ?? []).length === 0
        ? activeStaff.map((s) => s.id)
        : (service.staffIds ?? [])
    ).slice(0, 4);
    if (relevant.length === 0) {
      setStaffSpans({});
      return;
    }
    let cancelled = false;
    void (async () => {
      const all: Record<number, { startMin: number; endMin: number }[]> = {};
      for (const id of relevant) {
        const r = await getAvailabilityAction(id);
        if (!r.ok || !r.data) continue;
        for (const rule of r.data.rules) {
          (all[rule.weekday] ??= []).push({
            startMin: rule.startMin,
            endMin: rule.endMin,
          });
        }
      }
      if (!cancelled) setStaffSpans(all);
    })();
    return () => {
      cancelled = true;
    };
    // Snapshot on open: the sheet is short-lived and the rules don't change
    // underneath it from here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [pending, start] = useTransition();

  // The targeted slots that could hide a window set below. Only ever adds a
  // warning, so a failed read just leaves the warning out.
  const [targetedSlots, setTargetedSlots] = useState<TargetedSlotRow[]>([]);
  useEffect(() => {
    let cancelled = false;
    void loadAction(listTargetedSlotsAction).then((res) => {
      if (!cancelled && res.ok && res.value.ok && res.value.slots) setTargetedSlots(res.value.slots);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Windows that reach outside the bookable hours, spelled per day. Bounds
  // (earliest open / latest close across the offering barbers) rather than
  // exact span coverage: the failure that burns people is "I set 9 PM but my
  // day ends at 7:30", not a mid-day gap.
  //
  // A ONE-BARBER shop never sees these: there, saving the service widens his
  // weekly rules to cover the windows (extendSoloStaffHoursFromServices on the
  // API), so the conflict this warns about cannot survive the save. Warning him
  // about a state he leaves by pressing the button he is already pressing would
  // be noise — he gets the note below instead.
  const isSoloShop = activeStaff.length === 1;
  const hoursConflicts: string[] = [];
  if (staffSpans !== null && !isSoloShop) {
    hoursRows.forEach((row, wd) => {
      if (row.mode !== "custom") return;
      const spans = staffSpans[wd] ?? [];
      for (const w of row.windows) {
        const s = hhmmToMinutes(w.start);
        const e = hhmmToMinutes(w.end);
        if (e <= s) continue;
        if (spans.length === 0) {
          hoursConflicts.push(
            `${WEEKDAYS[wd]}: no bookable hours that day — this window won't appear until you add ${WEEKDAYS[wd]} hours under Staff → Hours.`,
          );
          break;
        }
        const open = Math.min(...spans.map((x) => x.startMin));
        const close = Math.max(...spans.map((x) => x.endMin));
        if (e > close) {
          hoursConflicts.push(
            `${WEEKDAYS[wd]}: ends ${fmtClock(e)} but you're bookable until ${fmtClock(close)} — times past that won't be offered. Extend your hours under Staff → Hours to go later.`,
          );
        } else if (s < open) {
          hoursConflicts.push(
            `${WEEKDAYS[wd]}: starts ${fmtClock(s)} but you open at ${fmtClock(open)} — earlier times won't be offered.`,
          );
        }
      }
    });
  }

  // Times a saved window will never show because a targeted slot holds them
  // (targetedSlotHoursConflicts.ts). A day with a time window that changes the
  // length or opens hours is left out: the plain arithmetic isn't true there.
  const offeringStaff =
    service.offeredByAll || (service.staffIds ?? []).length === 0
      ? activeStaff.map((s) => s.id)
      : (service.staffIds ?? []);
  const slotWindowsByDay: Record<number, { startMin: number; endMin: number }[]> = {};
  hoursRows.forEach((row, wd) => {
    if (row.mode !== "custom") return;
    const reshaped = timeRows.some(
      (r) =>
        (r.durationMin.trim() !== "" || r.opensHours) && (r.days.length === 0 || r.days.includes(wd)),
    );
    if (reshaped) return;
    slotWindowsByDay[wd] = row.windows.map((w) => ({
      startMin: hhmmToMinutes(w.start),
      endMin: hhmmToMinutes(w.end),
    }));
  });
  const slotConflicts = targetedSlotHoursConflicts({
    windowsByDay: slotWindowsByDay,
    durationFor: (wd) => Number(dayDurations[wd]) || Number(duration),
    slots: targetedSlots,
    serviceId: service.id,
    staffIds: offeringStaff,
    timezone: timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
  }).map((c) => {
    const who =
      offeringStaff.length > 1 ? ` for ${staff.find((s) => s.id === c.staffId)?.name ?? vocab.providerNoun}` : "";
    const name = c.slotLabel ? ` “${c.slotLabel}”` : "";
    const next = new Date(`${c.nextDate}T12:00:00Z`).toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    });
    return {
      key: `${c.staffId}-${c.weekday}-${c.lostStartMin}`,
      text:
        `${WEEKDAYS[c.weekday]}: ${fmtClock(c.lostStartMin)} won't show${who}. Your ${fmtClock(c.slotStartMin)} ` +
        `targeted slot${name} is in the way (next on ${next}). Remove that targeted slot, or publish ` +
        `${fmtClock(c.lostStartMin)} as its own shorter targeted slot.`,
    };
  });

  // "Copy hours from" donors: other active services that actually configured
  // hours (an all-open donor would just wipe the rows to defaults).
  const hoursDonors = services.filter(
    (s) =>
      s.id !== service.id &&
      s.active &&
      Object.keys(s.hoursWindows ?? {}).length > 0,
  );

  function toggleStaff(id: string) {
    // Picking specific barbers means it's no longer "all".
    setOfferedByAll(false);
    setStaffIds((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  }
  function chooseAll() {
    setOfferedByAll(true);
    setStaffIds(activeStaff.map((s) => s.id));
  }
  // Flip every weekday at once (Drick: "an option to open all days instead of
  // checking one by one"). Preserves each row's windows.
  const allHoursCustom = hoursRows.every((r) => r.mode === "custom");
  function setAllHours(mode: ServiceHoursRow["mode"]) {
    setHoursRows((cur) => cur.map((r) => ({ ...r, mode })));
  }

  // 🔴 WHY A SAVE DIDN'T GO THROUGH IS SAID HERE, ABOVE SAVE - NEVER IN A
  // TOAST. The toast layer draws beneath this sheet, so on a phone every
  // refusal used to be invisible: Save looked dead, the barber closed the
  // sheet, and his edit was gone ("I save things in the services and they
  // don't save"). Success still toasts, because the sheet closes first.
  const [error, setError] = useState<string | null>(null);

  function save() {
    setError(null);
    if (!name.trim()) {
      setError("Name is required");
      return;
    }
    // Length and price are both parsed by lib/serviceFields, the same code the
    // add form uses. Clearing the box yields Number("")=0 and letters yield NaN
    // - both are user errors, not "0 minutes" and not a FREE service, so they
    // are caught here with a specific message rather than a generic 400.
    const parsedDuration = parseDuration(String(duration), {
      min: MIN_SERVICE_MINUTES,
      max: MAX_SERVICE_MINUTES,
    });
    if (!parsedDuration.ok) {
      setError(parsedDuration.error);
      return;
    }
    // Price is optional - blank means "no set price" and must stay saveable.
    const parsedPrice = parsePrice(price);
    if (!parsedPrice.ok) {
      setError(parsedPrice.error);
      return;
    }
    const priceNum = parsedPrice.value;
    // A custom window whose end is not after its start is a user error, not a
    // "closed" instruction - block save so they don't silently lose the day.
    // A grouped service's hours are its own (a group only shares its "at once"
    // cap), so these rows are always checked and always sent.
    if (hasInvalidHoursRow(hoursRows)) {
      setError("Service hours: each window's end must be after its start");
      setOpenRow("hours");
      return;
    }
    const dayErr = dayOverridesError(dayPrices, dayDurations);
    if (dayErr) {
      setError(dayErr);
      setOpenRow("byDay");
      return;
    }
    // Time windows validated with a SPECIFIC message (end>start, price/minutes
    // present + valid, no overlaps) so a mistake doesn't surface as a bare 400.
    const timeErr = timeRowsError(timeRows);
    if (timeErr) {
      setError(timeErr);
      setOpenRow("byTime");
      return;
    }
    // If hand-picking, at least one barber must be selected (an empty pick that
    // isn't "all" would offer the service to nobody).
    if (!offeredByAll && staffIds.length === 0) {
      setError(`Pick at least one ${vocab.providerNoun}, or choose All`);
      setOpenRow("who");
      return;
    }
    const written = {
      name: name.trim(),
      // Send trimmed values (empty string clears the column server-side).
      description: description.trim(),
      imageUrl: imageUrl.trim(),
      durationMin: parsedDuration.value ?? MIN_SERVICE_MINUTES,
      price: priceNum,
      // Always send the FULL maps (including {}) so clearing an override or a
      // restriction actually persists - PATCH is partial, absent = unchanged.
      dailyLimits: buildDailyLimits(dayLimits),
      priceOverrides: buildPriceOverrides(dayPrices),
      dateOverrides: buildDateOverrides(specialDates, shopToday),
      durationOverrides: buildDurationOverrides(dayDurations),
      // Same rule for the time windows ([] clears them all).
      timeOverrides: buildTimeOverrides(timeRows),
      // Always sent now, grouped or not: the service owns its hours. This was
      // omitted for a grouped service back when the group's windows overrode
      // them - which meant the editor could show a grid that was impossible to
      // save.
      hoursWindows: buildHoursWindows(hoursRows),
      color,
      // offeredByAll wins server-side; send staffIds only for the hand-picked
      // case so a later-added barber is auto-included when "all" is chosen.
      offeredByAll,
      staffIds: offeredByAll ? undefined : staffIds,
    };
    start(async () => {
      let r: Awaited<ReturnType<typeof updateServiceAction>>;
      try {
        r = await updateServiceAction(service.id, written);
      } catch {
        // The phone lost its connection before the server could answer.
        r = { ok: false, error: "network_error" };
      }
      if (!r.ok) {
        setError(serviceSaveRefusal(r));
        const row = r.field ? SERVICE_FIELD_ROW[r.field] : undefined;
        if (row) setOpenRow(row);
        return;
      }
      // What was just written, for the list and the next open of this editor
      // until the page's refresh lands (see justSaved.ts).
      onSaved({
        ...base,
        name: written.name,
        description: written.description || null,
        imageUrl: written.imageUrl || null,
        durationMin: written.durationMin,
        price: written.price,
        dailyLimits: written.dailyLimits,
        priceOverrides: written.priceOverrides,
        dateOverrides: written.dateOverrides,
        durationOverrides: written.durationOverrides,
        timeOverrides: written.timeOverrides.map((w) => ({
          ...w,
          price: w.price ?? null,
          durationMin: w.durationMin ?? null,
        })),
        hoursWindows: written.hoursWindows,
        color: written.color,
        offeredByAll: written.offeredByAll,
        staffIds: written.offeredByAll ? activeStaff.map((s) => s.id) : staffIds,
      });
      toast("Service updated", "success");
      onClose();
    });
  }

  // The dates sheet takes the page's place while it is open. Everything typed
  // here is state of THIS component, so it is all still there on the way back.
  if (datesOpen) {
    return (
      <ServiceDatesSheet
        service={base}
        staff={staff}
        timezone={zone}
        onClose={closeDates}
        onSaved={(dateHours, dateOverrides) => {
          const next = { ...base, dateHours, dateOverrides };
          // 🔴 Save here sends the WHOLE map of dated prices. If the sheet
          // just changed one, the rows below must hold the new map, or the
          // next Save would write the old prices back over it.
          if (JSON.stringify(dateOverrides) !== JSON.stringify(base.dateOverrides ?? {})) {
            setSpecialDates(dateRowsFrom(dateOverrides));
          }
          setBase(next);
          onSaved(next);
        }}
      />
    );
  }

  const headingHex = serviceColorHex(color);
  const datedDays = upcomingDatedDays(base, shopToday);

  return (
    <Sheet
      title="Edit service"
      heading={
        <span className="flex items-center gap-3">
          {headingHex && (
            <span
              aria-hidden="true"
              className="h-10 w-1.5 shrink-0 rounded-full"
              style={{ backgroundColor: headingHex }}
            />
          )}
          <span className="min-w-0">
            <span className="block truncate">{base.name}</span>
            <span className="block font-sans text-xs font-normal text-muted">
              {groupName ? `${groupName} · ` : ""}
              {isHiddenService(base) ? "Hidden from clients" : "Shown to clients"}
            </span>
          </span>
        </span>
      }
      onClose={onClose}
    >
      <div className="flex flex-col gap-5">
        <SettingGroup title="The basics">
          {/* The three a barber changes most are never behind a tap. Each
              carries a real label, and the unit sits INSIDE the box so it is
              still on screen once a number is typed. */}
          <div className="grid gap-2 border-b border-subtle p-3.5 sm:grid-cols-[1fr_110px_110px]">
            <label className="block min-w-0">
              <span className={cn(labelCls, "block")}>Service name</span>
              <input
                className={cn(field, "mt-1")}
                placeholder={`e.g. ${cap(vocab.serviceNoun)} - Classic`}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <MinutesNumberField
              value={duration}
              onChange={setDuration}
              min={MIN_SERVICE_MINUTES}
              placeholder="30"
            />
            <MoneyField value={price} onChange={setPrice} placeholder="45" />
          </div>

          {/* What the client reads on the booking card: a description (one
              line per bullet works, e.g. an "INCLUDES:" list) and a photo. */}
          <SettingRow
            id="svc-details"
            label="Description and photo"
            value={detailsValue(description, imageUrl)}
            open={openRow === "details"}
            onToggle={() => toggleRow("details")}
          >
            <div className="flex flex-col gap-4">
              <div>
                <span className={labelCls}>Description (shown on the booking page)</span>
                <textarea
                  className={cn(field, "mt-1 min-h-[96px] resize-y leading-relaxed")}
                  placeholder={"What's included, e.g.\nThe VIP Package — most requested\nINCLUDES:\n• Your signature service\n• A finishing touch"}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  maxLength={800}
                />
                <span className="mt-0.5 block text-[11px] text-muted/80">
                  Line breaks are kept — put each “includes” item on its own line.
                </span>
              </div>
              <div className="max-w-[220px]">
                <ImageField
                  label="Photo (shown on the booking card)"
                  hint={`A square photo of the ${vocab.serviceNoun}/result. Optional.`}
                  value={imageUrl}
                  onChange={setImageUrl}
                  kind="service"
                  aspect="square"
                />
              </div>
            </div>
          </SettingRow>

          {activeStaff.length > 0 && (
            <SettingRow
              id="svc-who"
              label="Who does it"
              value={whoValue(
                offeredByAll,
                activeStaff.filter((s) => staffIds.includes(s.id)).map((s) => s.name),
              )}
              open={openRow === "who"}
              onToggle={() => toggleRow("who")}
            >
              <p className="text-[11px] text-muted">
                {offeredByAll
                  ? `All ${vocab.providerNounPlural}, including any added later.`
                  : `Only the ${vocab.providerNounPlural} picked here.`}
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                {/* "All" is a live intent: pick it and every barber - now or added
                    later - offers this service. Picking individuals switches off it. */}
                <button
                  type="button"
                  onClick={chooseAll}
                  className={cn(
                    "min-h-[44px] rounded-xl border px-4 text-sm transition-colors",
                    offeredByAll
                      ? "border-gold/60 bg-gold/10 text-gold"
                      : "border-subtle text-muted",
                  )}
                >
                  All {vocab.providerNounPlural}
                </button>
                {activeStaff.map((s) => (
                  <button
                    type="button"
                    key={s.id}
                    onClick={() => toggleStaff(s.id)}
                    className={cn(
                      "min-h-[44px] rounded-xl border px-4 text-sm transition-colors",
                      !offeredByAll && staffIds.includes(s.id)
                        ? "border-gold/60 bg-gold/10 text-gold"
                        : "border-subtle text-muted",
                    )}
                  >
                    {s.name}
                  </button>
                ))}
              </div>
            </SettingRow>
          )}

          {/* Tints this service's appointment blocks so the day view is
              scannable by cut type. */}
          <SettingRow
            id="svc-color"
            label="Calendar color"
            value={colorValue(color)}
            open={openRow === "color"}
            onToggle={() => toggleRow("color")}
          >
            <ColorSwatchPicker value={color} onChange={setColor} />
          </SettingRow>
        </SettingGroup>

        <div className="flex flex-col gap-2">
          <SettingGroup title="When it can be booked">
            {/* Per-service hours — THE one place these are edited, whether or
                not the service is in a group. Open = whenever the barber works;
                a custom day limits this service ("only 10:00-14:00"). It
                intersects with the barber's weekly hours - it never widens
                them. A group only shares booking limits; hours belong to the
                service. */}
            <SettingRow
              id="svc-hours"
              label="Weekly hours"
              value={
                hoursRows.every((r) => r.mode === "any") ? "Regular hours" : hoursSummary(hoursRows)
              }
              open={openRow === "hours"}
              onToggle={() => toggleRow("hours")}
            >
              <div className="flex items-center justify-end">
                {/* Flip every day in one tap instead of one by one. */}
                <button
                  type="button"
                  onClick={() => setAllHours(allHoursCustom ? "any" : "custom")}
                  className="shrink-0 rounded-md border border-subtle px-3 py-1 text-xs text-muted transition-colors hover:border-gold/50 hover:text-gold"
                >
                  {allHoursCustom ? "All days: open" : "All days: custom"}
                </button>
              </div>
              <p className="mt-1.5 text-[11px] leading-relaxed text-muted">
                Open = whenever the {vocab.providerNoun} works that day. Custom = only the windows
                you set (add a second window for a split day). Not open = no
                bookings that day.{" "}
                <span className="text-offwhite">
                  These can only narrow when you&apos;re bookable
                </span>{" "}
                — to work later than your day currently ends, extend your hours
                under Staff → Hours.
                {groupName ? (
                  <>
                    {" "}
                    These are this service&apos;s own hours —{" "}
                    <span className="text-offwhite">“{groupName}”</span> only shares
                    booking limits with it, not hours.
                  </>
                ) : null}
              </p>
              {hoursDonors.length > 0 && (
                <label className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted">
                  Copy hours from
                  <select
                    className="rounded-lg border border-subtle bg-charcoal-700 px-2 py-1 text-xs text-offwhite"
                    value=""
                    onChange={(e) => {
                      const donor = hoursDonors.find((d) => d.id === e.target.value);
                      if (donor) {
                        setHoursRows(hoursRowsFromWindows(donor.hoursWindows));
                        setCopiedFrom(donor.name);
                      }
                    }}
                    aria-label="Copy hours from another service"
                  >
                    <option value="">another service…</option>
                    {hoursDonors.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                  <span className="text-muted/70">(replaces the rows below — save to keep)</span>
                </label>
              )}
              {/* Said here, not in a toast: this sheet covers the toast on a phone. */}
              {copiedFrom && (
                <p role="status" className="mt-1.5 text-[11px] text-emerald-soft">
                  Hours copied from {copiedFrom}. Save to keep them.
                </p>
              )}
              <AvailableHoursRows
                rows={hoursRows}
                onChange={setHoursRows}
                ariaScope="this service"
              />
              {isSoloShop && (
                <p className="mt-2 text-[11px] leading-relaxed text-muted/80">
                  You&rsquo;re the only {vocab.providerNoun} here, so these are your hours —
                  saving opens your schedule to match, and you never have to retype
                  them under Staff &rarr; Hours. To book less, shorten them here or
                  trim your hours there.
                </p>
              )}
              {hoursConflicts.length > 0 && (
                <div
                  role="alert"
                  className="mt-2 flex flex-col gap-1 rounded-xl border border-warning-soft/40 bg-warning-soft/10 px-3 py-2 text-[11px] leading-relaxed text-warning-soft"
                >
                  {hoursConflicts.map((c) => (
                    <p key={c}>{c}</p>
                  ))}
                </div>
              )}
            </SettingRow>

            {/* This service's own hours (and price) on days the barber picks:
                "Thanksgiving week I open at 8". Its own sheet, saved on its own. */}
            <GoRow
              label="Special dates"
              hint="Different hours or price on days you pick."
              value={datedDays > 0 ? `${datedDays} coming up` : "None"}
              onClick={() => setDatesOpen(true)}
            />

            {/* How MANY of this service will be taken per day. */}
            <SettingRow
              id="svc-limits"
              label="Most per day"
              value={limitsValue(dayLimits)}
              open={openRow === "limits"}
              onToggle={() => toggleRow("limits")}
            >
              <DailyLimitsEditor
                limits={dayLimits}
                onChange={(wd, v) => setDayLimits((cur) => ({ ...cur, [wd]: v }))}
              />
            </SettingRow>
          </SettingGroup>

          {/* Outside the rows: the hours row opens closed, and this explains
              why a time saved correctly is still missing from the booking page. */}
          {slotConflicts.length > 0 && (
            <div
              role="status"
              className="flex flex-col gap-1 rounded-xl border border-warning-soft/40 bg-warning-soft/10 px-3 py-2 text-[11px] leading-relaxed text-warning-soft"
            >
              {slotConflicts.map((c) => (
                <p key={c.key}>{c.text}</p>
              ))}
            </div>
          )}
        </div>

        <SettingGroup title="Price and length changes">
          <SettingRow
            id="svc-by-day"
            label="By day of the week"
            value={byDayValue(dayPrices, dayDurations)}
            open={openRow === "byDay"}
            onToggle={() => toggleRow("byDay")}
          >
            <VaryByDayEditor
              dayPrices={dayPrices}
              dayDurations={dayDurations}
              basePrice={price}
              baseDuration={duration}
              onPrice={(wd, v) => setDayPrices((cur) => ({ ...cur, [wd]: v }))}
              onDuration={(wd, v) => setDayDurations((cur) => ({ ...cur, [wd]: v }))}
              heading={false}
            />
          </SettingRow>

          {/* "After 9 PM this runs $60 and takes 20 min". Inside a window the
              slot grid steps by the window's length and the client sees (and
              is charged) the window's price. */}
          <SettingRow
            id="svc-by-time"
            label="By time of day"
            value={byTimeValue(timeRows)}
            open={openRow === "byTime"}
            onToggle={() => toggleRow("byTime")}
          >
            <VaryByTimeEditor
              rows={timeRows}
              onChange={setTimeRows}
              basePrice={price}
              baseDuration={duration}
              heading={false}
            />
          </SettingRow>

          {/* A price on one named date. It OUTRANKS the two rows above. */}
          <SettingRow
            id="svc-by-date"
            label="On one date"
            value={datePricesValue(specialDates, shopToday)}
            open={openRow === "byDate"}
            onToggle={() => toggleRow("byDate")}
          >
            <SpecialDatesEditor
              rows={specialDates}
              onChange={setSpecialDates}
              basePrice={price}
              today={shopToday}
            />
          </SettingRow>
        </SettingGroup>

        <SettingGroup title="Extras">
          <InfoRow
            label="Add-ons"
            value={addOnsValue(addOns, service.id)}
            hint="Add-ons are set up under Services → Extras."
          />
        </SettingGroup>

        {/* "Daily target" USED TO SIT ON THIS SCREEN, one field below the
            daily LIMIT. Two boxes that looked alike, both a number of cuts a
            day, and only one of them stopped a booking - a barber who mixed
            them up turned away work to make a number look right. A goal is not
            an availability setting, so Insights owns it. Existing targets are
            untouched and the calendar gauge still reads them. */}
        <p className="text-[11px] text-muted">
          Looking for a <span className="text-offwhite">daily target</span>? That
          is a goal, not an availability rule — set it under{" "}
          <Link href="/dashboard/insights" className="text-gold hover:underline">
            Insights → Services
          </Link>
          . Most per day is the one that actually stops a booking.
        </p>

        <div className="flex flex-col gap-2">
          {/* Directly above the button the barber just pressed - an error he has
              to scroll back up to find is an error that goes unread. */}
          {error && (
            <p role="alert" className="text-sm text-danger-soft">
              {error}
            </p>
          )}
          <button
            type="button"
            onClick={save}
            disabled={pending}
            className="min-h-[44px] self-start rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-on-primary disabled:opacity-50"
          >
            {pending ? "Saving…" : "Save changes"}
          </button>
        </div>

        <ServiceOwnActions
          service={base}
          groupName={groupName}
          onVisibility={(hidden: boolean) => {
            const next = { ...base, visibility: hidden ? ("hidden" as const) : ("public" as const) };
            setBase(next);
            onSaved(next);
          }}
          onRemoved={() => {
            toast("Service removed", "success");
            onClose();
          }}
        />
      </div>
    </Sheet>
  );
}

/** Which part of the service a refused value was in, by the API's field name. */
const SERVICE_FIELD_LABEL: Record<string, string> = {
  name: "the name",
  description: "the description",
  imageUrl: "the photo",
  durationMin: "the length",
  price: "the price",
  priceOverrides: "the prices by day",
  dateOverrides: "the holiday prices",
  durationOverrides: "the lengths by day",
  dailyLimits: "the daily limits",
  timeOverrides: "the time windows",
  hoursWindows: "the hours",
  color: "the color",
  staffIds: "who offers it",
  offeredByAll: "who offers it",
};

/** The row whose editor holds a refused value, so a refusal can open it. */
const SERVICE_FIELD_ROW: Record<string, string> = {
  description: "details",
  imageUrl: "details",
  priceOverrides: "byDay",
  durationOverrides: "byDay",
  dateOverrides: "byDate",
  dailyLimits: "limits",
  timeOverrides: "byTime",
  hoursWindows: "hours",
  color: "color",
  staffIds: "who",
  offeredByAll: "who",
};

/** A refused save, in words the barber can act on. Nothing was changed in every case. */
export function serviceSaveRefusal(r: { error?: string; field?: string }): string {
  if (r.error === "network_error") {
    return "Couldn't connect. Check your connection and tap Save again - nothing was changed.";
  }
  if (r.error === "not_found") return "This service was removed. Close this and refresh the page.";
  const where = r.field ? SERVICE_FIELD_LABEL[r.field] : undefined;
  return where
    ? `Couldn't save - check ${where}. Nothing was changed.`
    : "Couldn't save. Nothing was changed - tap Save again.";
}

//  Targeted slots (one-off special-priced bookable slots under a service)

function TargetedSlotsManager({
  services,
  staff,
  timezone,
  toast,
  embedded = false,
  onData,
  focusSlot = null,
}: {
  /** Inside a row that already says "Targeted slots": no card, no title. */
  embedded?: boolean;
  /**
   * Every read of the list, handed up: the Special dates list shows the
   * one-time openings from the SAME read, so the two cannot disagree. null =
   * the read failed.
   */
  onData?: (data: { slots: TargetedSlotRow[]; rules: TargetedSlotRuleRow[] } | null) => void;
  /** The Special dates list asked to see this slot: open it and bring it into view. */
  focusSlot?: { id: string; n: number } | null;
  services: ServiceRow[];
  staff: StaffRow[];
  timezone: string; // IANA shop tz - the datetime input is shop wall clock
  toast: Toast;
}) {
  const vocab = useVocab();
  const activeServices = services.filter((s) => s.active);
  const activeStaff = staff.filter((s) => s.active);
  const [slots, setSlots] = useState<TargetedSlotRow[] | null>(null);
  const [rules, setRules] = useState<TargetedSlotRuleRow[]>([]);
  // The last read failed. Without this a failed first read left the card at
  // `slots === null` forever: the publish form and nothing under it - not the
  // list, not "No targeted slots yet" (Drick, 2026-10-20, with 86 live).
  const [loadFailure, setLoadFailure] = useState<LoadFailure | null>(null);
  // A duplicate we just made and want to open for review. The id exists before
  // the refreshed list does, so it waits here until the rule shows up.
  const [pendingEditRuleId, setPendingEditRuleId] = useState<string | null>(null);
  const [serviceId, setServiceId] = useState("");
  // Every OTHER service this slot is also bookable as. serviceId stays the
  // primary (the API keeps it denormalised on the row); this is the rest of
  // the set. ONE physical slot, several doors into it.
  const [alsoServiceIds, setAlsoServiceIds] = useState<string[]>([]);
  const [staffId, setStaffId] = useState("");
  const [label, setLabel] = useState("");
  // "One time" = the classic single date+time (optionally repeated weekly).
  // "Weekly schedule" = pick weekdays + times, ONE rule ("every night 9pm").
  const [mode, setMode] = useState<"once" | "weekly">("once");
  const [when, setWhen] = useState(""); // datetime-local string (once-mode)
  // Weekly mode: start–end windows per weekday key "0"(Sun).."6". A day with
  // no key is off — same key-presence convention as service hours. Each
  // window's length publishes as that occurrence's durationMin override.
  const [weekTimes, setWeekTimes] = useState<Record<string, WeekRange[]>>({});
  const [startDate, setStartDate] = useState(""); // YYYY-MM-DD, blank = today
  const [minutes, setMinutes] = useState(30);
  // Weekly mode: fill each window with repeating `minutes`-long bookings
  // (Drick's "my hours are set but only one appointment shows" — a window
  // used to publish exactly ONE slot as long as the window itself). Default
  // ON for new rules; editing derives it from what the rule stored, so an
  // old one-slot series stays a one-slot series until the barber flips it.
  const [fillWindows, setFillWindows] = useState(true);
  const [price, setPrice] = useState("");
  const [repeatWeeks, setRepeatWeeks] = useState(0);
  // "Until I turn it off" — an indefinite weekly series (Drick: capping at N
  // weeks means re-publishing forever). Mutually exclusive with the spinner.
  const [repeatForever, setRepeatForever] = useState(false);
  // Hand-picked slot ids for bulk remove ("select to delete").
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // Which series cards are expanded to their individual dates.
  const [openRules, setOpenRules] = useState<Set<string>>(new Set());
  // Same for one-off slots: collapsed by default, details on request.
  const [openSlotIds, setOpenSlotIds] = useState<Set<string>>(new Set());
  // Series being edited: the publish form becomes its edit form (Drick's
  // barber: "No way to edit Targeted Slots" - the only verbs were turn off and
  // remove, so a wrong time meant retyping the whole schedule).
  const [editingRule, setEditingRule] = useState<TargetedSlotRuleRow | null>(null);
  // One occurrence being edited inline (unbooked only).
  const [editingSlotId, setEditingSlotId] = useState<string | null>(null);
  const [editWhen, setEditWhen] = useState("");
  const [editMinutes, setEditMinutes] = useState(30);
  const [editPrice, setEditPrice] = useState("");
  const [pending, start] = useTransition();
  // 🔴 READING THE LIST NEVER LOCKS PUBLISH. One shared transition meant the
  // Publish button sat disabled for as long as the list was loading, and the
  // list once loaded for minutes - Drick (2026-11-07) could not add a 7pm slot
  // at all. Publishing needs nothing from the list, so only the buttons ON the
  // list (which act on rows that may be about to change) wait for it. A plain
  // flag, not a second transition: the suite's React 18 drops a transition's
  // pending at its first await, so only a flag is the same in tests and prod.
  const [loading, setLoading] = useState(false);
  const listBusy = pending || loading;
  // The edit form is the publish form at the top of the card, often a long
  // scroll above the series' own Edit button - on a phone the tap looked dead.
  const editBannerRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (editingRule) editBannerRef.current?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  }, [editingRule]);

  function refresh() {
    setLoading(true);
    void loadAction(listTargetedSlotsAction).then((res) => {
      if (res.ok && res.value.ok && res.value.slots) {
        setSlots(res.value.slots);
        setRules(res.value.rules ?? []);
        setSelected(new Set());
        setLoadFailure(null);
        onData?.({ slots: res.value.slots, rules: res.value.rules ?? [] });
      } else {
        setLoadFailure(res.ok ? "failed" : res.failure);
        onData?.(null);
      }
      setLoading(false);
    });
  }
  // First load on mount (no server plumbing needed for a settings subsection).
  useEffect(() => {
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Asked for from the Special dates list. Opening is immediate; the move
  // waits a tick, because the row this tool sits in brings ITSELF into view
  // when it opens, and that would otherwise land after this and win.
  const focusN = focusSlot?.n;
  useEffect(() => {
    if (!focusSlot) return;
    const id = focusSlot.id;
    setOpenSlotIds((cur) => new Set(cur).add(id));
    const timer = setTimeout(() => {
      document.getElementById(`tslot-${id}`)?.scrollIntoView?.({ block: "start" });
    }, 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusN]);

  // A duplicate must open in edit mode - the barber has to review and publish
  // it, and a draft they never see is a draft that never goes live. The copy's
  // id is known immediately but the rule object only exists after the refresh,
  // so this waits for it rather than racing it.
  useEffect(() => {
    if (!pendingEditRuleId) return;
    const fresh = rules.find((r) => r.id === pendingEditRuleId);
    if (!fresh) return;
    setPendingEditRuleId(null);
    beginEditRule(fresh);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingEditRuleId, rules]);

  function duplicateRule(rule: TargetedSlotRuleRow) {
    start(async () => {
      const r = await duplicateTargetedRuleAction(rule.id);
      if (r.ok) {
        toast("Copied — review it, then publish", "success");
        if (r.ruleId) setPendingEditRuleId(r.ruleId);
        refresh();
      } else toast("Couldn't duplicate", "error");
    });
  }

  function duplicateSlot(t: TargetedSlotRow) {
    start(async () => {
      const r = await duplicateTargetedSlotAction(t.id);
      toast(
        r.ok ? "Copied — it's off until you turn it on" : "Couldn't duplicate",
        r.ok ? "success" : "error",
      );
      if (r.ok) refresh();
    });
  }

  /** Seed the publish form with a rule so it becomes that rule's edit form. */
  function beginEditRule(rule: TargetedSlotRuleRow) {
    setEditingRule(rule);
    setMode("weekly");
    setServiceId(rule.serviceId);
    setAlsoServiceIds((rule.serviceIds ?? []).filter((id) => id !== rule.serviceId));
    setStaffId(rule.staffId);
    setLabel(rule.label ?? "");
    setMinutes(rule.durationMin);
    setPrice(String(rule.price));
    // Inverse of the publish mapping: each stored time's duration (or the base)
    // becomes the window's end again, so the grid shows what was published.
    const seeded: Record<string, WeekRange[]> = {};
    for (const [wd, times] of Object.entries(rule.schedule)) {
      seeded[wd] = times.map((t) => ({
        start: minutesToHhmm(t.startMin),
        end: minutesToHhmm(t.startMin + (t.durationMin ?? rule.durationMin)),
      }));
    }
    setWeekTimes(seeded);
    // A rule published with slotMin was filling its windows; one without was
    // the original one-slot-per-window shape. Keep whichever it was.
    setFillWindows(
      Object.values(rule.schedule)
        .flat()
        .some((t) => typeof t.slotMin === "number"),
    );
    setStartDate("");
    setRepeatForever(rule.indefinite);
    setRepeatWeeks(0);
  }

  function cancelEdit() {
    setEditingRule(null);
    setLabel("");
    setWeekTimes({});
    setStartDate("");
    setPrice("");
    setRepeatWeeks(0);
    setRepeatForever(false);
    setMode("once");
  }

  function addWeekly() {
    const days = Object.entries(weekTimes).filter(([, t]) => t.length > 0);
    if (!serviceId || !staffId || !price.trim() || days.length === 0) {
      toast(`Pick a service, ${vocab.providerNoun}, price, and at least one day & time`, "error");
      return;
    }
    // Each window's LENGTH is what the server stores, so an end that isn't
    // after its start has no meaning - catch it here rather than let the API
    // 400 with a generic message. 600 min is the schema's per-time ceiling.
    for (const [wd, ranges] of days) {
      for (const r of ranges) {
        const span = hhmmToMinutes(r.end) - hhmmToMinutes(r.start);
        if (span < 5 || span > 600) {
          toast(
            `${WEEKDAYS[Number(wd)]}: ${fmtWallTime(hhmmToMinutes(r.start))}–${fmtWallTime(
              hhmmToMinutes(r.end),
            )} must end after it starts, and run 5–600 minutes`,
            "error",
          );
          return;
        }
        // Filling a window with slots needs at least one whole slot to fit -
        // publishing a special that can never materialize would be a silent
        // lie, so refuse it here with the window named.
        if (fillWindows && minutes > span) {
          toast(
            `${WEEKDAYS[Number(wd)]}: a ${minutes}-min booking doesn't fit in ${fmtWallTime(
              hhmmToMinutes(r.start),
            )}–${fmtWallTime(hhmmToMinutes(r.end))} — widen the window or shorten the booking`,
            "error",
          );
          return;
        }
      }
    }
    const schedule = Object.fromEntries(
      days.map(([wd, ranges]) => [
        wd,
        [...ranges]
          .sort((a, b) => hhmmToMinutes(a.start) - hhmmToMinutes(b.start))
          .map((r) => ({
            start: r.start,
            // The window's length IS this occurrence's duration; it
            // overrides the rule's base minutes for just this time.
            durationMin: hhmmToMinutes(r.end) - hhmmToMinutes(r.start),
            // Filling: the window packs repeating `minutes`-long bookings
            // instead of publishing one slot as long as itself.
            ...(fillWindows ? { slotMin: minutes } : {}),
          })),
      ]),
    );
    // Editing: same form, same validation - PATCH instead of POST. The server
    // regenerates future unbooked dates; booked ones keep their claim.
    if (editingRule) {
      const ruleId = editingRule.id;
      start(async () => {
        const r = await updateTargetedSlotRuleAction(ruleId, {
          label: label.trim(),
          // The "Also bookable as" chips stay tappable while editing, so what
          // they show is sent - it used to be dropped while the toast said
          // "Series updated".
          serviceIds: [serviceId, ...alsoServiceIds],
          durationMin: minutes,
          price: Number(price),
          schedule,
        });
        if (r.ok) {
          toast("Series updated", "success");
          cancelEdit();
          refresh();
        } else toast("Couldn't update", "error");
      });
      return;
    }
    start(async () => {
      const r = await createTargetedScheduleAction({
        staffId,
        serviceId,
        serviceIds: [serviceId, ...alsoServiceIds],
        label: label.trim() || undefined,
        durationMin: minutes,
        price: Number(price),
        schedule,
        startDate: startDate || undefined,
        repeatWeeks: !repeatForever && repeatWeeks > 0 ? repeatWeeks : undefined,
        repeatForever: repeatForever || undefined,
      });
      if (r.ok) {
        toast("Schedule published", "success");
        setLabel("");
        setWeekTimes({});
        setStartDate("");
        setPrice("");
        setRepeatWeeks(0);
        refresh();
      } else toast("Couldn't publish", "error");
    });
  }

  function add() {
    if (mode === "weekly") {
      addWeekly();
      return;
    }
    if (!serviceId || !staffId || !when || !price.trim()) {
      toast(`Pick a service, ${vocab.providerNoun}, time, and price`, "error");
      return;
    }
    // datetime-local is naive wall clock; interpret in the SHOP's tz (the zone
    // the public page + calendar render in) - new Date(when) would use the
    // device's zone and publish the slot (or anchor a weekly series) at the
    // wrong shop-local time whenever the barber's device isn't in the shop tz.
    const [day, time] = when.split("T");
    const [y, m, d] = (day ?? "").split("-").map(Number);
    const [hh, mm] = (time ?? "").split(":").map(Number);
    const startsAt = zonedWallTimeToUtc(y!, m! - 1, d!, hh! * 60 + mm!, timezone);
    if (Number.isNaN(startsAt.getTime()) || startsAt.getTime() <= Date.now()) {
      toast("Pick a future time", "error");
      return;
    }
    start(async () => {
      const r = await createTargetedSlotAction({
        staffId,
        serviceId,
        serviceIds: [serviceId, ...alsoServiceIds],
        label: label.trim() || undefined,
        startsAt: startsAt.toISOString(),
        durationMin: minutes,
        price: Number(price),
        repeatWeeks: !repeatForever && repeatWeeks > 0 ? repeatWeeks : undefined,
        repeatForever: repeatForever || undefined,
      });
      if (r.ok) {
        toast(repeatForever ? "Series published" : "Slot published", "success");
        setLabel("");
        setWhen("");
        setPrice("");
        setRepeatWeeks(0);
        setRepeatForever(false);
        refresh();
      } else toast("Couldn't publish", "error");
    });
  }

  function remove(id: string) {
    start(async () => {
      const r = await deleteTargetedSlotAction(id);
      toast(r.ok ? "Slot removed" : "Couldn't remove (already booked?)", r.ok ? "success" : "error");
      refresh();
    });
  }

  /** "2026-08-07T20:45" in the SHOP's tz for the datetime-local prefill —
   *  device-local formatting would show a different hour than was published. */
  function toShopLocalInput(iso: string): string {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(new Date(iso));
    const get = (t: string) => parts.find((x) => x.type === t)?.value ?? "00";
    return `${get("year")}-${get("month")}-${get("day")}T${get("hour") === "24" ? "00" : get("hour")}:${get("minute")}`;
  }

  function beginEditSlot(t: TargetedSlotRow) {
    setEditingSlotId(t.id);
    setEditWhen(toShopLocalInput(t.startsAt));
    setEditMinutes(t.durationMin);
    setEditPrice(String(t.price));
  }

  function saveSlotEdit(id: string) {
    const [day, time] = editWhen.split("T");
    const [y, m, d] = (day ?? "").split("-").map(Number);
    const [hh, mm] = (time ?? "").split(":").map(Number);
    // Same wall-clock interpretation as publish: the shop's tz, not the device's.
    const startsAt = zonedWallTimeToUtc(y!, m! - 1, d!, hh! * 60 + mm!, timezone);
    if (Number.isNaN(startsAt.getTime()) || startsAt.getTime() <= Date.now()) {
      toast("Pick a future time", "error");
      return;
    }
    // 🔴 A cleared box is not $0. Number("") is 0, so a blank price used to
    // publish the special as free.
    const parsedPrice = parsePrice(editPrice);
    if (!parsedPrice.ok) {
      toast(parsedPrice.error, "error");
      return;
    }
    if (parsedPrice.value === null) {
      toast("Enter a price", "error");
      return;
    }
    const price = parsedPrice.value;
    start(async () => {
      const r = await updateTargetedSlotAction(id, {
        startsAt: startsAt.toISOString(),
        durationMin: editMinutes,
        price,
      });
      toast(r.ok ? "Slot updated" : "Couldn't update (already booked?)", r.ok ? "success" : "error");
      if (r.ok) {
        setEditingSlotId(null);
        refresh();
      }
    });
  }

  function removeRule(rule: TargetedSlotRuleRow) {
    // One tap used to end the whole series, and nothing turns one back on: the
    // barber rebuilt every day, time and price from scratch.
    const name = rule.label?.trim() ? `"${rule.label.trim()}"` : "this series";
    const question = rule.indefinite
      ? `Turn off ${name}? Its open dates are removed and it stops repeating. Booked visits stay. It can't be turned back on, so to change it, use Edit instead.`
      : `Remove ${name}? Every upcoming open date in it is deleted. Booked visits stay. This can't be undone.`;
    if (!window.confirm(question)) return;
    start(async () => {
      const r = await deleteTargetedSlotRuleAction(rule.id);
      toast(
        r.ok
          ? rule.indefinite
            ? "Series turned off"
            : "Series removed"
          : "Couldn't remove",
        r.ok ? "success" : "error",
      );
      refresh();
    });
  }

  function removeSelected() {
    const ids = [...selected];
    if (ids.length === 0) return;
    start(async () => {
      const r = await bulkDeleteTargetedSlotsAction(ids);
      toast(r.ok ? "Selected slots removed" : "Couldn't remove", r.ok ? "success" : "error");
      refresh();
    });
  }

  function toggleSelected(id: string) {
    setSelected((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  // Shop tz, matching the input interpretation above and the calendar/public
  // page - device-local rendering would show a different hour than was set.
  const whenFmt = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  // Names resolve against the FULL lists: a rule whose barber was since
  // deactivated must still say who it was, not "?". The publish selects below
  // keep offering active people only.
  const nameOf = (list: { id: string; name: string }[], id: string) =>
    list.find((x) => x.id === id)?.name ?? "?";

  return (
    <ToolShell
      embedded={embedded}
      title="Targeted slots"
        subtitle="Publish specific one-off times at their own price - a late-night special, a model rate. They show under the service with a badge, can be booked exactly once, and block that time from normal booking. Your booking rules apply to them too: clients can't book one inside your min notice or further out than you take bookings."
    >
      {editingRule && (
        <div
          ref={editBannerRef}
          className="mt-3 flex flex-wrap scroll-mt-24 items-center justify-between gap-2 rounded-xl border border-gold/40 bg-gold/10 px-4 py-2.5 text-sm text-gold"
        >
          <span>
            Editing this series — booked dates keep their time and price; every
            open date follows your changes.
          </span>
          <button onClick={cancelEdit} className="text-xs text-muted hover:text-offwhite">
            Cancel
          </button>
        </div>
      )}
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <select
          className={field}
          value={serviceId}
          onChange={(e) => setServiceId(e.target.value)}
          // What a special IS (service/barber) isn't editable - that's a new
          // special. Turn this one off and publish again to change them.
          disabled={editingRule !== null}
        >
          <option value="">Service…</option>
          {activeServices.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
        <select
          className={field}
          value={staffId}
          onChange={(e) => setStaffId(e.target.value)}
          disabled={editingRule !== null}
        >
          <option value="">{cap(vocab.providerNoun)}…</option>
          {activeStaff.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>

        {/* ALSO BOOKABLE AS. One physical slot listed under several services -
            a toggle group, not a <select multiple>, which is close to unusable
            on a phone and invisible to most people on a desktop. Each chip is
            a real button with aria-pressed, so it is reachable by keyboard and
            announced as on/off. */}
        {serviceId && (
          <div className="sm:col-span-2">
            <span className={cn(labelCls, "block")}>Also bookable as (optional)</span>
            <p className="mt-0.5 text-[11px] text-muted">
              Offer this one time under more than one service. It stays a single
              slot — whoever books it first takes the time, and it disappears
              from all of them.
            </p>
            <div
              role="group"
              aria-label="Other services this slot is bookable as"
              className="mt-1.5 flex flex-wrap gap-2"
            >
              {activeServices
                .filter((sv) => sv.id !== serviceId)
                .map((sv) => {
                  const on = alsoServiceIds.includes(sv.id);
                  return (
                    <button
                      key={sv.id}
                      type="button"
                      aria-pressed={on}
                      onClick={() =>
                        setAlsoServiceIds((cur) =>
                          cur.includes(sv.id)
                            ? cur.filter((x) => x !== sv.id)
                            : [...cur, sv.id],
                        )
                      }
                      className={cn(
                        "rounded-md border px-3 py-1 text-xs transition-colors",
                        on
                          ? "border-gold/60 bg-gold/15 text-gold"
                          : "border-subtle text-muted hover:text-offwhite",
                      )}
                    >
                      {sv.name}
                    </button>
                  );
                })}
            </div>
            {/* The set, spelled out, BEFORE publishing - so nobody has to infer
                it from which chips look lit. */}
            <p className="mt-2 text-[11px] text-muted">
              Publishing under:{" "}
              <span className="font-medium text-offwhite">
                {[serviceId, ...alsoServiceIds]
                  .map((id) => nameOf(services, id))
                  .join(", ")}
              </span>
            </p>
          </div>
        )}
        {!editingRule && (
          <div className="sm:col-span-2">
            <Segmented
              options={[
                { key: "once", label: "One time" },
                { key: "weekly", label: "Weekly schedule" },
              ]}
              value={mode}
              onChange={(m) => {
                setMode(m);
                // A weekly schedule is almost always "until I turn it off" -
                // that's the whole reason to set one up.
                if (m === "weekly" && repeatWeeks === 0) setRepeatForever(true);
              }}
              ariaLabel="Slot type"
            />
          </div>
        )}
        {mode === "once" ? (
          <input
            className={field}
            type="datetime-local"
            value={when}
            onChange={(e) => setWhen(e.target.value)}
            aria-label="Date and time"
          />
        ) : (
          <div className="flex flex-col gap-2 sm:col-span-2">
            <WeeklyTimesGrid
              times={weekTimes}
              onChange={setWeekTimes}
              defaultDurationMin={minutes}
            />
            {/* What a WINDOW means. "Fill" is Drick's expectation - hours plus
                a booking length should read as several bookable times - and
                the original one-long-slot shape stays one radio away for the
                "one 2-hour late-night retwist" case it was built for. */}
            <div
              role="radiogroup"
              aria-label="How each window publishes"
              className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted"
            >
              <span className="shrink-0">Each window offers</span>
              <label className="flex items-center gap-1.5">
                <input
                  type="radio"
                  name="window-fill"
                  checked={fillWindows}
                  onChange={() => setFillWindows(true)}
                />
                <span className={fillWindows ? "text-offwhite" : undefined}>
                  repeating {minutes}-min bookings
                </span>
              </label>
              <label className="flex items-center gap-1.5">
                <input
                  type="radio"
                  name="window-fill"
                  checked={!fillWindows}
                  onChange={() => setFillWindows(false)}
                />
                <span className={!fillWindows ? "text-offwhite" : undefined}>
                  one booking for the whole window
                </span>
              </label>
            </div>
            <p className="text-[11px] text-muted">
              Tip: set one day&apos;s times, then tick other days to copy them —
              or use “Same times every day”.
            </p>
            {!editingRule && (
              <label className="flex flex-wrap items-center gap-2 text-xs text-muted">
                Starting
                <input
                  className="rounded-lg border border-subtle bg-charcoal-700 px-2 py-1 text-xs text-offwhite"
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  aria-label="First day of the schedule"
                />
                <span>(blank = today; times already passed roll to next week)</span>
              </label>
            )}
          </div>
        )}
        <label className="block min-w-0">
          <span className={labelCls}>Label (optional)</span>
          <input
            className={cn(field, "mt-1")}
            placeholder="e.g. Late night retwist"
            maxLength={60}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
        </label>
        <MinutesNumberField
          value={minutes}
          onChange={setMinutes}
          min={MIN_SERVICE_MINUTES}
          placeholder="30"
        />
        <MoneyField value={price} onChange={setPrice} placeholder="45" />
        {!editingRule && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 sm:col-span-2">
            <label
              className={cn(
                "flex items-center gap-2 text-xs text-muted",
                repeatForever && "opacity-40",
              )}
            >
              Repeat weekly for
              <NumberField
                min={0}
                max={26}
                integer
                disabled={repeatForever}
                className="w-16 rounded-lg border border-subtle bg-charcoal-700 px-2 py-1 text-xs text-offwhite disabled:opacity-50"
                value={repeatWeeks}
                onChange={(n) => {
                  setRepeatWeeks(n);
                  if (n > 0) setRepeatForever(false);
                }}
                aria-label="Repeat weeks"
              />
              more week{repeatWeeks === 1 ? "" : "s"}
              {mode === "once" ? " (same day & time)" : ""}
            </label>
            <label className="flex items-center gap-2 text-xs text-muted">
              <input
                type="checkbox"
                checked={repeatForever}
                onChange={(e) => setRepeatForever(e.target.checked)}
              />
              <span className={cn(repeatForever && "text-gold")}>
                Repeat until I turn it off
              </span>
            </label>
          </div>
        )}
      </div>
      <div className="mt-4 flex items-center gap-3">
        <button
          onClick={add}
          disabled={pending}
          className="rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-on-primary disabled:opacity-50"
        >
          {editingRule
            ? editingRule.draft
              ? "Publish"
              : "Save changes"
            : mode === "weekly"
              ? "Publish schedule"
              : "Publish slot"}
        </button>
        {editingRule && (
          <button
            onClick={cancelEdit}
            disabled={pending}
            className="rounded-xl border border-subtle px-5 py-2.5 text-sm text-muted hover:text-offwhite disabled:opacity-50"
          >
            Cancel
          </button>
        )}
      </div>

      {/* Bulk remove bar — appears once anything is checked. */}
      {selected.size > 0 && (
        <div className="mt-5 flex items-center gap-4 rounded-xl border border-gold/40 bg-gold/5 px-4 py-2">
          <span className="text-xs text-gold">{selected.size} selected</span>
          <button
            onClick={removeSelected}
            disabled={listBusy}
            className="text-xs font-semibold text-danger-soft hover:underline disabled:opacity-50"
          >
            Remove selected
          </button>
          <button
            onClick={() => setSelected(new Set())}
            className="text-xs text-muted hover:underline"
          >
            Clear
          </button>
        </div>
      )}

      {loadFailure ? (
        <LoadFailed
          className="mt-5"
          what="your targeted slots"
          failure={loadFailure}
          onRetry={refresh}
          note="Your targeted slots are still live on your booking page."
        />
      ) : (
        slots === null && <p className="mt-5 text-sm text-muted">Loading your targeted slots…</p>
      )}

      <ul className="mt-5 flex flex-col gap-2">
        {/* One condensed card per weekly series (Drick: dozens of identical
            rows buried the list). Expand for the individual dates. */}
        {rules.map((rule) => {
          const ruleSlots = (slots ?? []).filter((t) => t.ruleId === rule.id);
          const openCount = ruleSlots.filter((t) => !t.booked).length;
          const bookedCount = ruleSlots.length - openCount;
          const next = ruleSlots[0];
          const isOpen = openRules.has(rule.id);
          return (
            <TargetedSlotCard
              key={`rule-${rule.id}`}
              // The barber's own name for it if they gave one; otherwise the
              // service, which is the next most recognisable thing. Never the
              // schedule string - "Fri 9:00 PM, 45 min" is what you expand to
              // find out, not what you scan the list by.
              title={rule.label?.trim() || nameOf(services, rule.serviceId)}
              subtitle={
                rule.specialDay && next
                  ? `Special day · ${whenFmt.format(new Date(next.startsAt))}`
                  : next
                  ? `Next ${whenFmt.format(new Date(next.startsAt))}`
                  : rule.indefinite
                    ? "Repeats weekly"
                    : "No upcoming dates"
              }
              status={
                rule.draft
                  ? // A duplicate nobody has published yet: no slots, no public
                    // availability. Says so, rather than reading as a live
                    // series that has mysteriously produced nothing.
                    { label: "Draft", tone: "muted" as const }
                  : {
                      label: rule.indefinite ? "On" : `${openCount} open`,
                      tone: openCount > 0 || rule.indefinite ? "open" : "muted",
                    }
              }
              open={isOpen}
              onToggle={() =>
                setOpenRules((cur) => {
                  const nextSet = new Set(cur);
                  if (nextSet.has(rule.id)) nextSet.delete(rule.id);
                  else nextSet.add(rule.id);
                  return nextSet;
                })
              }
              actions={
                <>
                  {/* A special day is changed on its own card (Special day,
                      beside Holiday pricing): its openings were spaced around
                      bookings and its blocks close the rest of the day, which
                      the weekly-series editor knows nothing about. */}
                  {!rule.specialDay && (
                    <>
                      <button
                        onClick={() => beginEditRule(rule)}
                        disabled={listBusy}
                        className="text-xs text-gold hover:underline disabled:opacity-50"
                      >
                        Edit
                      </button>
                      <button
                        onClick={() => duplicateRule(rule)}
                        disabled={listBusy}
                        aria-label={`Duplicate ${rule.label?.trim() || "series"}`}
                        className="text-xs text-muted hover:text-gold hover:underline disabled:opacity-50"
                      >
                        Duplicate
                      </button>
                    </>
                  )}
                  <button
                    onClick={() => removeRule(rule)}
                    disabled={listBusy}
                    className="text-xs text-danger-soft hover:underline disabled:opacity-50"
                  >
                    {rule.indefinite ? "Turn off" : "Remove series"}
                  </button>
                </>
              }
            >
              {/* Everything that used to be printed on the collapsed line. */}
              <p className="text-xs text-muted">
                {scheduleSummary(rule.schedule, rule.durationMin)} ·{" "}
                {nameOf(services, rule.serviceId)} · {nameOf(staff, rule.staffId)}
                {/* The base length is only worth stating when some time still
                    USES it. Once every window carries its own, the summary
                    already spells each one out and this would contradict it
                    ("45 min" beside a 9-10 PM slot). */}
                {everyTimeHasOwnDuration(rule.schedule)
                  ? ""
                  : ` · ${rule.durationMin} min`}{" "}
                · {formatPrice(rule.price)}
              </p>
              <p className="mt-1 text-[11px] text-muted">
                {rule.indefinite
                  ? "Repeats weekly until turned off"
                  : `${ruleSlots.length} upcoming date${ruleSlots.length === 1 ? "" : "s"}`}
                {" · "}
                {openCount} open
                {bookedCount > 0 ? ` · ${bookedCount} booked` : ""}
              </p>
              <ul className="mt-2 flex flex-col gap-1">
                {ruleSlots.map((t) => slotRow(t))}
                {ruleSlots.length === 0 && (
                  <li className="text-xs text-muted">No upcoming dates.</li>
                )}
              </ul>
            </TargetedSlotCard>
          );
        })}
        {/* One-off slots (and booked leftovers of turned-off series). */}
        {(slots ?? [])
          .filter((t) => !t.ruleId || !rules.some((r) => r.id === t.ruleId))
          .map((t) => slotRow(t))}
        {slots !== null && slots.length === 0 && rules.length === 0 && (
          <li className="text-sm text-muted">No targeted slots yet.</li>
        )}
      </ul>
    </ToolShell>
  );

  /** One slot row: checkbox (unbooked) + when + meta + badge + Edit/Remove.
   *  Unbooked rows expand to an inline editor (move / re-length / reprice). */
  function slotRow(t: TargetedSlotRow) {
    const isEditing = editingSlotId === t.id;
    // Editing forces the card open: the editor lives in the panel, so an Edit
    // that left the card collapsed would put the fields somewhere nobody can
    // see them.
    const isOpen = openSlotIds.has(t.id) || isEditing;
    const when = whenFmt.format(new Date(t.startsAt));
    return (
      <TargetedSlotCard
        key={t.id}
        id={`tslot-${t.id}`}
        // Same rule as the series card: the barber's own name for it, falling
        // back to the service. "AFTER HOUR HAIRCUT" is what they scan for.
        title={t.label?.trim() || nameOf(services, t.serviceId)}
        subtitle={when}
        status={{
          label: t.booked ? "Booked" : "Open",
          tone: t.booked ? "booked" : "open",
        }}
        open={isOpen}
        onToggle={() => {
          setOpenSlotIds((cur) => {
            const next = new Set(cur);
            if (next.has(t.id)) next.delete(t.id);
            else next.add(t.id);
            return next;
          });
          // Collapsing while the editor is open closes the editor too, rather
          // than leaving an invisible half-finished edit armed.
          if (isEditing) setEditingSlotId(null);
        }}
        leading={
          !t.booked ? (
            // OUTSIDE the disclosure button: a checkbox inside a button is
            // invalid, and ticking it would toggle the card.
            <input
              type="checkbox"
              className="mt-1"
              checked={selected.has(t.id)}
              onChange={() => toggleSelected(t.id)}
              aria-label={`Select ${when}`}
            />
          ) : undefined
        }
        actions={
          !t.booked ? (
            <>
              <button
                onClick={() => {
                  if (isEditing) {
                    setEditingSlotId(null);
                  } else {
                    beginEditSlot(t);
                    setOpenSlotIds((cur) => new Set(cur).add(t.id));
                  }
                }}
                className="text-xs text-gold hover:underline"
              >
                {isEditing ? "Close" : "Edit"}
              </button>
              <button
                onClick={() => duplicateSlot(t)}
                disabled={listBusy}
                aria-label={`Duplicate ${t.label?.trim() || "slot"}`}
                className="text-xs text-muted hover:text-gold hover:underline disabled:opacity-50"
              >
                Duplicate
              </button>
              <button
                onClick={() => remove(t.id)}
                disabled={listBusy}
                className="text-xs text-danger-soft hover:underline disabled:opacity-50"
              >
                Remove
              </button>
            </>
          ) : undefined
        }
      >
        <p className="text-xs text-muted">
          {nameOf(services, t.serviceId)} · {nameOf(staff, t.staffId)} ·{" "}
          {t.durationMin} min · {formatPrice(t.price)}
        </p>
        {isEditing && (
          <div className="mt-2 flex flex-wrap items-end gap-2">
            {/* This row had NO labels at all - three bare boxes holding a
                date, a number and a number. The units now sit in the boxes and
                the labels sit above them, at the row's smaller type scale. */}
            <label className="block">
              <span className="text-[11px] text-muted">When</span>
              <input
                className="mt-0.5 block rounded-lg border border-subtle bg-charcoal-700 px-2 py-1 text-xs text-offwhite"
                type="datetime-local"
                value={editWhen}
                onChange={(e) => setEditWhen(e.target.value)}
                aria-label="New date and time"
              />
            </label>
            <MinutesNumberField
              value={editMinutes}
              onChange={setEditMinutes}
              min={MIN_SERVICE_MINUTES}
              max={600}
              className="w-24"
              inputClassName="py-1 text-xs"
            />
            <MoneyField
              value={editPrice}
              onChange={setEditPrice}
              className="w-24"
              inputClassName="py-1 text-xs"
            />
            <button
              onClick={() => saveSlotEdit(t.id)}
              disabled={listBusy}
              className="rounded-lg bg-primary px-3 py-1 text-xs font-semibold text-on-primary disabled:opacity-50"
            >
              Save
            </button>
          </div>
        )}
      </TargetedSlotCard>
    );
  }
}

/** Shop-local wall minutes → "3:00 PM". */
function fmtWallTime(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, "0")} ${h >= 12 ? "PM" : "AM"}`;
}

// Mon-first display order for weekly grids (keys stay 0=Sun like the API).
const MON_FIRST_WEEKDAYS = [1, 2, 3, 4, 5, 6, 0];

// Specials one weekday may carry. Mirrors the schedule API's per-day cap
// (targetedScheduleSchema: .max(8)) - publishing more would 400.
const MAX_SCHEDULE_TIMES = 8;

/**
 * A rule's weekly schedule in plain words, grouping days that share the same
 * times: "Every day · 9:00 PM – 10:00 PM", "Mons · 7:30 AM – 8:00 AM & 6:30 PM
 * – 7:15 PM".
 *
 * Each time reads as the WINDOW it occupies, matching the start–end grid that
 * publishes it. A time with no length of its own runs for the rule's base
 * duration, so the card can't disagree with the calendar.
 */
/**
 * True when every scheduled time carries its own length, so the rule's base
 * duration is never actually used and printing it would only mislead.
 */
function everyTimeHasOwnDuration(
  schedule: Record<string, RuleScheduleTime[]>,
): boolean {
  const times = Object.values(schedule).flat();
  return times.length > 0 && times.every((t) => typeof t.durationMin === "number");
}

function scheduleSummary(
  schedule: Record<string, RuleScheduleTime[]>,
  baseDurationMin: number,
): string {
  const span = (t: RuleScheduleTime) =>
    `${fmtWallTime(t.startMin)} – ${fmtWallTime(
      t.startMin + (t.durationMin ?? baseDurationMin),
      // A filled window is a RANGE of bookings, and the card must say so - a
      // barber reading "9:00 PM – 11:00 PM" needs to know whether that is one
      // two-hour special or four half-hour ones.
    )}${typeof t.slotMin === "number" ? ` (${t.slotMin}-min slots)` : ""}`;
  const byTimes = new Map<string, number[]>();
  for (const wd of MON_FIRST_WEEKDAYS) {
    const times = schedule[String(wd)];
    if (!times || times.length === 0) continue;
    // Group on the rendered windows, so two days merge only when they run the
    // same times AND the same lengths.
    const key = times.map(span).join(" & ");
    byTimes.set(key, [...(byTimes.get(key) ?? []), wd]);
  }
  const groups = [...byTimes.entries()].map(([times, days]) => {
    const dayLabel =
      days.length === 7
        ? "Every day"
        : days.map((wd) => WEEKDAYS[wd]).join(", ") + (days.length === 1 ? "s" : "");
    return `${dayLabel} · ${times}`;
  });
  return groups.join("; ") || "No days set";
}

/**
 * One scheduled special: the wall-clock window it occupies. `end` is not a
 * separate concept on the server — it's how the barber says how long THIS
 * occurrence runs, and publishes as the per-time `durationMin` override.
 */
export type WeekRange = { start: string; end: string };

/** Minutes since midnight for an "HH:MM" wall-clock string. */
function hhmmToMinutes(v: string): number {
  return Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5));
}
/** "HH:MM" for a minute-of-day, clamped inside the day. */
function minutesToHhmm(min: number): string {
  const m = Math.max(0, Math.min(23 * 60 + 45, min));
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}
/** A day's default first window, using the rule's base length. */
function defaultRange(durationMin: number): WeekRange {
  return { start: "09:00", end: minutesToHhmm(9 * 60 + durationMin) };
}

/**
 * The weekly times grid: one row per weekday (Mon-first), toggle the day on,
 * then give each special a start and end time. Deliberately the same control
 * as the service/group hours editor (AvailableHoursRows) — same TimeSelect
 * pair, same en-dash, same "+ hours" for a second window on one day — because
 * "when does this run" is the same question in both places and was being asked
 * with two different widgets.
 *
 * The end time is not a new server concept: it publishes as that occurrence's
 * `durationMin` override, which the schedule API already accepts per time.
 */
function WeeklyTimesGrid({
  times,
  onChange,
  defaultDurationMin,
}: {
  times: Record<string, WeekRange[]>;
  onChange: (next: Record<string, WeekRange[]>) => void;
  /** The rule's base length — seeds each new window's end time. */
  defaultDurationMin: number;
}) {
  const setDay = (wd: number, ranges: WeekRange[] | null) => {
    const next = { ...times };
    if (ranges === null) delete next[String(wd)];
    else next[String(wd)] = ranges;
    onChange(next);
  };
  const patchRange = (wd: number, i: number, patch: Partial<WeekRange>) => {
    const day = times[String(wd)] ?? [];
    setDay(
      wd,
      day.map((r, j) => (j === i ? { ...r, ...patch } : r)),
    );
  };
  // The first day that already has windows — what a newly-ticked day copies,
  // and what "Same times every day" fans out.
  const firstConfigured = MON_FIRST_WEEKDAYS.map((wd) => times[String(wd)]).find(
    (r) => r && r.length > 0,
  );
  return (
    <div className="rounded-xl border border-subtle p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-xs text-muted">
          Days &amp; times (shop time) — e.g. every night 9:00 PM – 10:00 PM
        </span>
        {firstConfigured && (
          <button
            type="button"
            onClick={() =>
              onChange(
                Object.fromEntries(
                  MON_FIRST_WEEKDAYS.map((wd) => [
                    String(wd),
                    firstConfigured.map((r) => ({ ...r })),
                  ]),
                ),
              )
            }
            className="shrink-0 rounded-md border border-subtle px-2.5 py-0.5 text-[11px] text-muted transition-colors hover:border-gold/50 hover:text-gold"
          >
            Same times every day
          </button>
        )}
      </div>
      {/* Same bordered, rule-separated list as the hours editor: seven bare
          rows read as one dense block and you lose track of which day you're
          editing. */}
      <div className="divide-y divide-subtle overflow-hidden rounded-xl border border-subtle">
        {MON_FIRST_WEEKDAYS.map((wd) => {
          const day = times[String(wd)] ?? null;
          const on = day !== null;
          return (
            <div
              key={wd}
              className={cn(
                "flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5",
                !on && "opacity-60",
              )}
            >
              <label className="flex w-16 shrink-0 items-center gap-1.5 text-sm font-medium">
                <input
                  type="checkbox"
                  checked={on}
                  onChange={(e) =>
                    setDay(
                      wd,
                      e.target.checked
                        ? // Copying an already-configured day is almost always
                          // what's meant (the same special on another night)
                          // and saves re-picking both times.
                          (firstConfigured?.map((r) => ({ ...r })) ?? [
                            defaultRange(defaultDurationMin),
                          ])
                        : null,
                    )
                  }
                  aria-label={`${WEEKDAYS[wd]} on`}
                />
                <span className={on ? "text-offwhite" : "text-muted"}>
                  {WEEKDAYS[wd]}
                </span>
              </label>
              {on && (
                <div className="flex flex-col gap-2 border-l border-subtle pl-3">
                  {day.map((r, i) => (
                    <div key={i} className="flex items-center gap-2.5">
                      <TimeSelect
                        value={r.start}
                        onChange={(v) => patchRange(wd, i, { start: v })}
                        className={timeSelectCls}
                        aria-label={`${WEEKDAYS[wd]} special ${i + 1} from`}
                      />
                      <span className="px-0.5 text-muted">–</span>
                      <TimeSelect
                        value={r.end}
                        onChange={(v) => patchRange(wd, i, { end: v })}
                        className={timeSelectCls}
                        aria-label={`${WEEKDAYS[wd]} special ${i + 1} until`}
                      />
                      {day.length > 1 && (
                        <button
                          type="button"
                          onClick={() => setDay(wd, day.filter((_, j) => j !== i))}
                          className="ml-1 rounded px-1.5 py-1 text-xs text-muted transition-colors hover:text-danger-soft"
                          aria-label={`Remove ${WEEKDAYS[wd]} special ${i + 1}`}
                        >
                          ✕
                        </button>
                      )}
                      {i === day.length - 1 && day.length < MAX_SCHEDULE_TIMES && (
                        <button
                          type="button"
                          onClick={() =>
                            setDay(wd, [
                              ...day,
                              {
                                start: r.end,
                                end: minutesToHhmm(
                                  hhmmToMinutes(r.end) + defaultDurationMin,
                                ),
                              },
                            ])
                          }
                          className="ml-1 whitespace-nowrap rounded px-1.5 py-1 text-xs text-muted transition-colors hover:text-gold"
                          aria-label={`Add another ${WEEKDAYS[wd]} special`}
                        >
                          + hours
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

//  Add-ons (optional extras that add time + price to a service)

function AddOnsManager({
  initial,
  services,
  toast,
}: {
  initial: AddOnRow[];
  services: ServiceRow[];
  toast: Toast;
}) {
  const [name, setName] = useState("");
  const [duration, setDuration] = useState(15);
  const [price, setPrice] = useState("");
  // [] = offered on every service; ids scope it to just those (Drick: an add-on
  // often applies to several services, not all-or-one).
  const [serviceIds, setServiceIds] = useState<string[]>([]);
  const [pending, start] = useTransition();
  const activeServices = services.filter((s) => s.active);
  const scopeLabel = (ids: string[]) => {
    if (ids.length === 0) return "All services";
    const names = ids.map((id) => services.find((s) => s.id === id)?.name ?? "a service");
    return names.length <= 2
      ? names.join(", ")
      : `${names.slice(0, 2).join(", ")} + ${names.length - 2} more`;
  };

  function toggleService(id: string) {
    setServiceIds((cur) =>
      cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id],
    );
  }

  function add() {
    if (!name.trim()) return;
    // saveEdit() has always checked these; add() never did, so a pasted "abc"
    // here serialized to null and created a FREE add-on without a word.
    const parsedPrice = parsePrice(price);
    if (!parsedPrice.ok) {
      toast(parsedPrice.error, "error");
      return;
    }
    const parsedDuration = parseDuration(String(duration), { max: MAX_ADD_ON_MINUTES });
    if (!parsedDuration.ok) {
      toast(parsedDuration.error, "error");
      return;
    }
    start(async () => {
      const r = await createAddOnAction({
        name: name.trim(),
        durationMin: parsedDuration.value ?? 0,
        price: parsedPrice.value,
        serviceIds,
      });
      if (r.ok) {
        toast("Add-on added", "success");
        setName("");
        setPrice("");
        setServiceIds([]);
      } else toast("Couldn't add", "error");
    });
  }
  function remove(id: string) {
    start(async () => {
      const r = await deleteAddOnAction(id);
      toast(r.ok ? "Add-on removed" : "Couldn't remove", r.ok ? "success" : "error");
    });
  }

  // Inline edit (Drick: "edits for add ons" - Remove-and-retype loses the
  // scope selection and feels destructive). One row edits at a time; the draft
  // mirrors the add form's fields and saves via the (previously unused) PATCH.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [draftDuration, setDraftDuration] = useState(15);
  const [draftPrice, setDraftPrice] = useState("");
  const [draftServiceIds, setDraftServiceIds] = useState<string[]>([]);

  function beginEdit(a: AddOnRow) {
    setEditingId(a.id);
    setDraftName(a.name);
    setDraftDuration(a.durationMin);
    setDraftPrice(a.price !== null ? String(a.price) : "");
    setDraftServiceIds(a.serviceIds);
  }
  function saveEdit() {
    if (!editingId || !draftName.trim()) return;
    // A non-numeric price must not silently save the add-on as free.
    const parsedPrice = parsePrice(draftPrice);
    if (!parsedPrice.ok) {
      toast(parsedPrice.error, "error");
      return;
    }
    const priceNum = parsedPrice.value;
    const parsedDuration = parseDuration(String(draftDuration), { max: MAX_ADD_ON_MINUTES });
    if (!parsedDuration.ok) {
      toast(parsedDuration.error, "error");
      return;
    }
    const id = editingId;
    start(async () => {
      const r = await updateAddOnAction(id, {
        name: draftName.trim(),
        durationMin: parsedDuration.value ?? 0,
        price: priceNum,
        serviceIds: draftServiceIds,
      });
      if (r.ok) {
        toast("Add-on updated", "success");
        setEditingId(null);
      } else toast("Couldn't save", "error");
    });
  }

  return (
    <Card className="p-5">
      <CardHeader
        title="Add-ons"
        subtitle="Optional extras a customer can add to a service (e.g. beard trim). Adds time and price."
      />
      {/* Labeled columns (Drick: two bare spinners read as mystery numbers —
          say which is minutes and which is dollars). */}
      <div className="mt-3 grid gap-2 sm:grid-cols-[1fr_110px_110px]">
        <label className="block">
          <span className={labelCls}>Add-on name</span>
          <input
            className={cn(field, "mt-1")}
            placeholder="e.g. Beard trim"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        {/* "Extra price ($)" beside a "$" in the box would read "$" - the
            label names the FIELD, the box shows the unit, never both. */}
        <MinutesNumberField
          label="Extra time"
          value={duration}
          onChange={setDuration}
          min={0}
          placeholder="0"
        />
        <MoneyField
          label="Extra price"
          value={price}
          onChange={setPrice}
          placeholder="0"
        />
      </div>
      <div className="mt-3">
        <span className={labelCls}>Offer on</span>
        {/* Multi-select chips; each shows the service's own minutes + price so
            it's clear what the add-on extends. Nothing selected = every service. */}
        <div className="mt-1.5 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setServiceIds([])}
            aria-pressed={serviceIds.length === 0}
            className={cn(
              "rounded-md border px-3 py-1 text-xs transition-colors",
              serviceIds.length === 0
                ? "border-gold/60 bg-gold/10 text-gold"
                : "border-subtle text-muted hover:text-offwhite",
            )}
          >
            All services
          </button>
          {activeServices.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => toggleService(s.id)}
              aria-pressed={serviceIds.includes(s.id)}
              className={cn(
                "rounded-md border px-3 py-1 text-xs transition-colors",
                serviceIds.includes(s.id)
                  ? "border-gold/60 bg-gold/10 text-gold"
                  : "border-subtle text-muted hover:text-offwhite",
              )}
            >
              {s.name}
              <span className="opacity-70">
                {" "}
                · {s.durationMin} min{s.price !== null ? ` · $${s.price}` : ""}
              </span>
            </button>
          ))}
        </div>
      </div>
      <button
        onClick={add}
        disabled={pending}
        className="mt-4 rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-on-primary disabled:opacity-50"
      >
        Add add-on
      </button>

      <ul className="mt-5 flex flex-col gap-2">
        {initial.filter((a) => a.active).map((a) =>
          editingId === a.id ? (
            // Inline editor: the same labeled fields as the add form, prefilled.
            <li
              key={a.id}
              className="rounded-xl border border-gold/40 bg-charcoal-700/40 px-4 py-3"
            >
              <div className="grid gap-2 sm:grid-cols-[1fr_110px_110px]">
                <label className="block">
                  <span className={labelCls}>Add-on name</span>
                  <input
                    className={cn(field, "mt-1")}
                    value={draftName}
                    onChange={(e) => setDraftName(e.target.value)}
                    aria-label="Add-on name"
                  />
                </label>
                <MinutesNumberField
                  label="Extra time"
                  value={draftDuration}
                  onChange={setDraftDuration}
                  min={0}
                />
                <MoneyField
                  label="Extra price"
                  value={draftPrice}
                  onChange={setDraftPrice}
                />
              </div>
              <div className="mt-2">
                <span className={labelCls}>Offer on</span>
                <div className="mt-1.5 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setDraftServiceIds([])}
                    aria-pressed={draftServiceIds.length === 0}
                    className={cn(
                      "rounded-md border px-3 py-1 text-xs transition-colors",
                      draftServiceIds.length === 0
                        ? "border-gold/60 bg-gold/10 text-gold"
                        : "border-subtle text-muted hover:text-offwhite",
                    )}
                  >
                    All services
                  </button>
                  {activeServices.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() =>
                        setDraftServiceIds((cur) =>
                          cur.includes(s.id)
                            ? cur.filter((x) => x !== s.id)
                            : [...cur, s.id],
                        )
                      }
                      aria-pressed={draftServiceIds.includes(s.id)}
                      className={cn(
                        "rounded-md border px-3 py-1 text-xs transition-colors",
                        draftServiceIds.includes(s.id)
                          ? "border-gold/60 bg-gold/10 text-gold"
                          : "border-subtle text-muted hover:text-offwhite",
                      )}
                    >
                      {s.name}
                    </button>
                  ))}
                </div>
              </div>
              <div className="mt-3 flex items-center gap-3">
                <button
                  onClick={saveEdit}
                  disabled={pending}
                  className="rounded-xl bg-primary px-4 py-2 text-xs font-semibold text-on-primary disabled:opacity-50"
                >
                  {pending ? "Saving…" : "Save changes"}
                </button>
                <button
                  onClick={() => setEditingId(null)}
                  className="text-xs text-muted hover:underline"
                >
                  Cancel
                </button>
              </div>
            </li>
          ) : (
            <li
              key={a.id}
              className="flex items-center justify-between rounded-xl border border-subtle px-4 py-2.5"
            >
              <span className="text-sm">
                {a.name}{" "}
                <span className="text-xs text-muted">
                  · +{a.durationMin} min{a.price !== null ? ` · +$${a.price}` : ""} ·{" "}
                  {scopeLabel(a.serviceIds)}
                </span>
              </span>
              <div className="flex items-center gap-3">
                <button
                  onClick={() => beginEdit(a)}
                  className="text-xs text-gold hover:underline"
                  aria-label={`Edit ${a.name}`}
                >
                  Edit
                </button>
                <button
                  onClick={() => remove(a.id)}
                  className="text-xs text-danger-soft hover:underline"
                >
                  Remove
                </button>
              </div>
            </li>
          ),
        )}
        {initial.filter((a) => a.active).length === 0 && (
          <li className="text-sm text-muted">No add-ons yet.</li>
        )}
      </ul>
    </Card>
  );
}

//  Service groups (Acuity-style) - bundle services under ONE shared config:
//  shared available-hours that OVERRIDE each member's own windows, plus booking
//  limits (maxPerDay = total bookings/shop-local-day across all members;
//  maxConcurrent = overlapping bookings at once across the group). Each group
//  renders COMPACT (collapsed header) by default and EXPANDED on toggle. The list
//  refreshes via revalidatePath on every action, so there's no local list sync.

function ServiceGroupsManager({
  initial,
  services,
  toast,
  unsavedRef,
  onEditService,
}: {
  initial: ServiceGroupRow[];
  services: ServiceRow[];
  toast: Toast;
  /** Open a member service's edit sheet - hours are edited there now. */
  onEditService: (s: ServiceRow) => void;
  // Dirty/saving check registered by the open editor (see ServiceGroupEditor).
  unsavedRef: MutableRefObject<(() => EditorGuardState) | null>;
}) {
  const [name, setName] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const activeGroups = initial.filter((g) => g.active);

  // Collapsing this group — or expanding another — unmounts the open editor
  // and its draft. Confirm first when it holds unsaved edits, so a stray tap
  // can't silently discard a half-configured hours grid. Mid-save the tap is
  // ignored outright (see switchTab for why).
  function toggle(id: string) {
    const st = unsavedRef.current?.();
    if (st?.saving) return;
    if (
      st?.dirty &&
      !window.confirm("You have unsaved group edits. Leave and lose them?")
    ) {
      return;
    }
    setExpandedId((cur) => (cur === id ? null : id));
  }

  function add() {
    if (!name.trim()) return;
    start(async () => {
      const r = await createServiceGroupAction({ name: name.trim() });
      if (r.ok) {
        toast("Group added", "success");
        setName("");
      } else toast("Couldn't add", "error");
    });
  }

  return (
    <Card className="p-5">
      <CardHeader
        title="Service groups"
        subtitle="Bundle related services so they share one 'at once' limit and sit together in your list. Hours and daily limits are still set on each service."
      />
      <div className="mt-3 flex gap-2">
        <input
          className={field}
          placeholder="Group name (e.g. Color services)"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && add()}
        />
        <button
          onClick={add}
          disabled={pending}
          className="shrink-0 rounded-xl bg-primary px-4 text-sm font-semibold text-on-primary disabled:opacity-50"
        >
          Add group
        </button>
      </div>

      <ul className="mt-5 flex flex-col gap-2">
        {activeGroups.map((g) => (
          <ServiceGroupItem
            key={g.id}
            group={g}
            services={services}
            onEditService={onEditService}
            expanded={expandedId === g.id}
            onToggle={() => toggle(g.id)}
            toast={toast}
            unsavedRef={unsavedRef}
          />
        ))}
        {activeGroups.length === 0 && (
          <li className="text-sm text-muted">No service groups yet.</li>
        )}
      </ul>
    </Card>
  );
}

/** A limits summary for the collapsed header ("Using global limits" / "5/day ·
 *  2 at once" / "5/day" / "2 at once"). Both null = no caps set on the group. */
/**
 * The group's remaining limit, for the collapsed row.
 *
 * maxPerDay is gone from here - a daily cap now belongs to a SERVICE and can
 * differ by weekday (see DailyLimitsEditor). Only the overlap cap is still a
 * group-level idea: it is about how many chairs the bundle may occupy at once,
 * which is genuinely shared.
 */
function limitsSummary(maxConcurrent: number | null): string {
  return maxConcurrent != null ? `${maxConcurrent} at once` : "No group limit";
}

// One group row: COMPACT header (name · N services · limits · chevron). The
// editor mounts ONLY while expanded (ServiceGroupEditor below), so its draft
// always seeds from the CURRENT server row at open — the same open-time-seed
// idiom as the add-on inline edit and the staff hours Sheet.
function ServiceGroupItem({
  group,
  services,
  expanded,
  onToggle,
  toast,
  unsavedRef,
  onEditService,
}: {
  group: ServiceGroupRow;
  services: ServiceRow[];
  onEditService: (s: ServiceRow) => void;
  expanded: boolean;
  onToggle: () => void;
  toast: Toast;
  unsavedRef: MutableRefObject<(() => EditorGuardState) | null>;
}) {
  // The row a save JUST persisted, until the server props catch up. After Save,
  // revalidatePath refetches this page's eight API calls — seconds on prod —
  // and a collapse + re-expand inside that window used to re-seed the editor
  // from PRE-save props: the barber watched his just-saved hours "revert" and
  // typed them all in again ("it still isn't saving"). Seeding from the
  // last-saved row instead makes a reopened editor always show what was
  // actually written. Cleared once props deep-equal it (the refresh landed),
  // so later genuine server changes are never masked.
  const [lastSaved, setLastSaved] = useState<ServiceGroupRow | null>(null);
  useEffect(() => {
    if (!lastSaved) return;
    if (
      group.name === lastSaved.name &&
      group.maxConcurrent === lastSaved.maxConcurrent &&
      JSON.stringify(group.serviceIds) === JSON.stringify(lastSaved.serviceIds)
    ) {
      setLastSaved(null);
    }
  }, [group, lastSaved]);
  const current = lastSaved ?? group;
  // Members the barber has hidden (the eye icon). The booking page never lists
  // them, so a group of 6 with one hidden reads "5 services" to a client - and
  // a barber comparing the two saw a count that didn't add up. Say why here.
  const hiddenCount = current.serviceIds.filter((id) => {
    const s = services.find((x) => x.id === id);
    return s !== undefined && isHiddenService(s);
  }).length;
  // No ★ here any more: a group no longer carries hours, so there is nothing
  // about a group that can be "off regular hours". The star lives on the
  // SERVICE rows, which is where the windows are now set.
  return (
    <li className="rounded-xl border border-subtle">
      {/* COMPACT header - always visible; the chevron toggles the editor. */}
      <button
        onClick={onToggle}
        aria-expanded={expanded}
        className="flex w-full items-start justify-between gap-3 px-4 py-2.5 text-left"
      >
        <span className="min-w-0 text-sm">
          {current.name}{" "}
          <span className="text-xs text-muted">
            · {current.serviceIds.length} service
            {current.serviceIds.length === 1 ? "" : "s"}
            {hiddenCount > 0 ? ` (${hiddenCount} hidden)` : ""} ·{" "}
            {limitsSummary(current.maxConcurrent)}
          </span>
        </span>
        <span
          className={cn(
            "shrink-0 text-muted transition-transform duration-150 ease-out",
            expanded && "rotate-180",
          )}
          aria-hidden
        >
          ▾
        </span>
      </button>

      {/* EXPANDED - the editor. Mounted per open so drafts can't go stale:
          it seeds from the freshest row we know — the just-saved values while
          the post-save refetch is still in flight, server props otherwise. */}
      {expanded && (
        <ServiceGroupEditor
          group={current}
          services={services}
          onEditService={onEditService}
          toast={toast}
          unsavedRef={unsavedRef}
          onSaved={setLastSaved}
        />
      )}
    </li>
  );
}

// The expanded editor for ONE group. Three deliberate behaviors, all fixes for
// real data loss ("every time you save or modify, hours reset" — Drick):
//  1. Drafts seed when the barber OPENS the group, never at tab render. The old
//     form mounted (collapsed) with the tab and never resynced with refreshed
//     props, so a Save from a stale row wrote its mount-time snapshot back.
//  2. Save PATCHes ONLY the fields changed in THIS editor. The old full-form
//     payload turned any staleness into silent overwrites — an untouched
//     all-Open hours grid re-serialized to {} and CLEARED the saved windows on
//     every unrelated save (rename, reorder, membership, caps).
//  3. Unsaved edits are guarded: collapse / switch-group / tab-switch confirm
//     first, and a hard unload gets the browser prompt (StaffHoursSheet idiom).
function ServiceGroupEditor({
  group,
  services,
  toast,
  unsavedRef,
  onSaved,
  onEditService,
}: {
  group: ServiceGroupRow;
  services: ServiceRow[];
  onEditService: (s: ServiceRow) => void;
  toast: Toast;
  unsavedRef: MutableRefObject<(() => EditorGuardState) | null>;
  // Reports the row a successful save persisted, so the parent item can seed
  // a re-opened editor from it while the post-save refetch is in flight.
  onSaved: (row: ServiceGroupRow) => void;
}) {
  const vocab = useVocab();
  const activeServices = services.filter((s) => s.active);
  const [name, setName] = useState(group.name);
  const [serviceIds, setServiceIds] = useState<string[]>(group.serviceIds);
  // This group's members with the hours they ACTUALLY run on, for the read-only
  // panel below. In the draft's own order so it matches the membership list the
  // barber is looking at, and derived from each service's own windows because
  // that is now the only thing the engine reads.
  const memberHours: { svc: ServiceRow; offHours: boolean; summary: string }[] =
    serviceIds
      .map((id) => activeServices.find((s) => s.id === id))
      .filter((s): s is ServiceRow => Boolean(s))
      .map((svc) => {
        const offHours = hasCustomHours(svc.hoursWindows);
        return {
          svc,
          offHours,
          summary: offHours
            ? hoursWindowsSummary(svc.hoursWindows)
            : `Open whenever the ${vocab.providerNoun} works`,
        };
      });
  // 0 = no cap (sent to the API as null). NumberField holds a number and settles
  // an emptied field back to 0, so 0 is the natural "no cap" sentinel here.
  const [maxConcurrent, setMaxConcurrent] = useState<number>(
    group.maxConcurrent ?? 0,
  );
  // Same 0 = "unset" sentinel as the caps, but this one is DISPLAY ONLY: it's
  // the denominator of the calendar day gauge and never blocks a booking.
  const [pending, start] = useTransition();
  // The last-persisted values in PAYLOAD form — the baseline the Save diff and
  // the dirty flag compare against.
  const [saved, setSaved] = useState(() => ({
    name: group.name,
    maxConcurrent: group.maxConcurrent ?? null,
    serviceIds: JSON.stringify(group.serviceIds),
  }));

  function toggleService(id: string) {
    setServiceIds((cur) =>
      cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id],
    );
  }
  // 0 (or blank, which NumberField settles to 0) = no cap → null. Otherwise the
  // cap must be a positive integer.
  function parseCap(n: number): { ok: boolean; value: number | null } {
    if (n <= 0) return { ok: true, value: null };
    if (!Number.isInteger(n)) return { ok: false, value: null };
    return { ok: true, value: n };
  }

  // Unsaved edits? Caps compare through the same 0/blank -> null they save as.
  const dirty =
    name.trim() !== saved.name ||
    (maxConcurrent <= 0 ? null : maxConcurrent) !== saved.maxConcurrent ||
    JSON.stringify(serviceIds) !== saved.serviceIds;

  // While this editor is the open one, its dirty/saving state is what the
  // collapse / switch-group / tab-switch guards consult. Cleared on unmount.
  // The refs are written from effects, not during render — save() runs inside
  // useTransition, whose interruptible renders can be discarded before commit,
  // and a render-time write from a discarded render would leave the guards
  // reading state the UI never showed.
  const dirtyLive = useRef(dirty);
  const savingLive = useRef(pending);
  useEffect(() => {
    dirtyLive.current = dirty;
  }, [dirty]);
  useEffect(() => {
    savingLive.current = pending;
  }, [pending]);
  useEffect(() => {
    unsavedRef.current = () => ({
      dirty: dirtyLive.current,
      saving: savingLive.current,
    });
    return () => {
      unsavedRef.current = null;
    };
  }, [unsavedRef]);

  // Guard every exit while dirty: hard unloads via beforeunload, and the
  // dashboard's sticky-nav <Link>s / Sign-out form via the capture-phase
  // interceptors (soft navigation never fires beforeunload — one tap on
  // "Clients" used to silently discard the whole draft).
  useLeaveGuard(dirty, "You have unsaved group edits. Leave and lose them?");

  function save() {
    if (!name.trim()) {
      toast("Group name is required", "error");
      return;
    }
    const concurrent = parseCap(maxConcurrent);
    if (!concurrent.ok) {
      toast("Limits must be a whole number (or blank for no cap)", "error");
      return;
    }
    const trimmed = name.trim();
    const idsJson = JSON.stringify(serviceIds);
    // Only what changed in THIS editor goes in the PATCH (the API keeps absent
    // fields as-is) — an untouched field can never overwrite anything.
    const payload: Partial<ServiceGroupInput> = {
      ...(trimmed !== saved.name ? { name: trimmed } : {}),
      ...(concurrent.value !== saved.maxConcurrent
        ? { maxConcurrent: concurrent.value }
        : {}),
      ...(idsJson !== saved.serviceIds ? { serviceIds } : {}),
    };
    if (Object.keys(payload).length === 0) {
      toast("Group saved", "success"); // nothing changed - already saved
      return;
    }
    // Snapshot exactly what's being persisted so a successful save clears
    // dirty; a failure keeps the draft AND the flag (nothing silently lost).
    const next = {
      name: trimmed,
      maxConcurrent: concurrent.value,
      serviceIds: idsJson,
    };
    start(async () => {
      const r = await updateServiceGroupAction(group.id, payload);
      if (r.ok) {
        setSaved(next);
        // Hand the persisted row up so a collapse + re-open seeds from it
        // while revalidatePath's refetch is still in flight (seconds on prod)
        // — re-seeding from pre-save props made saved hours LOOK reverted.
        onSaved({
          ...group,
          name: trimmed,
          maxConcurrent: concurrent.value,
          serviceIds: [...serviceIds],
        });
        toast("Group saved", "success");
      } else {
        toast("Couldn't save — your changes are still here. Try again.", "error");
      }
    });
  }

  function remove() {
    if (
      !window.confirm(
        `Remove the group "${group.name}"? Its services stay, with their own hours, but the shared 'at once' limit is gone.`,
      )
    ) {
      return;
    }
    start(async () => {
      const r = await deleteServiceGroupAction(group.id);
      toast(r.ok ? "Group removed" : "Couldn't remove", r.ok ? "success" : "error");
    });
  }

  return (
    <div className="flex flex-col gap-4 border-t border-subtle px-4 py-4">
      <div>
        <span className={labelCls}>Group name</span>
        <input
          className={cn(field, "mt-1")}
          placeholder="Group name"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </div>

      <div>
        <span className={labelCls}>Services in this group</span>
        <p className="mt-0.5 text-[11px] text-muted">
          Tap a service to add it to — or remove it from — this group. A
          service can be in one group at a time, so adding it here moves it out
          of any other group. Hit Save to keep the change.
        </p>
        <div className="mt-1 flex flex-wrap gap-2">
          {activeServices.map((s) => {
            const inGroup = serviceIds.includes(s.id);
            return (
              <button
                key={s.id}
                onClick={() => toggleService(s.id)}
                aria-pressed={inGroup}
                title={
                  inGroup
                    ? `Remove ${s.name} from this group`
                    : `Add ${s.name} to this group`
                }
                className={cn(
                  "rounded-md border px-3 py-1 text-xs transition-colors",
                  inGroup
                    ? "border-gold/60 bg-gold/10 text-gold"
                    : "border-subtle text-muted hover:text-offwhite",
                )}
              >
                <span aria-hidden>{inGroup ? "✓ " : "+ "}</span>
                {s.name}
              </button>
            );
          })}
          {activeServices.length === 0 && (
            <span className="text-xs text-muted">Add a service first.</span>
          )}
        </div>
      </div>

      {/* Order within the group (Drick): the saved order is what customers
          see on the booking page. Save persists the array order. */}
      {serviceIds.length > 1 && (
        <div>
          <span className={labelCls}>Order in this group</span>
          <ul className="mt-1 flex flex-col gap-1">
            {serviceIds.map((id, i) => (
              <li
                key={id}
                className="flex items-center gap-2 rounded-lg border border-subtle px-3 py-1.5"
              >
                <span className="w-4 text-xs text-muted">{i + 1}.</span>
                <span className="flex-1 text-sm">
                  {services.find((s) => s.id === id)?.name ?? "…"}
                </span>
                <button
                  type="button"
                  disabled={i === 0}
                  onClick={() =>
                    setServiceIds((cur) => {
                      const next = [...cur];
                      [next[i - 1], next[i]] = [next[i]!, next[i - 1]!];
                      return next;
                    })
                  }
                  className="px-1 text-sm text-muted transition-colors hover:text-gold disabled:opacity-30"
                  aria-label={`Move ${services.find((s) => s.id === id)?.name ?? "service"} up`}
                >
                  ↑
                </button>
                <button
                  type="button"
                  disabled={i === serviceIds.length - 1}
                  onClick={() =>
                    setServiceIds((cur) => {
                      const next = [...cur];
                      [next[i], next[i + 1]] = [next[i + 1]!, next[i]!];
                      return next;
                    })
                  }
                  className="px-1 text-sm text-muted transition-colors hover:text-gold disabled:opacity-30"
                  aria-label={`Move ${services.find((s) => s.id === id)?.name ?? "service"} down`}
                >
                  ↓
                </button>
                {/* Explicit remove — the chip above toggles membership too,
                    but an ✕ on the row is the affordance barbers look for. */}
                <button
                  type="button"
                  onClick={() => toggleService(id)}
                  className="px-1 text-xs text-muted transition-colors hover:text-danger-soft"
                  aria-label={`Remove ${services.find((s) => s.id === id)?.name ?? "service"} from this group`}
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
          <p className="mt-0.5 text-[11px] text-muted">
            This is the order customers see. Hit Save to keep it.
          </p>
        </div>
      )}

      {/* Hours are not EDITED here any more — a group's windows used to override
          every member's own, so hours got set in one place and read in another.
          They are still worth SEEING here: "what hours does this bundle actually
          run on" is the question the old grid answered, and deleting it outright
          would trade one confusion for another. So: read-only, one line per
          member, each a shortcut into the service where its hours now live.
          Reads the live `serviceIds` draft, so adding or removing a member above
          updates this immediately. */}
      <div>
        <span className={labelCls}>Hours · set per service</span>
        {memberHours.length === 0 ? (
          <p className="mt-1 rounded-xl border border-subtle px-3 py-2 text-[11px] text-muted">
            No services in this group yet.
          </p>
        ) : (
          <ul className="mt-1 divide-y divide-subtle overflow-hidden rounded-xl border border-subtle">
            {memberHours.map(({ svc, offHours, summary }) => (
              <li key={svc.id}>
                <button
                  type="button"
                  onClick={() => onEditService(svc)}
                  className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left transition-colors hover:bg-white/[0.03]"
                  aria-label={`Edit hours for ${svc.name}`}
                >
                  <span className="min-w-0">
                    <span className="block truncate text-xs text-offwhite">
                      {offHours && <OffHoursStar />}
                      {svc.name}
                    </span>
                    <span
                      className={cn(
                        "mt-0.5 block truncate text-[11px]",
                        offHours ? "text-gold/90" : "text-muted",
                      )}
                    >
                      {summary}
                    </span>
                  </span>
                  <span aria-hidden="true" className="shrink-0 text-[11px] text-gold">
                    Edit →
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* "Max per day" USED TO SIT HERE. It has moved onto each service, where
          it can differ by weekday - see DailyLimitsEditor. One number shared by
          a whole bundle, identical every day, could not say "three retwists on
          a Sunday, fades as usual", which is what barbers actually wanted.
          ServiceGroup.maxPerDay is no longer read by anything; the migration
          copied each active group's value down onto its members. */}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className={labelCls}>Max at once (blank = no cap)</span>
          <NumberField
            min={0}
            max={100}
            integer
            className={cn(field, "mt-1")}
            placeholder="No cap"
            value={maxConcurrent}
            onChange={setMaxConcurrent}
            aria-label="Max concurrent bookings for this group"
          />
        </label>
      </div>

      {/* The group's "Daily target" is gone from here for the same reason as
          the service's: it is a GOAL, and goals live on Insights. The stored
          value is untouched and the calendar gauge still reads it. */}
      <p className="rounded-xl border border-subtle bg-charcoal-800/40 p-3 text-[11px] text-muted">
        Daily targets are goals, not limits — set them under{" "}
        <Link href="/dashboard/insights" className="text-gold hover:underline">
          Insights → Services
        </Link>
        . To actually cap bookings, use each service&rsquo;s{" "}
        <span className="text-offwhite">&ldquo;Most per day&rdquo;</span>.
      </p>

      <div className="flex items-center gap-3">
        <button
          onClick={save}
          disabled={pending}
          className="rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-on-primary disabled:opacity-50"
        >
          {pending ? "Saving…" : "Save"}
        </button>
        <button
          onClick={remove}
          disabled={pending}
          className="text-xs text-danger-soft hover:underline disabled:opacity-50"
        >
          Remove
        </button>
        {dirty && (
          <span className="text-[11px] text-gold" role="status">
            Unsaved changes — hit Save to keep them.
          </span>
        )}
      </div>
    </div>
  );
}

// A recurring weekly break within a weekday (HH:MM strings for the pickers).
type HourBreak = { start: string; end: string; reason: string };
type HourRow = { on: boolean; start: string; end: string; breaks: HourBreak[] };

/**
 * A week pasted from another app (see `parseWeeklyHours`), laid over the
 * sheet's rows. A day the paste doesn't mention is left exactly as it was; a
 * closed day is switched off; an open day takes the first start and the last
 * end, and the gaps of a split shift ("9-12, 1-6") become breaks, because one
 * day here is one stretch with breaks taken out. The barber's own breaks stay
 * unless they fall outside the new hours or collide with a gap.
 */
function applyPastedWeek(
  rows: HourRow[],
  days: Map<number, PastedWindow[] | "closed">,
): HourRow[] {
  return rows.map((row, weekday) => {
    const pasted = days.get(weekday);
    if (pasted === undefined) return row;
    if (pasted === "closed" || pasted.length === 0) return { ...row, on: false };
    const start = pasted[0]!.startMin;
    const end = pasted[pasted.length - 1]!.endMin;
    const gaps = pasted.slice(1).map((w, k) => ({ s: pasted[k]!.endMin, e: w.startMin }));
    const kept = row.breaks.filter((b) => {
      const s = hhmmToMin(b.start);
      const e = hhmmToMin(b.end);
      return s >= start && e <= end && !gaps.some((g) => s < g.e && g.s < e);
    });
    const breaks = [
      ...kept,
      ...gaps.map((g) => ({ start: minToHHMM(g.s), end: minToHHMM(g.e), reason: "" })),
    ].sort((a, b) => hhmmToMin(a.start) - hhmmToMin(b.start));
    return { ...row, on: true, start: minToHHMM(start), end: minToHHMM(end), breaks };
  });
}

/** "Mon, Tue and Sat", in Mon-first order. */
function dayList(days: number[]): string {
  const names = MON_FIRST_WEEKDAYS.filter((d) => days.includes(d)).map((d) => WEEKDAYS[d]!);
  return names.length <= 1
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

// Time pickers sit shoulder-to-shoulder in every hours editor, so they carry
// their own padding (px-2.5 py-1.5) rather than relying on the gap alone — two
// adjacent selects with tight padding read as one wide control.
const timeSelectCls =
  "rounded-lg border border-subtle bg-charcoal-700 px-2.5 py-1.5 text-sm text-offwhite disabled:opacity-40";

// Weekly-hours editor for ONE staff member, shown in a Sheet from the Staff tab.
// Hours persist only on "Save hours", so an unsaved close would silently lose
// edits — the same "I filled it in, left, and it was gone" trap the old Hours
// tab guarded. We diff against the loaded/saved snapshot and confirm on close.
/** A saved week (hours + standing breaks) as the editor's seven rows. */
function weekFromAvailability(data: {
  rules: { weekday: number; startMin: number; endMin: number }[];
  recurringBlocks: { weekday: number; startMin: number; endMin: number; reason?: string | null }[];
}): HourRow[] {
  const next: HourRow[] = WEEKDAYS.map(() => ({
    on: false,
    start: "09:00",
    end: "17:00",
    breaks: [],
  }));
  for (const rule of data.rules) {
    next[rule.weekday] = {
      ...next[rule.weekday]!,
      on: true,
      start: minToHHMM(rule.startMin),
      end: minToHHMM(rule.endMin),
    };
  }
  // Recurring breaks bucket onto their weekday (turn the day on too, so a
  // break isn't stranded on an unchecked - and therefore closed - day).
  for (const b of data.recurringBlocks) {
    const row = next[b.weekday];
    if (!row) continue;
    row.on = true;
    row.breaks.push({
      start: minToHHMM(b.startMin),
      end: minToHHMM(b.endMin),
      reason: b.reason ?? "",
    });
  }
  return next;
}

export function StaffHoursSheet({
  staffId,
  staffName,
  copyFrom = [],
  toast,
  onClose,
  own,
}: {
  staffId: string;
  staffName: string;
  /**
   * Other people whose week can be copied into this one. Empty (the default)
   * shows no copy control - a one-person shop, or someone editing their own.
   */
  copyFrom?: { id: string; name: string }[];
  toast: Toast;
  onClose: () => void;
  /**
   * A team member editing THEIR OWN week from their home screen. The same
   * editor and the same rules; only where the week is read from and saved to
   * changes (their own calendar's routes, which take no staff id at all), and
   * the wording speaks to them instead of about them.
   */
  own?: {
    load: () => Promise<{ ok: boolean; data?: AvailabilityData }>;
    save: (
      rules: { weekday: number; startMin: number; endMin: number }[],
      recurringBlocks: { weekday: number; startMin: number; endMin: number; reason?: string }[],
    ) => Promise<{ ok: boolean }>;
  };
}) {
  const [rows, setRows] = useState<HourRow[]>(() =>
    WEEKDAYS.map(() => ({ on: false, start: "09:00", end: "17:00", breaks: [] })),
  );
  const [loaded, setLoaded] = useState(false);
  // 🔴 A failed load is NOT an empty week. Showing seven unticked days after a
  // dropped connection let a barber "fix" the lost hours by ticking one day and
  // saving - and a save REPLACES the whole week, so it deleted the real one.
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadNonce, setLoadNonce] = useState(0);
  // What went wrong with the last Save, read directly above the button. A toast
  // draws beneath this sheet, so on a phone it was never seen.
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, start] = useTransition();
  // JSON snapshot of the last loaded/saved state; `dirty` = unsaved edits exist.
  const [savedSnapshot, setSavedSnapshot] = useState<string>("");
  const dirty = loaded && JSON.stringify(rows) !== savedSnapshot;
  // Weekdays on which none of this person's services is offered. Ticking one
  // here changes nothing a customer can see, because each service's own hours
  // veto the day afterwards — so the row says so rather than looking saved.
  const [noServiceDays, setNoServiceDays] = useState<number[]>([]);
  // An edit answers the last refusal, so it stops being shown.
  useEffect(() => setProblem(null), [rows]);
  // "Paste hours from another app": the box, and what the last Apply did.
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [pasteOutcome, setPasteOutcome] = useState<{ said: string[]; unread: string[] } | null>(null);

  // Fills the rows from the pasted text and saves NOTHING: the barber checks
  // the filled-in week and taps Save hours as usual.
  function applyPaste() {
    const { days, unread } = parseWeeklyHours(pasteText);
    if (days.size === 0) {
      setPasteOutcome({
        said: [
          "Couldn't read any days from that. Put one day per line, like “Mon-Fri 9am-6pm” or “Sunday closed”.",
        ],
        unread,
      });
      return;
    }
    setRows((cur) => applyPastedWeek(cur, days));
    const open: number[] = [];
    const closed: number[] = [];
    const split: number[] = [];
    for (const [weekday, value] of days) {
      if (value === "closed") closed.push(weekday);
      else {
        open.push(weekday);
        if (value.length > 1) split.push(weekday);
      }
    }
    const said: string[] = [];
    if (open.length > 0) said.push(`Filled in ${dayList(open)}.`);
    if (closed.length > 0) said.push(`${dayList(closed)} set to closed.`);
    if (split.length > 0) {
      said.push(`The gap between shifts on ${dayList(split)} is now a break.`);
    }
    said.push("Nothing is saved yet: check the times below, then tap Save hours.");
    setPasteOutcome({ said, unread });
  }

  // "Copy hours from" someone else here. Like the paste box it fills the rows
  // and saves NOTHING: Save hours stays the only thing that saves.
  const [copyOutcome, setCopyOutcome] = useState<string | null>(null);
  const [copying, setCopying] = useState(false);
  const copyBusy = useRef(false);
  async function copyHoursFrom(donorId: string) {
    const donor = copyFrom.find((p) => p.id === donorId);
    if (!donor || copyBusy.current) return;
    copyBusy.current = true;
    setCopying(true);
    setCopyOutcome(null);
    try {
      const r = await getAvailabilityAction(donor.id);
      if (!r.ok || !r.data) {
        setCopyOutcome(`Couldn't load ${donor.name}'s hours. Nothing here has changed.`);
        return;
      }
      const week = weekFromAvailability(r.data);
      if (!week.some((d) => d.on)) {
        setCopyOutcome(`${donor.name} has no hours yet, so there is nothing to copy.`);
        return;
      }
      setRows(week);
      setCopyOutcome(
        `Copied ${donor.name}'s hours and breaks. Nothing is saved yet: check the times below, then tap Save hours.`,
      );
    } catch {
      setCopyOutcome(`Couldn't load ${donor.name}'s hours. Nothing here has changed.`);
    } finally {
      copyBusy.current = false;
      setCopying(false);
    }
  }

  // Load this staff member's hours on mount (the Sheet only opens for one).
  useEffect(() => {
    setLoaded(false);
    setLoadFailed(false);
    start(async () => {
      const r = own ? await own.load() : await getAvailabilityAction(staffId);
      if (!r.ok || !r.data) {
        setLoadFailed(true);
        return;
      }
      const next = weekFromAvailability(r.data);
      setNoServiceDays(r.data.weekdaysWithNoService ?? []);
      setRows(next);
      setSavedSnapshot(JSON.stringify(next)); // this loaded state IS the baseline
      setLoaded(true);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [staffId, loadNonce]);

  // Guard every exit while dirty: hard unloads, and the dashboard's sticky-nav
  // <Link>s / Sign-out form (soft navigation never fires beforeunload — the
  // Sheet's backdrop doesn't cover the top nav, so a stray tap there used to
  // discard the whole week silently). The in-app close is guarded by
  // attemptClose below.
  useLeaveGuard(dirty, "You have unsaved hours. Leave and lose them?");

  function attemptClose() {
    if (dirty && !window.confirm("You have unsaved hours. Close and lose them?")) {
      return;
    }
    onClose();
  }

  function patchRow(i: number, patch: Partial<HourRow>) {
    setRows((cur) => cur.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  }
  function addBreak(i: number) {
    setRows((cur) =>
      cur.map((c, j) =>
        j === i
          ? { ...c, breaks: [...c.breaks, { start: "12:00", end: "13:00", reason: "" }] }
          : c,
      ),
    );
  }
  function patchBreak(i: number, bi: number, patch: Partial<HourBreak>) {
    setRows((cur) =>
      cur.map((c, j) =>
        j === i
          ? { ...c, breaks: c.breaks.map((b, k) => (k === bi ? { ...b, ...patch } : b)) }
          : c,
      ),
    );
  }
  function removeBreak(i: number, bi: number) {
    setRows((cur) =>
      cur.map((c, j) => (j === i ? { ...c, breaks: c.breaks.filter((_, k) => k !== bi) } : c)),
    );
  }

  function save() {
    // Only a week that actually loaded may be written back over the saved one.
    if (!loaded || loadFailed) return;
    setProblem(null);
    const rules = rows
      .map((r, weekday) =>
        r.on ? { weekday, startMin: hhmmToMin(r.start), endMin: hhmmToMin(r.end) } : null,
      )
      .filter((x): x is { weekday: number; startMin: number; endMin: number } => x !== null);
    const backwardsDay = rules.find((r) => r.endMin <= r.startMin);
    if (backwardsDay) {
      setProblem(`${WEEKDAYS[backwardsDay.weekday]}: the end time must be after the start time.`);
      return;
    }
    // Only breaks on ENABLED days are meaningful (a break on a closed day
    // subtracts from nothing).
    const recurringBlocks: {
      weekday: number;
      startMin: number;
      endMin: number;
      reason?: string;
    }[] = [];
    for (const [weekday, r] of rows.entries()) {
      if (!r.on) continue;
      for (const b of r.breaks) {
        recurringBlocks.push({
          weekday,
          startMin: hhmmToMin(b.start),
          endMin: hhmmToMin(b.end),
          reason: b.reason.trim() || undefined,
        });
      }
    }
    const backwardsBreak = recurringBlocks.find((b) => b.endMin <= b.startMin);
    if (backwardsBreak) {
      setProblem(
        `${WEEKDAYS[backwardsBreak.weekday]}: a break's end time must be after its start time.`,
      );
      return;
    }
    // Snapshot exactly what's being persisted so a successful save clears dirty.
    const snapshotAtSave = JSON.stringify(rows);
    start(async () => {
      const r = own
        ? await own.save(rules, recurringBlocks)
        : await saveAvailabilityAction(staffId, rules, recurringBlocks);
      if (r.ok) {
        setSavedSnapshot(snapshotAtSave);
        toast("Hours saved", "success");
      } else {
        // Do NOT clear dirty on failure - the edits are still unsaved.
        setProblem("Couldn't save. Your changes are still here, so try again.");
      }
    });
  }

  return (
    <Sheet title={own ? "Your weekly hours" : `${staffName} — weekly hours`} onClose={attemptClose}>
      <p className="mb-3 text-xs text-muted">
        {own
          ? "When you can be booked each week, and any breaks you take every week."
          : "When this staff member is available to book — and any recurring breaks."}
      </p>
      {loadFailed ? (
        <div role="alert" className="flex flex-col items-start gap-3">
          <p className="text-sm text-danger-soft">
            {own ? (
              <>Couldn&apos;t load your hours. </>
            ) : (
              <>
                Couldn&apos;t load {staffName}&apos;s hours.{" "}
              </>
            )}
            Nothing has changed, and the saved hours are still in place.
          </p>
          <button
            type="button"
            onClick={() => setLoadNonce((n) => n + 1)}
            className="rounded-xl border border-subtle px-4 py-2 text-sm text-offwhite"
          >
            Try again
          </button>
        </div>
      ) : !loaded ? (
        <p className="text-sm text-muted">Loading hours…</p>
      ) : (
        <>
          {/* Switching from Booksy or TheCut: paste the week from the old
              profile instead of setting seven days by hand. Fills the rows
              below; Save hours stays the only thing that saves. */}
          <div className="mb-3 min-w-0 rounded-lg border border-subtle p-2.5">
            <button
              type="button"
              aria-expanded={pasteOpen}
              onClick={() => setPasteOpen((v) => !v)}
              className="text-xs text-gold hover:underline"
            >
              {pasteOpen ? "Hide the paste box" : "Paste hours from another app"}
            </button>
            {pasteOpen && (
              <div className="mt-2 flex min-w-0 flex-col gap-2">
                <p className="text-[11px] leading-relaxed text-muted">
                  Copy the hours from your Booksy, TheCut or Google profile and paste
                  them here, one day per line, like &ldquo;Mon-Fri 9am-6pm&rdquo; or
                  &ldquo;Sunday closed&rdquo;. Apply fills in the days below; nothing is
                  saved until you tap Save hours.
                </p>
                <textarea
                  aria-label="Hours to paste"
                  rows={5}
                  value={pasteText}
                  onChange={(e) => setPasteText(e.target.value)}
                  placeholder={"Mon-Fri 9am-6pm\nSat 10am-4pm\nSun closed"}
                  className="w-full min-w-0 rounded-lg border border-subtle bg-charcoal-700 px-2.5 py-1.5 text-sm text-offwhite placeholder:text-muted"
                />
                <button
                  type="button"
                  onClick={applyPaste}
                  disabled={!pasteText.trim()}
                  className="self-start rounded-lg border border-subtle px-3 py-1.5 text-sm text-offwhite disabled:opacity-40"
                >
                  Apply
                </button>
                {pasteOutcome && (
                  <div role="status" className="min-w-0 text-[11px] leading-relaxed text-offwhite">
                    {pasteOutcome.said.map((line) => (
                      <p key={line}>{line}</p>
                    ))}
                    {pasteOutcome.unread.length > 0 && (
                      <>
                        <p className="mt-1 font-semibold">
                          Couldn&apos;t read {pasteOutcome.unread.length === 1 ? "this line" : "these lines"},
                          so set {pasteOutcome.unread.length === 1 ? "that day" : "those days"} by hand:
                        </p>
                        <ul className="mt-0.5 list-disc pl-4 text-muted">
                          {pasteOutcome.unread.map((line) => (
                            <li key={line} className="break-words">
                              {line}
                            </li>
                          ))}
                        </ul>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {copyFrom.length > 0 && (
            <div className="mb-3 flex min-w-0 flex-col gap-1.5 rounded-lg border border-subtle p-2.5">
              <select
                value=""
                disabled={copying}
                onChange={(e) => void copyHoursFrom(e.target.value)}
                aria-label="Copy hours from someone else"
                className="h-11 w-full min-w-0 rounded-lg border border-subtle bg-charcoal-700 px-2.5 text-sm text-offwhite disabled:opacity-40"
              >
                <option value="">{copying ? "Copying…" : "Copy hours from…"}</option>
                {copyFrom.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              {copyOutcome && (
                <p role="status" className="min-w-0 text-[11px] leading-relaxed text-offwhite">
                  {copyOutcome}
                </p>
              )}
            </div>
          )}

          <div className="flex flex-col gap-3">
            {rows.map((r, i) => (
              <div key={i} className="rounded-lg border border-subtle p-2.5">
                {/* The two selects share the row and SHRINK: the end one carries
                    a "12:00 AM (midnight)" option, and a select is as wide as
                    its longest option, which pushed it off a phone screen. */}
                <div className="flex min-w-0 items-center gap-2 sm:gap-3">
                  <label className="flex min-h-[44px] w-[4.5rem] shrink-0 items-center gap-2 text-sm sm:w-20">
                    <input
                      type="checkbox"
                      checked={r.on}
                      onChange={(e) => patchRow(i, { on: e.target.checked })}
                    />
                    {WEEKDAYS[i]}
                  </label>
                  <TimeSelect
                    disabled={!r.on}
                    value={r.start}
                    onChange={(v) => patchRow(i, { start: v })}
                    className={`${timeSelectCls} min-h-[44px] min-w-0 flex-1`}
                    aria-label={`${WEEKDAYS[i]} start`}
                  />
                  <span className="shrink-0 text-muted">–</span>
                  <TimeSelect
                    disabled={!r.on}
                    value={r.end}
                    onChange={(v) => patchRow(i, { end: v })}
                    className={`${timeSelectCls} min-h-[44px] min-w-0 flex-1`}
                    allowMidnightEnd
                    aria-label={`${WEEKDAYS[i]} end`}
                  />
                </div>

                {/* 🔴 The day that is ON here and still shows nothing to a
                    customer. A service's own hours can mark a weekday "not
                    offered", and that veto is applied AFTER these hours — so
                    without this line the barber ticks the day, sees it ticked,
                    and the booking link keeps showing it struck through. */}
                {r.on && noServiceDays.includes(i) && (
                  <p className="mt-2 rounded-lg border border-warning-soft/40 bg-warning-soft/10 px-2.5 py-1.5 text-[11px] leading-relaxed text-warning-soft">
                    No service is offered on {WEEKDAYS[i]}s, so customers still
                    can&apos;t book this day.{" "}
                    {own ? (
                      <>Ask the shop owner to offer one on {WEEKDAYS[i]}s.</>
                    ) : (
                      <>
                        Turn {WEEKDAYS[i]} on for each service under{" "}
                        <span className="text-offwhite">
                          Services → Available hours for this service
                        </span>
                        .
                      </>
                    )}
                  </p>
                )}

                {/* Recurring breaks for this weekday (a standing lunch etc.) -
                    subtracted from the shift automatically every week. */}
                {r.on && (
                  <div className="mt-2 flex flex-col gap-2 pl-[5.75rem]">
                    {r.breaks.map((b, bi) => (
                      <div key={bi} className="flex flex-wrap items-center gap-2">
                        <span className="text-[11px] uppercase tracking-wide text-muted">
                          Break
                        </span>
                        <TimeSelect
                          value={b.start}
                          onChange={(v) => patchBreak(i, bi, { start: v })}
                          className={timeSelectCls}
                          aria-label={`${WEEKDAYS[i]} break start`}
                        />
                        <span className="text-muted">–</span>
                        <TimeSelect
                          value={b.end}
                          onChange={(v) => patchBreak(i, bi, { end: v })}
                          className={timeSelectCls}
                          allowMidnightEnd
                          aria-label={`${WEEKDAYS[i]} break end`}
                        />
                        <input
                          type="text"
                          placeholder="Label (e.g. Lunch)"
                          maxLength={200}
                          value={b.reason}
                          onChange={(e) => patchBreak(i, bi, { reason: e.target.value })}
                          className="w-32 rounded-lg border border-subtle bg-charcoal-700 px-2 py-1 text-sm text-offwhite placeholder:text-muted"
                          aria-label={`${WEEKDAYS[i]} break label`}
                        />
                        <button
                          type="button"
                          onClick={() => removeBreak(i, bi)}
                          className="text-xs text-danger-soft hover:underline"
                          aria-label="Remove break"
                        >
                          Remove
                        </button>
                      </div>
                    ))}
                    <button
                      type="button"
                      onClick={() => addBreak(i)}
                      className="self-start text-xs text-gold hover:underline"
                    >
                      + Add a recurring break
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
          {problem && (
            <p role="alert" className="mt-4 text-sm text-danger-soft">
              {problem}
            </p>
          )}
          <div className="mt-5 flex items-center gap-3">
            <button
              type="button"
              onClick={save}
              disabled={pending}
              className="rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-on-primary disabled:opacity-50"
            >
              {pending ? "Saving…" : dirty ? "Save hours" : "Saved ✓"}
            </button>
            {dirty && !pending && <span className="text-xs text-gold">Unsaved changes</span>}
          </div>
        </>
      )}
    </Sheet>
  );
}

//  helpers

function minToHHMM(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}
function hhmmToMin(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

// Shared by the add form (ServicesTab) and the edit Sheet (ServiceEditForm) so
// the "vary by day" and per-service-hours payloads are built identically.

/** {weekday: price} from the day inputs, keeping only valid non-negative entries. */
function buildPriceOverrides(dayPrices: Record<number, string>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [wd, val] of Object.entries(dayPrices)) {
    const parsed = parsePrice(val);
    // A blank day is not an override, it inherits the base price. Anything the
    // parser refuses was already blocked at save time; dropping it here is the
    // belt to that braces.
    if (parsed.ok && parsed.value !== null) out[wd] = parsed.value;
  }
  return out;
}

/** One holiday-pricing row while it is being edited (see specialDates). */
type SpecialDateRow = { date: string; price: string };

/** The stored {date: price} map as editor rows, earliest first. */
function dateRowsFrom(map: Record<string, number> | null | undefined): SpecialDateRow[] {
  return Object.entries(map ?? {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, price]) => ({ date, price: String(price) }));
}

/**
 * {"YYYY-MM-DD": price} from the holiday rows. Incomplete rows are dropped
 * rather than rejected - a barber who added a row and never filled it in has
 * not made a mistake, he just has not finished, and blocking Save on it would
 * be hostile. A later duplicate date silently loses to the earlier one, which
 * is also what the stored map can represent.
 */
export function buildDateOverrides(
  rows: SpecialDateRow[],
  /** The SHOP's date (zonedDateKey) - the UTC date is tomorrow every US evening. */
  today: string,
): Record<string, number> {
  const out: Record<string, number> = {};
  // Drop dates that have already passed. They resolve against nothing, and
  // without this every holiday a shop ever priced accumulates in the blob and
  // in the editor. The row is labelled "past - will be dropped" so this is
  // never a surprise.
  for (const r of rows) {
    const date = r.date.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    if (date < today) continue;
    if (Object.prototype.hasOwnProperty.call(out, date)) continue;
    const parsed = parsePrice(r.price);
    if (parsed.ok && parsed.value !== null) out[date] = parsed.value;
  }
  return out;
}

/**
 * {weekday: max bookings} from the limit boxes.
 *
 * 🔴 A BLANK OR ZERO BOX MUST NOT PRODUCE A KEY. Unlimited is the ABSENCE of a
 * weekday, and a stored 0 would read as "zero bookings allowed" and make the
 * service unbookable that day. This is the same trap the migration off
 * ServiceGroup.maxPerDay had to dodge - that control used 0 to MEAN unlimited.
 */
function buildDailyLimits(dayLimits: Record<number, string>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [wd, val] of Object.entries(dayLimits)) {
    const n = Number(val);
    if (val.trim() === "" || !Number.isFinite(n)) continue;
    const whole = Math.floor(n);
    if (whole < 1) continue; // blank/0/negative all mean "no limit"
    out[wd] = Math.min(whole, 1000);
  }
  return out;
}

/**
 * "Only three retwists on a Sunday."
 *
 * A HARD ceiling, per weekday, on how many of this service the shop will take
 * in a day. Once a day is full the service's remaining times stop being
 * offered on the booking page and the server refuses them too.
 *
 * Deliberately laid out like VaryByDayEditor - same seven rows, same blank =
 * "nothing special" rule - because it is read the same way. It replaces the
 * group-level "Max per day", which was one number for a whole bundle and the
 * same on every day of the week.
 */
function DailyLimitsEditor({
  limits,
  onChange,
}: {
  limits: Record<number, string>;
  onChange: (wd: number, value: string) => void;
}) {
  return (
    <div>
      <p className="text-[11px] text-muted">
        A hard cap, per day of the week. Leave a day blank for no limit. When a
        day hits its number this service stops being bookable for the rest of
        that day — other services are unaffected, and you can still add someone
        yourself from your calendar.
      </p>
      <div className="mt-2 grid grid-cols-[3rem_1fr] gap-2 px-0.5 text-[10px] uppercase tracking-wide text-muted">
        <span />
        <span>Most per day</span>
      </div>
      <div className="mt-1 flex flex-col gap-1.5">
        {WEEKDAYS.map((label, wd) => {
          const capped = (limits[wd] ?? "").trim() !== "";
          return (
            <div key={wd} className="grid grid-cols-[3rem_1fr] items-center gap-2">
              <span
                className={cn(
                  "text-xs",
                  capped ? "font-semibold text-gold" : "text-muted",
                )}
              >
                {label}
              </span>
              <input
                type="number"
                min={1}
                step={1}
                inputMode="numeric"
                placeholder="No limit"
                value={limits[wd] ?? ""}
                onChange={(e) => onChange(wd, e.target.value)}
                aria-label={`Most ${label} bookings of this service in a day`}
                className="w-full rounded-lg border border-subtle bg-charcoal-700 px-2.5 py-1.5 text-sm text-offwhite placeholder:text-muted/60 outline-none focus:border-gold/50"
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** {weekday: minutes} - whole minutes, 5 min floor (mirrors the API bound). */
function buildDurationOverrides(
  dayDurations: Record<number, string>,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [wd, val] of Object.entries(dayDurations)) {
    // parseDuration ROUNDS a fractional entry. The old Number.isInteger test
    // failed on "7.5" and skipped the key entirely, so a barber typing seven
    // and a half minutes saw their Friday override silently disappear on save.
    const parsed = parseDuration(val, { min: MIN_SERVICE_MINUTES, max: MAX_SERVICE_MINUTES });
    if (parsed.ok && parsed.value !== null) out[wd] = parsed.value;
  }
  return out;
}

/**
 * The first per-day price or length the API would refuse, named by its day, or
 * null. The builders above DROP an entry their parser refuses, which is only
 * safe because Save runs this first: without it a Friday length of 700 was
 * either silently dropped or (before the cap) turned the whole save into a
 * bare 400.
 */
export function dayOverridesError(
  dayPrices: Record<number, string>,
  dayDurations: Record<number, string>,
): string | null {
  for (let wd = 0; wd < 7; wd++) {
    const price = parsePrice(dayPrices[wd] ?? "");
    if (!price.ok) return `${WEEKDAYS[wd]} price: ${price.error.toLowerCase()}`;
    const length = parseDuration(dayDurations[wd] ?? "", {
      min: MIN_SERVICE_MINUTES,
      max: MAX_SERVICE_MINUTES,
    });
    if (!length.ok) return `${WEEKDAYS[wd]} length: ${length.error.toLowerCase()}`;
  }
  return null;
}

// Per-weekday availability rows. Three modes (Drick: unchecking a day looked
// like "closed" but actually meant "whenever the barber works" — so the day
// still showed bookable; and one window/day couldn't express 9-10am + 8-11pm):
//  "any"    — key omitted from the payload: open whenever the barber works
//  "custom" — one or more windows limit the day (stored as [{s,e},...])
//  "closed" — [] stored: no bookings that day at all
type HoursWindow = { start: string; end: string };
type ServiceHoursRow = { mode: "any" | "custom" | "closed"; windows: HoursWindow[] };

/** Most windows one day can hold in the UI (the API accepts up to 6). */
const MAX_DAY_WINDOWS = 4;

/**
 * {weekday: [{s,e},...]} from the hours rows. "any" days are omitted (open
 * whenever the barber works), "closed" days emit [] (no bookings), "custom"
 * days emit every window. The full map is sent (including {} to clear).
 * Windows are assumed valid — save() rejects end<=start before calling this.
 */
function buildHoursWindows(
  rows: ServiceHoursRow[],
): Record<string, { s: number; e: number }[]> {
  const out: Record<string, { s: number; e: number }[]> = {};
  rows.forEach((r, wd) => {
    if (r.mode === "any") return; // absent = open per barber's hours
    out[String(wd)] =
      r.mode === "closed"
        ? []
        : r.windows.map((w) => ({ s: hhmmToMin(w.start), e: hhmmToMin(w.end) }));
  });
  return out;
}

/** True when any custom day holds a window whose end isn't after its start. */
function hasInvalidHoursRow(rows: ServiceHoursRow[]): boolean {
  return rows.some(
    (r) =>
      r.mode === "custom" &&
      r.windows.some((w) => hhmmToMin(w.end) <= hhmmToMin(w.start)),
  );
}

const DEFAULT_WINDOW: HoursWindow = { start: "10:00", end: "14:00" };

/** Seed the edit form's hours rows from a stored hoursWindows map. */
function hoursRowsFromWindows(
  windows: Record<string, { s: number; e: number }[]> | undefined,
): ServiceHoursRow[] {
  return WEEKDAYS.map((_, wd) => {
    const w = windows?.[String(wd)];
    // Keep a default window in state even for any/closed so switching the mode
    // to "custom" starts from something sensible instead of an empty list.
    if (!w) return { mode: "any", windows: [{ ...DEFAULT_WINDOW }] };
    if (w.length === 0) return { mode: "closed", windows: [{ ...DEFAULT_WINDOW }] };
    return {
      mode: "custom",
      windows: w.map((x) => ({ start: minToHHMM(x.s), end: minToHHMM(x.e) })),
    };
  });
}

/** "6:00 PM" from shop-local minutes-past-midnight. */
function fmtClock(min: number): string {
  const h = Math.floor(min / 60) % 24;
  const m = min % 60;
  const ampm = h < 12 ? "AM" : "PM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, "0")} ${ampm}`;
}

/** Same clock, minus the noise: "6 PM" on the hour, "6:30 PM" otherwise. */
function fmtClockShort(min: number): string {
  const h = Math.floor(min / 60) % 24;
  const m = min % 60;
  const ampm = h < 12 ? "AM" : "PM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return m === 0 ? `${h12} ${ampm}` : `${h12}:${String(m).padStart(2, "0")} ${ampm}`;
}

/**
 * A window as a compact range. Both ends in the same half of the day share one
 * meridiem ("1–3 PM", not "1:00 PM–3:00 PM") — over a seven-day schedule that
 * repetition is most of the line.
 */
function fmtRangeShort(s: number, e: number): string {
  const sameHalf = Math.floor(s / 60) % 24 < 12 === (Math.floor(e / 60) % 24 < 12);
  const start = sameHalf ? fmtClockShort(s).replace(/ [AP]M$/, "") : fmtClockShort(s);
  return `${start}–${fmtClockShort(e)}`;
}

//  OFF-REGULAR-HOURS BADGE. A service/group left entirely on "Open (barber's
//  hours)" stores {} — it runs whenever the chair does. The moment ANY weekday
//  is set to custom windows or to closed, that item no longer follows the
//  regular schedule, and until now the only way to discover that was to open
//  the editor and expand "Available hours". These two helpers drive the ★ and
//  the plain-language hours line on the list rows.

/** True when any weekday is restricted — a custom window OR a closed day. */
function hasCustomHours(
  windows: Record<string, { s: number; e: number }[]> | undefined,
): boolean {
  return Object.keys(windows ?? {}).length > 0;
}

/**
 * The stored hours map in plain language: "Tue, Thu 6–9 PM · closed Sun".
 * Weekdays sharing identical windows collapse onto one clause, and days ABSENT
 * from the map are never mentioned — those are the regular hours, which is the
 * whole point of the badge. Returns "" for an unrestricted map.
 *
 * TRUNCATED ON PURPOSE. The first version spelled out every distinct day, which
 * on a real seven-day schedule with split shifts ran to 278 characters PER ROW
 * and buried the page — "it got overloaded looks like too much is going on"
 * (Drick). The row only has to answer "is this one on regular hours, and
 * roughly when?"; the editor is where the full grid belongs. So: at most
 * MAX_CLAUSES day-clauses, then a count of the rest, and the closed-days clause
 * kept last because "closed Sun" is the part a barber scans for.
 */
const MAX_CLAUSES = 2;
function hoursWindowsSummary(
  windows: Record<string, { s: number; e: number }[]> | undefined,
): string {
  const closed: string[] = [];
  // Window-text -> the weekdays that share it, so "Tue 6-9, Thu 6-9" reads as
  // "Tue, Thu 6-9 PM". Insertion order is Sun..Sat (the loop below).
  const byWindows = new Map<string, string[]>();
  for (let wd = 0; wd < 7; wd++) {
    const w = windows?.[String(wd)];
    if (!w) continue; // absent = the barber's regular hours
    const day = WEEKDAYS[wd]!;
    if (w.length === 0) {
      closed.push(day);
      continue;
    }
    const text = w.map((x) => fmtRangeShort(x.s, x.e)).join(", ");
    const days = byWindows.get(text);
    if (days) days.push(day);
    else byWindows.set(text, [day]);
  }
  const all = [...byWindows.entries()].map(
    ([text, days]) => `${days.join(", ")} ${text}`,
  );
  const parts = all.slice(0, MAX_CLAUSES);
  const hiddenDays = [...byWindows.values()]
    .slice(MAX_CLAUSES)
    .reduce((n, days) => n + days.length, 0);
  if (hiddenDays > 0) parts.push(`+${hiddenDays} more day${hiddenDays > 1 ? "s" : ""}`);
  if (closed.length > 0) parts.push(`closed ${closed.join(", ")}`);
  return parts.join(" · ");
}

/**
 * Which hours actually govern a service — mirroring engines/slots.ts exactly:
 * membership in an ACTIVE group makes the GROUP's windows override the
 * service's own (an inactive group is ignored, so the service's own windows
 * apply again). Getting this wrong would star the wrong rows: a grouped service
 * with {} of its own still runs on restricted hours, and its own leftover
 * windows are dead config the engine never reads.
 */
function effectiveServiceHours(
  service: ServiceRow,
  groups: ServiceGroupRow[],
): { windows: Record<string, { s: number; e: number }[]>; groupName: string | null } {
  const group = service.serviceGroupId
    ? groups.find((g) => g.id === service.serviceGroupId && g.active)
    : undefined;
  return group
    ? { windows: service.hoursWindows, groupName: group.name }
    : { windows: service.hoursWindows, groupName: null };
  // NOTE: windows is the SERVICE's either way now. groupName is returned only so
  // a row can name the bundle it belongs to - it must never be read as "these
  // are the group's hours", which is exactly what it used to mean.
}

/**
 * The ★ that marks a row as not-on-regular-hours. Decorative on its own (the
 * hours line beside it carries the meaning in text, so this is never
 * symbol-or-color-only), with an sr-only lead-in for screen readers.
 */
function OffHoursStar() {
  return (
    <>
      <span aria-hidden="true" className="mr-1 text-gold" title="Not on regular hours">
        ★
      </span>
      <span className="sr-only">Custom hours. </span>
    </>
  );
}

/**
 * One-line summary of the per-day hours state, shown on the collapsed button so
 * a barber sees the setting without expanding. "Open every day" is the untouched
 * default (all days = the barber's own hours); otherwise it names how many days
 * are custom and/or closed.
 */
function hoursSummary(rows: ServiceHoursRow[]): string {
  const custom = rows.filter((r) => r.mode === "custom").length;
  const closed = rows.filter((r) => r.mode === "closed").length;
  if (custom === 0 && closed === 0) return "Open every day";
  const parts: string[] = [];
  if (custom > 0) parts.push(`custom on ${custom} day${custom > 1 ? "s" : ""}`);
  if (closed > 0) parts.push(`closed ${closed} day${closed > 1 ? "s" : ""}`);
  const s = parts.join(" · ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * The shared per-weekday availability editor (service editor + group editor).
 * Each day picks a mode — Open (barber's hours) / Custom hours / Not open —
 * and a custom day can hold several windows ("+ hours": 9-10am AND 8-11pm).
 */
function AvailableHoursRows({
  rows,
  onChange,
  ariaScope,
}: {
  rows: ServiceHoursRow[];
  onChange: (rows: ServiceHoursRow[]) => void;
  /** e.g. "this service" / "this group" — used in aria labels. */
  ariaScope: string;
}) {
  function patchRow(i: number, patch: Partial<ServiceHoursRow>) {
    onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  }
  function patchWindow(i: number, k: number, patch: Partial<HoursWindow>) {
    patchRow(i, {
      windows: rows[i]!.windows.map((w, j) => (j === k ? { ...w, ...patch } : w)),
    });
  }
  return (
    // One bordered list with a rule between days. Seven bare rows 8px apart
    // read as a single dense block of dropdowns — you can't tell at a glance
    // where Monday ends and Tuesday begins, which is exactly the row you're
    // trying to edit. The divider does that work; the row padding gives each
    // day room to breathe.
    <div className="mt-2 divide-y divide-subtle overflow-hidden rounded-xl border border-subtle">
      {rows.map((r, i) => (
        // flex-wrap: the windows sit beside the select where they fit and wrap
        // under it on narrow screens — never overflowing the card (the full-
        // width `field` select pushed the times out of the card entirely).
        <div
          key={i}
          className={cn(
            "flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5",
            // A closed day has nothing to configure — dim it so the days that
            // DO carry settings are what the eye lands on.
            r.mode === "closed" && "opacity-60",
          )}
        >
          <span className="w-10 shrink-0 text-sm font-medium">{WEEKDAYS[i]}</span>
          {/* Deliberately NOT the shared `field` class (w-full): a compact
              fixed-width select keeps all 7 rows aligned. Short labels — the
              helper text above the grid explains each mode. */}
          <select
            className="w-32 shrink-0 rounded-lg border border-subtle bg-charcoal-700 px-2.5 py-1.5 text-xs text-offwhite outline-none focus:border-gold/50"
            value={r.mode}
            onChange={(e) =>
              patchRow(i, { mode: e.target.value as ServiceHoursRow["mode"] })
            }
            aria-label={`${WEEKDAYS[i]} availability for ${ariaScope}`}
          >
            <option value="any">Open</option>
            <option value="custom">Custom hours</option>
            <option value="closed">Not open</option>
          </select>
          {r.mode === "custom" && (
            // Stacked windows on one day need to read as a set that belongs to
            // THIS day, not as more loose rows: a left rule ties them together
            // and to the weekday beside them.
            <div className="flex min-w-0 flex-col gap-2 border-l border-subtle pl-3">
              {r.windows.map((w, k) => (
                // flex-wrap: on a phone the two times fill the line and the
                // actions drop under them. Without it "+ hours" sat past the
                // card's edge, clipped, where no thumb could reach it.
                <div key={k} className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
                  {/* The pair never splits. The "until" list holds
                      "12:00 AM (midnight)", so it is the wide one: min-w-0
                      lets it give up that width instead of wrapping alone. */}
                  <span className="flex min-w-0 items-center gap-2.5">
                    <TimeSelect
                      value={w.start}
                      onChange={(v) => patchWindow(i, k, { start: v })}
                      className={timeSelectCls}
                      aria-label={`${WEEKDAYS[i]} window ${k + 1} from`}
                    />
                    <span className="px-0.5 text-muted">–</span>
                    <TimeSelect
                      value={w.end}
                      onChange={(v) => patchWindow(i, k, { end: v })}
                      className={cn(timeSelectCls, "min-w-0")}
                      allowMidnightEnd
                      aria-label={`${WEEKDAYS[i]} window ${k + 1} until`}
                    />
                  </span>
                  {/* The row actions get their own margin + hit area: butted
                      straight against the "until" select they read as part of
                      the control, and were a hard tap target on a phone. */}
                  {r.windows.length > 1 && (
                    <button
                      type="button"
                      onClick={() =>
                        patchRow(i, { windows: r.windows.filter((_, j) => j !== k) })
                      }
                      className="ml-1 rounded px-1.5 py-1 text-xs text-muted transition-colors hover:text-danger-soft"
                      aria-label={`Remove ${WEEKDAYS[i]} window ${k + 1}`}
                    >
                      ✕
                    </button>
                  )}
                  {k === r.windows.length - 1 && r.windows.length < MAX_DAY_WINDOWS && (
                    <button
                      type="button"
                      onClick={() =>
                        // Seed the new window after the last one (a second
                        // evening window is the common case, e.g. 8-11pm).
                        patchRow(i, {
                          windows: [...r.windows, { start: w.end, end: "23:00" }],
                        })
                      }
                      className="ml-1 whitespace-nowrap rounded px-1.5 py-1 text-xs text-muted transition-colors hover:text-gold"
                      aria-label={`Add another ${WEEKDAYS[i]} window`}
                    >
                      + hours
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

/**
 * Holiday pricing: a named calendar DATE charges a named price.
 *
 * "Vary by day" cannot express this - Christmas Eve is a Thursday one year and a
 * Friday the next, and a Sunday rule would reprice every Sunday of the year.
 * So this is its own list of dates, and a date beats every other pricing layer
 * (see engines/pricing.ts): what the barber set for that one day is what he
 * meant.
 *
 * Rows carry their own identity rather than being keyed by date, so a
 * half-typed date does not make the row jump around or collide with a sibling.
 * Past dates are pruned on load-and-save rather than blocked: they are harmless
 * (nothing resolves against them) but they make the list grow forever.
 */
function SpecialDatesEditor({
  rows,
  onChange,
  basePrice,
  today,
}: {
  rows: SpecialDateRow[];
  onChange: (next: SpecialDateRow[]) => void;
  basePrice: string;
  /** The shop's date; a row before it is "past - will be dropped". */
  today: string;
}) {
  const field =
    "rounded-lg border border-subtle bg-charcoal-700 px-2.5 py-1.5 text-sm text-offwhite placeholder:text-muted/60 outline-none focus:border-gold/50";
  function patch(i: number, p: Partial<SpecialDateRow>) {
    onChange(rows.map((r, j) => (j === i ? { ...r, ...p } : r)));
  }
  return (
    <div>
      <p className="text-[11px] text-muted">
        Charge a different price on one specific date — Christmas Eve, a game
        day, the Saturday before prom. Beats every other price rule for that
        day, including &ldquo;vary by day&rdquo; and any time-of-day window.
        Everything else stays {basePrice.trim() ? `$${basePrice}` : "the base price"}.
      </p>
      <div className="mt-2 flex flex-col gap-1.5">
        {rows.map((r, i) => {
          const past = r.date !== "" && r.date < today;
          return (
            <div key={i} className="flex flex-wrap items-center gap-2">
              <input
                type="date"
                value={r.date}
                onChange={(e) => patch(i, { date: e.target.value })}
                aria-label={`Special date ${i + 1}`}
                className={cn(field, past && "opacity-50")}
              />
              <MoneyField
                label={`Price on special date ${i + 1}`}
                srOnlyLabel
                value={r.price}
                onChange={(v) => patch(i, { price: v })}
                placeholder={basePrice.trim() || "0"}
                className="w-28"
                inputClassName="rounded-lg py-1.5"
              />
              {past && (
                <span className="text-[11px] text-muted">past — will be dropped</span>
              )}
              <button
                type="button"
                onClick={() => onChange(rows.filter((_, j) => j !== i))}
                aria-label={`Remove special date ${i + 1}`}
                className="rounded-lg border border-subtle px-2.5 py-1.5 text-xs text-muted hover:text-offwhite"
              >
                Remove
              </button>
            </div>
          );
        })}
      </div>
      <button
        type="button"
        onClick={() => onChange([...rows, { date: "", price: "" }])}
        className="mt-2 rounded-lg border border-subtle px-3 py-1.5 text-xs text-muted hover:text-offwhite"
      >
        + Add a date
      </button>
    </div>
  );
}

/**
 * Per-weekday price/duration overrides ("vary by day"). Laid out as one ROW per
 * day rather than a cramped 7-column grid, with an explicit "$" on the price and
 * "min" on the duration, and inputs wide enough to actually show the number -
 * the old grid squeezed both into ~1/7 of the sheet, so values rendered as
 * unreadable stubs ("$6", "3C"). Blank = that day uses the base price/length; a
 * filled day highlights so it's obvious which days differ. Shared by the add and
 * edit forms so the two stay identical.
 */
function VaryByDayEditor({
  dayPrices,
  dayDurations,
  basePrice,
  baseDuration,
  onPrice,
  onDuration,
  heading = true,
}: {
  /** Off on a service's page, where the row above already says it. */
  heading?: boolean;
  dayPrices: Record<number, string>;
  dayDurations: Record<number, string>;
  basePrice: string;
  baseDuration: number;
  onPrice: (wd: number, value: string) => void;
  onDuration: (wd: number, value: string) => void;
}) {
  return (
    <div>
      {heading && <span className={labelCls}>Vary by day? (optional — price and/or length)</span>}
      <p className={cn("text-[11px] text-muted", heading && "mt-0.5")}>
        Leave a day blank to use the base {basePrice.trim() ? `$${basePrice}` : "price"} /{" "}
        {baseDuration || "?"} min. Fill one in to charge or run that day differently.
      </p>
      {/* Column headers so it's obvious which field is dollars vs. length.
          They are the VISIBLE labels for this grid; each field carries its own
          screen-reader label naming the weekday too, so a box read out of
          context still says which row it belongs to. */}
      <div className="mt-2 grid grid-cols-[3rem_1fr_1fr] gap-2 px-0.5 text-[10px] uppercase tracking-wide text-muted">
        <span />
        <span>Price</span>
        <span>Duration</span>
      </div>
      <div className="mt-1 flex flex-col gap-1.5">
        {WEEKDAYS.map((label, wd) => {
          const customized =
            (dayPrices[wd] ?? "").trim() !== "" || (dayDurations[wd] ?? "").trim() !== "";
          return (
            <div key={wd} className="grid grid-cols-[3rem_1fr_1fr] items-center gap-2">
              <span
                className={cn(
                  "text-xs",
                  customized ? "font-semibold text-gold" : "text-muted",
                )}
              >
                {label}
              </span>
              <MoneyField
                label={`${label} price`}
                srOnlyLabel
                value={dayPrices[wd] ?? ""}
                onChange={(v) => onPrice(wd, v)}
                placeholder={basePrice.trim() ? basePrice : "base"}
                inputClassName="rounded-lg py-1.5"
              />
              <MinutesField
                label={`${label} length`}
                srOnlyLabel
                value={dayDurations[wd] ?? ""}
                onChange={(v) => onDuration(wd, v)}
                min={MIN_SERVICE_MINUTES}
                placeholder={`${baseDuration || "?"}`}
                inputClassName="rounded-lg py-1.5"
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}

//  "Vary by time of day" — per-service TIME windows where the price and/or the
//  length differ (Drick: "select hours in which appointment duration varies …
//  slots would be shorter within a specific service"). Each row is a window
//  [from, to) in shop-local time that applies EVERY day, on top of any per-day
//  settings above. Inside a window the slot grid steps by the window's length
//  and the customer is shown (and charged) the window's price.

/**
 * One draft row: HH:MM bounds, the weekdays it repeats on, string drafts for the
 * two optional fields, and whether it also OPENS those hours.
 *
 * `days: []` is stored shorthand for "every day" — the only thing a window could
 * mean before it could repeat, so old rows seed to [] and read unchanged.
 */
type TimeWindowRow = {
  start: string;
  end: string;
  days: number[];
  price: string;
  durationMin: string;
  opensHours: boolean;
};

const DEFAULT_TIME_WINDOW: TimeWindowRow = {
  start: "21:00",
  end: "23:00",
  days: [],
  price: "",
  durationMin: "",
  opensHours: false,
};

type StoredTimeWindow = {
  s: number;
  e: number;
  days?: number[] | null;
  price: number | null;
  durationMin: number | null;
  opensHours?: boolean | null;
};

/** Seed rows from the stored windows ([] -> no rows). */
function timeRowsFromOverrides(
  overrides: StoredTimeWindow[] | undefined,
): TimeWindowRow[] {
  return (overrides ?? []).map((w) => ({
    start: minToHHMM(w.s),
    end: minToHHMM(w.e),
    days: Array.isArray(w.days) ? [...w.days].sort((a, b) => a - b) : [],
    price: w.price !== null ? String(w.price) : "",
    durationMin: w.durationMin !== null ? String(w.durationMin) : "",
    opensHours: w.opensHours === true,
  }));
}

/** The weekdays a row covers ([] is shorthand for all seven). */
function rowDays(r: Pick<TimeWindowRow, "days">): number[] {
  return r.days.length > 0 ? r.days : [0, 1, 2, 3, 4, 5, 6];
}

/**
 * Validate the draft rows; returns an error message or null. Mirrors the API
 * rules (end after start, price and/or minutes required per window, valid
 * values, no overlaps) so the barber gets a specific message instead of a
 * generic 400 "Couldn't save".
 */
function timeRowsError(rows: TimeWindowRow[]): string | null {
  const spans: { s: number; e: number; days: number[] }[] = [];
  for (const r of rows) {
    const s = hhmmToMin(r.start);
    const e = hhmmToMin(r.end);
    if (e <= s) return "Time windows: each window's end must be after its start";
    const price = r.price.trim();
    const mins = r.durationMin.trim();
    // Opening hours is on its own a reason for the window to exist ("open
    // 9-11pm Sundays at the usual price"), so it satisfies this too.
    if (!price && !mins && !r.opensHours) {
      return "Time windows: set a price, minutes, or 'also open these times' for each window (or remove it)";
    }
    const parsedPrice = parsePrice(price);
    if (!parsedPrice.ok) return `Time windows: ${parsedPrice.error.toLowerCase()}`;
    const parsedMins = parseDuration(mins, { min: MIN_SERVICE_MINUTES, max: MAX_SERVICE_MINUTES });
    if (!parsedMins.ok) return `Time windows: ${parsedMins.error.toLowerCase()}`;
    spans.push({ s, e, days: rowDays(r) });
  }
  // Overlap only conflicts when two windows share a weekday — "Fri 9pm" and
  // "Sat 9pm" are the same clock but never compete. Mirrors the API refine.
  const sorted = [...spans].sort((a, b) => a.s - b.s || a.e - b.e);
  for (let i = 1; i < sorted.length; i++) {
    for (let j = 0; j < i; j++) {
      const a = sorted[j]!;
      const b = sorted[i]!;
      if (a.s < b.e && b.s < a.e && a.days.some((d) => b.days.includes(d))) {
        return "Time windows on the same day can't overlap";
      }
    }
  }
  return null;
}

/**
 * API payload from validated rows (the FULL array; [] clears every window).
 *
 * Built with the SAME parsers timeRowsError checks with. `Number(r.durationMin)`
 * sent "7.5" unrounded, which the check had passed and the API's `.int()`
 * refused, and `Number(r.price)` turned a pasted "$45" into NaN, which JSON
 * sends as null: the window's price was cleared without a word.
 */
export function buildTimeOverrides(rows: TimeWindowRow[]): {
  s: number;
  e: number;
  days: number[];
  price?: number | null;
  durationMin?: number | null;
  opensHours: boolean;
}[] {
  return rows.map((r) => ({
    s: hhmmToMin(r.start),
    e: hhmmToMin(r.end),
    // All seven selected is the same thing as "every day"; normalize so the two
    // can't read as different configs.
    days: r.days.length === 7 ? [] : [...r.days].sort((a, b) => a - b),
    price: valueOrNull(parsePrice(r.price)),
    durationMin: valueOrNull(
      parseDuration(r.durationMin, { min: MIN_SERVICE_MINUTES, max: MAX_SERVICE_MINUTES }),
    ),
    opensHours: r.opensHours,
  }));
}


/** A parse that timeRowsError already passed; a refusal can only mean blank. */
function valueOrNull(r: { ok: true; value: number | null } | { ok: false }): number | null {
  return r.ok ? r.value : null;
}

function VaryByTimeEditor({
  rows,
  onChange,
  basePrice,
  baseDuration,
  heading = true,
}: {
  rows: TimeWindowRow[];
  onChange: (rows: TimeWindowRow[]) => void;
  basePrice: string;
  baseDuration: number;
  /** Off on a service's page, where the row above already says it. */
  heading?: boolean;
}) {
  const vocab = useVocab();
  // w-full + min-w-0: a <select> is a GRID ITEM here, and a grid item defaults
  // to min-width:auto - it refuses to shrink below its widest option
  // ("12:45 PM"). Two of them in `1fr` columns therefore pushed the row wider
  // than the phone and shoved Remove off the right edge. Same class of bug as
  // the home page holding itself at 473px on a 390px screen.
  const select =
    "w-full min-w-0 rounded-lg border border-subtle bg-charcoal-700 py-1.5 px-2 text-sm text-offwhite outline-none focus:border-gold/50";
  function patch(i: number, part: Partial<TimeWindowRow>) {
    onChange(rows.map((r, idx) => (idx === i ? { ...r, ...part } : r)));
  }
  return (
    <div>
      {heading && <span className={labelCls}>Vary by time of day? (optional — price and/or length)</span>}
      <p className={cn("text-[11px] text-muted", heading && "mt-0.5")}>
        e.g. after 9 PM {vocab.serviceNounPlural} run $60 and take 20 min. Pick the days it repeats on
        (or leave them all off for every day), on top of any per-day settings.
        Leave a field blank to keep the usual{" "}
        {basePrice.trim() ? `$${basePrice}` : "price"} / {baseDuration || "?"} min.
      </p>
      <div className="mt-2 flex flex-col gap-2">
        {rows.map((r, i) => (
          <div
            key={i}
            // Bordered: a row now carries times, days and a toggle, so without a
            // box two windows read as one long row of controls.
            //
            // FOUR columns, not five. Remove used to sit in a fifth `auto`
            // column, which cost it a whole orphan row on a phone (two columns:
            // times, then price/minutes, then Remove alone in a half-width
            // cell) and squeezed it off the edge at `sm`. It now lives on the
            // "Repeat on" line below, where there is always room for it.
            className="grid grid-cols-2 items-center gap-2 rounded-xl border border-subtle p-2.5 sm:grid-cols-[1fr_1fr_96px_96px]"
          >
            <TimeSelect
              value={r.start}
              onChange={(v) => patch(i, { start: v })}
              className={select}
              aria-label={`Window ${i + 1} start time`}
            />
            <TimeSelect
              value={r.end}
              onChange={(v) => patch(i, { end: v })}
              className={select}
              allowMidnightEnd
              aria-label={`Window ${i + 1} end time`}
            />
            <MoneyField
              label={`Window ${i + 1} price`}
              srOnlyLabel
              value={r.price}
              onChange={(v) => patch(i, { price: v })}
              placeholder={basePrice.trim() ? basePrice : "base"}
              inputClassName="rounded-lg py-1.5"
            />
            <MinutesField
              label={`Window ${i + 1} length`}
              srOnlyLabel
              value={r.durationMin}
              onChange={(v) => patch(i, { durationMin: v })}
              min={MIN_SERVICE_MINUTES}
              placeholder={`${baseDuration || "?"}`}
              inputClassName="rounded-lg py-1.5"
            />
            {/* Repeat-days, the open-hours opt-in and Remove span the whole row. */}
            <div className="col-span-2 -mt-0.5 flex flex-col gap-2 sm:col-span-4">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-muted">Repeat on</span>
                {WEEKDAYS.map((label, day) => {
                  const on = r.days.includes(day);
                  return (
                    <button
                      key={day}
                      type="button"
                      aria-pressed={on}
                      aria-label={`${label} — window ${i + 1}`}
                      onClick={() =>
                        patch(i, {
                          days: on
                            ? r.days.filter((d) => d !== day)
                            : [...r.days, day].sort((a, b) => a - b),
                        })
                      }
                      className={cn(
                        "rounded-md border px-2 py-0.5 text-[11px] transition-colors",
                        on
                          ? "border-gold/60 bg-gold/15 text-gold"
                          : "border-subtle text-muted hover:text-offwhite",
                      )}
                    >
                      {label}
                    </button>
                  );
                })}
                <span className="text-[11px] text-muted/70">
                  {r.days.length === 0 ? "every day" : ""}
                </span>
                {/* ml-auto parks Remove at the right of whatever line it lands
                    on. The row wraps, so it can never be pushed off-screen the
                    way a fixed grid column could - on a narrow phone it simply
                    drops under the day chips. */}
                <button
                  type="button"
                  onClick={() => onChange(rows.filter((_, idx) => idx !== i))}
                  className="ml-auto rounded-lg border border-subtle px-2.5 py-1 text-[11px] text-danger-soft transition-colors hover:border-danger-soft/50"
                  aria-label={`Remove time window ${i + 1}`}
                >
                  Remove
                </button>
              </div>

              {/* The ONE control that adds bookable time. Everything else here
                  only narrows, so a barber who closes at 3 on Sundays had no way
                  to say "but 9-11pm is fine" — the window priced hours that were
                  never offered. */}
              <label className="flex cursor-pointer items-start gap-2 text-[11px] text-muted">
                <input
                  type="checkbox"
                  checked={r.opensHours}
                  onChange={(e) => patch(i, { opensHours: e.target.checked })}
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-gold"
                />
                <span>
                  Also <span className="text-offwhite">open these times</span> for
                  booking, even outside my regular hours
                  {r.opensHours && (
                    <span className="mt-0.5 block text-muted/70">
                      Adds {fmtClock(hhmmToMin(r.start))}–{fmtClock(hhmmToMin(r.end))}{" "}
                      {r.days.length === 0
                        ? "every day"
                        : `on ${r.days.map((d) => WEEKDAYS[d]).join(", ")}`}
                      . Breaks, time off and existing bookings still apply.
                    </span>
                  )}
                </span>
              </label>
            </div>
          </div>
        ))}
      </div>
      <button
        type="button"
        onClick={() => onChange([...rows, { ...DEFAULT_TIME_WINDOW }])}
        className="mt-2 rounded-md border border-subtle px-3 py-1 text-xs text-muted transition-colors hover:border-gold/50 hover:text-gold"
      >
        + Add time window
      </button>
    </div>
  );
}
