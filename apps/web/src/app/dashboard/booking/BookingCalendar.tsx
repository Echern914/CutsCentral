"use client";

// TouchEvent is aliased because the DOM global of the same name is NOT the
// React synthetic one, and the `React.` namespace is off-limits in this repo
// (two @types/react copies resolve, so React.X picks the wrong one).
import { cap, useVocab } from "@/components/VocabProvider";
import type { BusinessVocabulary } from "@chairback/config/businessTypes";
import {
  type ReactNode,
  type TouchEvent as ReactTouchEvent,
  createContext,
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Card } from "@/components/ui/Card";
import { Segmented } from "@/components/ui/Segmented";
import { fadeUp, staggerContainer } from "@/components/motion/variants";
import { cn } from "@/lib/cn";
import { fmtDuration } from "@/lib/duration";
import {
  BTN_BASE,
  NAME_WRAP_CLS,
  appointmentStatusPill,
} from "../_components/appointmentCardStyles";
import { resolveServiceColor } from "@chairback/config/serviceColor";
import {
  appointmentEnded,
  CANCEL_PAST_END_COPY,
  describeNoShowChargeResult,
} from "@chairback/config/shopPolicy";
import { zonedWallTimeToUtc } from "@chairback/config/time";
import {
  earliestWalkInBackdate,
  WALK_IN_BACKDATE_MAX_DAYS,
  walkInBackdateRefusal,
} from "@chairback/config/walkInBackdate";
import type {
  AddOnRow,
  AgendaCategory,
  AgendaResponse,
  AgendaRow,
  ServiceRow,
  StaffRow,
  WaitlistRow,
} from "./page";
import {
  applyRewardAction,
  approveAppointmentAction,
  cancelAppointmentAction,
  cancelSeriesAction,
  completeAppointmentAction,
  declineAppointmentAction,
  dismissAppointmentAction,
  getAgendaAction,
  getAppointmentDetailAction,
  getWaitlistAction,
  markArrivedAction,
  noShowAppointmentAction,
  nudgeAppointmentAction,
  recordWalkInAction,
  restoreAppointmentAction,
} from "./actions";
import { agendaWindowOf, mergeAgendaWindow } from "./agendaMerge";
import { swipeIntent, swipeStartAllowed } from "./daySwipe";
import { dayTotals, type DayTotals } from "./dayTotals";
import { nowAnchorHour } from "./nowAnchor";
import { clockLabel, firstOpenMinute, type BusySpan } from "./dayGaps";
import { AppointmentForm, type RebookFrom } from "./AppointmentForm";
import { REBOOK_EVENT } from "./rebookEvent";
import {
  WAITLIST_BOOK_EVENT,
  type WaitlistBookDetail,
} from "./WaitlistBoard";
import { AppointmentSheet, type SheetView } from "./AppointmentSheet";
import { WeekView } from "./WeekView";
import { weekRangeLabel } from "./weekLayout";
import { SpecialChip } from "../_components/SpecialChip";
import { chairNameFor, onChair, tellableChairs } from "../_components/chairView";
import { ChairFilter } from "./ChairFilter";
import { offerUndo, useUndoOffer, withdrawUndo } from "./undoCancel";
import { BlockOffForm } from "./BlockOffForm";
import { BlockEditSheet, BlockMenu } from "./BlockEditSheet";
import { spreadAcrossDays } from "./blockDays";
import { TierOpeningForm } from "./TierOpeningForm";
import type { StoredDateHours } from "@chairback/config/servicePricing";
import { changedDays, changeHours, changesOn, type DayChange } from "./dayChanges";
import { DayChangeBars, DayChangeSheet } from "./DayChangeSheet";
import { ServiceDatesSheet, type DatesStart } from "./ServiceDatesSheet";
import { useRouter } from "next/navigation";

type Toast = (msg: string, kind?: "success" | "error") => void;

/**
 * The barber's schedule, in two views he switches between.
 *
 * MONTH is the overview: each day a cell, tapping one drops down that day's
 * hour-by-hour planner inline (every working hour shown, empty hours as open
 * gaps), with the haircut type on each booking.
 *
 * DAY is the same planner given the whole card, paged one day at a time. It
 * exists because the month grid answers "how does the month look" while the
 * barber standing at the chair is asking "what's my day" - and getting that
 * out of the month view costs a tap on the right cell, with the planner then
 * squeezed under six rows of grid.
 *
 * Both render the SAME `DayPlanner`, so a row action, the gauge and the
 * category chips behave identically in either. The views share `selectedDay`
 * too: switch to Day and you land on the day you were looking at; switch back
 * and that day is the one selected.
 *
 * Data: the current month is loaded server-side on first paint; paging to
 * another month refetches via getAgendaAction. Everything is bucketed and
 * formatted in the SHOP's timezone (a "day"/"hour" = the barber's local one).
 * Native ("appointment") rows can be marked done / no-show / canceled here;
 * synced ("visit") rows (Acuity/Square) are read-only.
 */

const WEEKDAY_LABELS = ["S", "M", "T", "W", "T", "F", "S"];

/** Why a restore was refused, in words a barber can act on. */
const UNDO_FAILURES: Record<string, string> = {
  slot_taken: "That time was taken while this was on screen — book it again to keep it.",
  too_late: "Too long ago to undo — book it again.",
  not_restorable: "Already refunded or checked out, so book it again instead.",
  not_canceled: "That booking isn't cancelled.",
  slot_unavailable_external: "The connected calendar won't hold that time.",
};

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * True once the instant `at` has come, flipping itself at that moment rather
 * than on whatever re-render happens next.
 */
function useHasPassed(at: number): boolean {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const remaining = at - Date.now();
    if (!Number.isFinite(remaining) || remaining <= 0) return;
    // Capped: setTimeout fires at once past ~24.8 days. A capped timer just
    // re-arms itself on the re-render it causes.
    const t = setTimeout(() => setTick((n) => n + 1), Math.min(remaining, DAY_MS));
    return () => clearTimeout(t);
  }, [at, tick]);
  return Number.isFinite(at) && at <= Date.now();
}

/**
 * True while `until` is in the future, flipping itself false when it passes.
 *
 * Nothing else re-renders this card once the cancel settles, so without the
 * timer the Undo button would sit there looking live long after the server had
 * stopped accepting it.
 */
function useUndoWindow(until: number | null): boolean {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (until === null) return;
    const remaining = until - Date.now();
    if (remaining <= 0) return;
    const t = setTimeout(() => setNow(Date.now()), remaining);
    return () => clearTimeout(t);
  }, [until]);
  return until !== null && until > now;
}

/**
 * Spoken label for a week-strip cell ("Wednesday, Aug 26"). Built from a LOCAL
 * noon Date like every other key formatter here, so there is no zone conversion
 * in either direction - the key already IS a shop wall-clock day.
 */
const WEEKDAY_FULL_FMT = new Intl.DateTimeFormat("en-US", {
  weekday: "long",
  month: "short",
  day: "numeric",
});
const VIEWS = [
  { key: "month", label: "Month" },
  { key: "week", label: "Week" },
  { key: "day", label: "Day" },
] as const;
type CalendarView = (typeof VIEWS)[number]["key"];
/** Where Week is offered: seven columns of names do not fit a phone. */
const WEEK_QUERY = "(min-width: 1024px)";
const VIEWS_NARROW = VIEWS.filter((v) => v.key !== "week");
/**
 * Where a phone's top bar ends: the dashboard header is `h-14` below `sm`. The
 * pinned weeks (DayHeader, and the month view's below) are `top-14` to match.
 */
const PHONE_TOP_BAR_PX = 56;
/** About how tall a pinned week strip is (a 44px row and its padding). */
const PINNED_WEEK_PX = 60;

/**
 * Whether the week fits this window, followed live (a window dragged
 * narrower falls back to Day). null until measured after mount, so a week
 * link never flashes the day planner - and its scroll to now - first.
 */
function useWeekFits(): boolean | null {
  const [fits, setFits] = useState<boolean | null>(null);
  useEffect(() => {
    const mq = typeof window.matchMedia === "function" ? window.matchMedia(WEEK_QUERY) : null;
    if (!mq) {
      setFits(false);
      return;
    }
    const read = () => setFits(mq.matches);
    read();
    mq.addEventListener?.("change", read);
    return () => mq.removeEventListener?.("change", read);
  }, []);
  return fits;
}
// Default planner window (barber's local hours). Runs to midnight because some
// barbers cut late into the night; the window auto-widens earlier/later to fit
// any booking outside it (e.g. a 6am or 1am appointment).
const DEFAULT_START_HOUR = 8;
const DEFAULT_END_HOUR = 23; // 11 PM row shown; midnight+ bookings widen it further
/**
 * How long the month view takes to open a day's planner under the grid. Shared
 * with the scroll to "now", which has to wait it out: a row measured while the
 * planner is still growing - or while the day it replaces is still closing
 * above it - scrolls to where the row WAS, not to where it lands.
 */
const PLANNER_OPEN_MS = 200;

export function BookingCalendar({
  initial,
  initialWaitlist,
  onOpenWaitlist,
  isNative,
  staff,
  services,
  addOns = [],
  toast,
  openAppointmentId,
  openDay,
  openView,
  defaultView,
  tierOpenings = false,
  pendingWaitlistBooking = null,
  onPendingWaitlistBookingTaken,
  acuityConnected = false,
  offersEnabled = false,
}: {
  initial: AgendaResponse;
  initialWaitlist: WaitlistRow[];
  /** Switch the page to the Waitlist tab (the summary panel's only action). */
  onOpenWaitlist: () => void;
  /** Native booking = the barber can add appointments + block off time here. */
  isNative: boolean;
  /** Acuity is connected: Block off time says the block is not copied there. */
  acuityConnected?: boolean;
  staff: StaffRow[];
  services: ServiceRow[];
  /** The shop's add-ons, offered in New appointment once a service is picked. */
  addOns?: AddOnRow[];
  toast: Toast;
  /**
   * A booking to open on arrival (?appointment=<id>) - where every barber
   * alert now points. Without it the alert landed on the month grid and acting
   * on it meant finding the row and opening it, three or four taps in.
   */
  openAppointmentId?: string;
  /**
   * That booking's shop-local day (YYYY-MM-DD), from the same link. The
   * calendar opens on it - and loads its month - so a booking made for next
   * month still opens (a barber: "take me directly to that day and time's
   * appointment"). Anything that isn't a date is ignored.
   */
  openDay?: string;
  /** Open on this view (the address remembers the one chosen, below). */
  openView?: CalendarView;
  /**
   * The view when nobody has chosen one: "week" on a computer (the page's
   * guess from the request), so the desk opens on the week the website shows.
   * Absent = the Month, as before.
   */
  defaultView?: "week" | "month";
  /**
   * A waitlist "Book appointment" tapped on the WAITLIST TAB, where this
   * calendar is not mounted and so could not hear the event. BookingManager
   * catches it, switches here, and hands the entry over; the form opens on
   * mount exactly as if the event had arrived. Cleared via the callback so a
   * later remount never re-opens it.
   */
  pendingWaitlistBooking?: WaitlistBookDetail | null;
  onPendingWaitlistBookingTaken?: () => void;
  /** Rewards are on, so there are tiers to hold an opening for. */
  tierOpenings?: boolean;
  /** Offers & codes is on for this shop: the booking form takes a code. */
  offersEnabled?: boolean;
}) {
  const tz = initial.timezone;
  const router = useRouter();
  // Which sheet is open, and the ISO instant / day it targets.
  const [addAt, setAddAt] = useState<string | null>(null);
  // Whether `addAt` is an hour he TAPPED on the day (the time he means), or the
  // "+ New appointment" button's default start.
  const [addTapped, setAddTapped] = useState(false);
  // ---- Whose calendar ----
  // null = everyone. Held HERE, above the three views, so it survives paging
  // days and switching Day / Week / Month: an owner looking at one person's
  // week should not have to pick them again on every day. A one-person shop
  // has nobody to tell apart (tellableChairs), so nothing below ever shows.
  const [chairFilter, setChairFilter] = useState<string | null>(null);
  const chairs = useMemo(() => tellableChairs(staff), [staff]);
  // A filter naming someone who has since left falls back to everyone, rather
  // than an empty calendar with no chip lit to explain it.
  const chair = chairs.find((c) => c.id === chairFilter) ?? null;
  const chairId = chair?.id ?? null;
  // "Book appointment" tapped on the waitlist board: the board dispatches the
  // entry, the calendar opens the SAME create form it uses everywhere else,
  // prefilled. Keeps one booking flow in the app rather than two.
  const [waitlistBooking, setWaitlistBooking] = useState<WaitlistBookDetail | null>(
    pendingWaitlistBooking,
  );
  // Handed over from the Waitlist tab: open it, then tell the manager it's taken.
  useEffect(() => {
    if (!pendingWaitlistBooking) return;
    setWaitlistBooking(pendingWaitlistBooking);
    onPendingWaitlistBookingTaken?.();
  }, [pendingWaitlistBooking, onPendingWaitlistBookingTaken]);
  const [blockDay, setBlockDay] = useState<{ dayKey: string; hour: number } | null>(null);
  // "Offer to a tier" - the shop-tz day it opened on.
  const [tierDay, setTierDay] = useState<string | null>(null);

  // Live count for the waitlist shortcut. Seeded from the server prop so the
  // badge is right on the first frame, then reconciled against the API's own
  // per-status tally - which is computed with no status filter, so it counts
  // WAITING only and can never drift as the board's filters change.
  const [waitingCount, setWaitingCount] = useState(
    () => initialWaitlist.filter((w) => w.status === "WAITING").length,
  );

  const refreshWaitingCount = useCallback(() => {
    // limit:1 - the rows are thrown away; only `counts` is wanted.
    void getWaitlistAction({ status: "WAITING", limit: 1 }).then((res) => {
      if (res.ok) setWaitingCount(res.counts.WAITING);
    });
  }, []);

  // ---- Shop-tz formatters (a day/hour always means the barber's local one) ----
  const partsFmt = useMemo(
    () =>
      new Intl.DateTimeFormat("en-US", {
        timeZone: tz,
        year: "numeric",
        month: "numeric",
        day: "numeric",
        hour: "numeric",
        minute: "numeric",
        hour12: false,
      }),
    [tz],
  );
  const monthTitleFmt = useMemo(
    () => new Intl.DateTimeFormat("en-US", { timeZone: tz, month: "long", year: "numeric" }),
    [tz],
  );
  const dayTitleFmt = useMemo(
    () =>
      new Intl.DateTimeFormat("en-US", {
        timeZone: tz,
        weekday: "long",
        month: "short",
        day: "numeric",
      }),
    [tz],
  );
  const timeFmt = useMemo(
    () =>
      new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }),
    [tz],
  );

  /** {year, month(1-12), day(1-31), hour(0-23), min(0-59)} of an ISO instant, in shop tz. */
  const shopParts = (iso: string) => {
    const p = partsFmt.formatToParts(new Date(iso));
    const get = (t: string) => Number(p.find((x) => x.type === t)?.value);
    // Intl with hour12:false can report midnight as "24" - normalize to 0.
    return { y: get("year"), m: get("month"), d: get("day"), h: get("hour") % 24, min: get("minute") };
  };
  const dayKeyOf = (iso: string) => {
    const { y, m, d } = shopParts(iso);
    return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  };
  // "Today" in shop tz (as a YYYY-MM-DD key + the y/m for the initial month).
  const todayParts = shopParts(new Date().toISOString());
  const todayKey = `${todayParts.y}-${String(todayParts.m).padStart(2, "0")}-${String(
    todayParts.d,
  ).padStart(2, "0")}`;

  // ---- Loaded agenda (starts server-provided, replaced when paging months) ----
  const [agenda, setAgenda] = useState<AgendaRow[]>(initial.agenda);
  // Day-gauge buckets (service groups + ungrouped services, with their targets).
  // Refreshed alongside the agenda so editing a target in another tab shows up
  // on the next poll rather than needing a reload.
  const [categories, setCategories] = useState<AgendaCategory[]>(
    initial.categories ?? [],
  );
  const [pendingMonth, startMonthLoad] = useTransition();
  // Which months we've already fetched, so re-visiting one doesn't refetch.
  const [loadedMonths, setLoadedMonths] = useState<Set<string>>(
    () => new Set([`${todayParts.y}-${todayParts.m}`]),
  );

  // Bucket every loaded row by its shop-tz day. A block that runs past
  // midnight lands on EVERY day it covers, clipped to each (blockDays.ts) -
  // otherwise a multi-day block showed on its first day only.
  const byDayAll = useMemo(() => {
    const map = new Map<string, AgendaRow[]>();
    for (const whole of agenda) {
      for (const row of spreadAcrossDays(whole, tz)) {
        const key = dayKeyOf(row.start);
        const list = map.get(key) ?? [];
        list.push(row);
        map.set(key, list);
      }
    }
    for (const list of map.values()) list.sort((a, b) => a.start.localeCompare(b.start));
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agenda, tz]);
  // 🔴 ONE PLACE the filter is applied. Every view below reads `byDay`, so the
  // month's counts, the week strip, the day's total and the planner all
  // describe the same person. Filtering in one view only would leave a "12
  // booked" heading over a list of four.
  const byDay = useMemo(() => {
    if (!chairId) return byDayAll;
    const map = new Map<string, AgendaRow[]>();
    for (const [key, list] of byDayAll) {
      const kept = list.filter((r) => onChair(r, chairId));
      if (kept.length > 0) map.set(key, kept);
    }
    return map;
  }, [byDayAll, chairId]);
  // The planner's own idea of who works here: one person while filtered, so
  // its open time, its blocked hours and the walk-in bar are theirs alone.
  const plannerStaff = useMemo(() => (chair ? [chair] : staff), [chair, staff]);
  // The day's targets ("12 / 16 slots") are the whole shop's. Against one
  // person's bookings they would read as that person falling short.
  const plannerCategories = useMemo(
    () => (chair ? categories.map((c) => ({ ...c, target: null })) : categories),
    [chair, categories],
  );
  // Names go on the cards only while everyone is shown: filtered, every card
  // is the same person and the chip above already says who.
  const cardChairs = chair ? NO_CHAIRS : chairs;

  // ---- Visible month + selected day ----
  // A notification's link names the day to open on; otherwise today.
  const linkedDay = openDay && /^\d{4}-\d{2}-\d{2}$/.test(openDay) ? openDay : null;
  const [viewYear, setViewYear] = useState(linkedDay ? Number(linkedDay.slice(0, 4)) : todayParts.y);
  const [viewMonth, setViewMonth] = useState(linkedDay ? Number(linkedDay.slice(5, 7)) : todayParts.m); // 1-12
  const [selectedDay, setSelectedDay] = useState<string | null>(linkedDay ?? todayKey);
  // Month overview vs one-day planner. Day view needs a day, so the switch
  // falls back to today when the month view was sitting collapsed.
  // `chosenView` is the one the barber picked (or a link named); null until then.
  const [chosenView, setView] = useState<CalendarView | null>(openView ?? null);
  const shownDay = selectedDay ?? todayKey;
  const weekFits = useWeekFits();
  // Nothing chosen: a computer opens on the Week, and a phone - or a window
  // too narrow for seven columns - on the Month. Until the window is measured
  // a computer holds the week's space (below) rather than flash the month.
  const view: CalendarView =
    chosenView ?? (defaultView === "week" && weekFits !== false ? "week" : "month");
  // Week asked for where it does not fit (a phone opening a desktop's link,
  // a window dragged narrow) shows the Day; the choice itself is kept.
  const shownView: CalendarView = view === "week" && weekFits === false ? "day" : view;

  // ---- A service's own hours on a day (the gold bar) ----
  // What a save from here answered, laid over the services the page was
  // given, so the bar is right the moment the sheet says "saved" and not a
  // page refetch later. New services from the page are the truth: they
  // clear it.
  const [savedDates, setSavedDates] = useState<
    Record<string, { dateHours: StoredDateHours; dateOverrides?: Record<string, number> }>
  >({});
  useEffect(() => setSavedDates({}), [services]);
  const liveServices = useMemo(
    () =>
      services.map((s) => {
        const now = savedDates[s.id];
        if (!now) return s;
        return { ...s, dateHours: now.dateHours, ...(now.dateOverrides ? { dateOverrides: now.dateOverrides } : {}) };
      }),
    [services, savedDates],
  );
  const changedDayKeys = useMemo(
    () => (isNative ? changedDays(liveServices, todayKey) : new Set<string>()),
    [isNative, liveServices, todayKey],
  );
  const dayChanges = useCallback(
    (dayKey: string) => (isNative ? changesOn(liveServices, dayKey, todayKey) : []),
    [isNative, liveServices, todayKey],
  );
  // The change whose sheet is open, as it stood when its bar was tapped.
  const [openChange, setOpenChange] = useState<DayChange | null>(null);
  // A service's dates sheet, opened from that sheet on a change.
  const [datesFor, setDatesFor] = useState<{ serviceId: string; startOn: DatesStart } | null>(null);
  const datesService = datesFor ? liveServices.find((s) => s.id === datesFor.serviceId) : undefined;
  const onDatesSaved = useCallback(
    (serviceId: string, dateHours: StoredDateHours, dateOverrides?: Record<string, number>) => {
      setSavedDates((cur) => ({
        ...cur,
        [serviceId]: { dateHours, dateOverrides: dateOverrides ?? cur[serviceId]?.dateOverrides },
      }));
      // The Services tab and the booking form read the same services.
      router.refresh();
    },
    [router],
  );
  // Stable: the sheet re-runs its focus effect when onClose changes.
  const closeChange = useCallback(() => setOpenChange(null), []);
  const closeDatesFor = useCallback(() => setDatesFor(null), []);

  /**
   * NEWEST ANSWER WINS, per window of days. Swiping back and forth over a
   * month's edge can ask for the same month twice, and a poll can overlap a
   * load; whichever was ASKED last is the truth. Without this, a slower older
   * answer landing second rolled the days back - retracting a booking made in
   * between - until the next poll.
   */
  const windowSeq = useRef(new Map<string, number>());
  const askFor = (from: string, to: string): (() => boolean) => {
    const key = `${from}|${to}`;
    const n = (windowSeq.current.get(key) ?? 0) + 1;
    windowSeq.current.set(key, n);
    return () => windowSeq.current.get(key) === n;
  };

  // Fetch a month's data on demand (paged to a month we haven't loaded yet).
  function ensureMonthLoaded(year: number, month1to12: number) {
    const tag = `${year}-${month1to12}`;
    if (loadedMonths.has(tag)) return;
    const start = new Date(year, month1to12 - 1, 1);
    const end = new Date(year, month1to12, 0);
    const from = new Date(start.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const to = new Date(end.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const stillLatest = askFor(from, to);
    startMonthLoad(async () => {
      const res = await getAgendaAction(from, to);
      if (!stillLatest()) return;
      if (!res.ok || !res.data) {
        toast("Couldn't load that month", "error");
        return;
      }
      // Reconcile the fetched window (padding weeks overlap months, so this
      // both de-dupes by id and refreshes rows the previous month already had).
      const win = agendaWindowOf(res.data, from, to);
      setAgenda((prev) => mergeAgendaWindow(prev, res.data!.agenda, win));
      if (res.data.categories) setCategories(res.data.categories);
      setLoadedMonths((prev) => new Set(prev).add(tag));
    });
  }

  // Refetch the visible month and REPLACE loaded rows by id (the merge in
  // ensureMonthLoaded only de-dupes - it would never refresh a stale row).
  // Used by the poll below and fired immediately after a row action.
  // The waitlist board lives in another tab; a window event is the lightest
  // hand-off that keeps ONE booking flow in the app.
  useEffect(() => {
    const onBook = (e: Event) =>
      setWaitlistBooking((e as CustomEvent<WaitlistBookDetail>).detail);
    window.addEventListener(WAITLIST_BOOK_EVENT, onBook);
    return () => window.removeEventListener(WAITLIST_BOOK_EVENT, onBook);
  }, []);

  // "Book again" from an appointment's Full details (rebookEvent.ts): the same
  // one booking form, started with that client's next visit.
  const [rebookFrom, setRebookFrom] = useState<RebookFrom | null>(null);
  useEffect(() => {
    const onRebook = (e: Event) => setRebookFrom((e as CustomEvent<RebookFrom>).detail);
    window.addEventListener(REBOOK_EVENT, onRebook);
    return () => window.removeEventListener(REBOOK_EVENT, onRebook);
  }, []);

  const refreshAgenda = useCallback(() => {
    // A cancelled or declined booking can free a slot the waitlist wants, so
    // the badge moves with the agenda rather than lagging a poll behind it.
    refreshWaitingCount();
    const start = new Date(viewYear, viewMonth - 1, 1);
    const end = new Date(viewYear, viewMonth, 0);
    const from = new Date(start.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const to = new Date(end.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const stillLatest = askFor(from, to);
    void getAgendaAction(from, to).then((res) => {
      if (!stillLatest() || !res.ok || !res.data) return;
      if (res.data.categories) setCategories(res.data.categories);
      const win = agendaWindowOf(res.data, from, to);
      setAgenda((prev) => mergeAgendaWindow(prev, res.data!.agenda, win));
    });
  }, [viewYear, viewMonth, refreshWaitingCount]);

  // After Book again jumps to the new booking's day, refetch the month now on
  // screen - possibly not the one the form was opened from, and possibly one
  // loaded earlier that nothing else would refetch. Run as an effect so it
  // sees the month AFTER the jump; the sheet opens once the row is in.
  const [refetchAfterRebook, setRefetchAfterRebook] = useState(false);
  useEffect(() => {
    if (!refetchAfterRebook) return;
    setRefetchAfterRebook(false);
    refreshAgenda();
  }, [refetchAfterRebook, refreshAgenda]);

  /**
   * Adopt a server re-render.
   *
   * `agenda` is seeded from `initial.agenda` ONCE, so before this every
   * `router.refresh()` was thrown away: the server recomputed the whole page,
   * handed down fresh rows, and the calendar kept showing the old ones until
   * the 20-second poll happened to fire. That is why a block-off, a new
   * appointment or a cancel looked like it hadn't worked for ~10 seconds on
   * average - the toast said one thing and the calendar said another.
   *
   * Reconciled through the same window merge rather than replacing state
   * outright: `initial` only covers the CURRENT month, and blowing away the
   * other months the barber has paged to would leave them blank forever
   * (`loadedMonths` already counts them as loaded, so nothing would refetch).
   */
  useEffect(() => {
    setAgenda((prev) => mergeAgendaWindow(prev, initial.agenda, agendaWindowOf(initial)));
    if (initial.categories) setCategories(initial.categories);
  }, [initial]);

  // The waitlist board lives on another tab, and this component unmounts while
  // that tab is open - so mounting IS the moment to re-read a count the board
  // may have changed (added, contacted, booked or removed someone).
  useEffect(() => {
    refreshWaitingCount();
  }, [refreshWaitingCount]);

  // Live check-in updates: a light poll while the tab is showing. This is what
  // flips the Booked -> En route -> Arrived pill without a manual refresh when
  // a client taps "On my way".
  useEffect(() => {
    let catchUp: ReturnType<typeof setInterval> | null = null;
    const tick = () => {
      refreshAgenda();
      // Entries expire on a server cron - nothing client-side would ever tell
      // us, so the poll is the only thing that retires a stale badge.
      refreshWaitingCount();
    };
    const iv = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      // Not under an open dialog. An appointment's sheet lives inside its
      // card, and a refresh that moves the booking to another hour remounts
      // the card and closes the sheet - with whatever it was showing (a save's
      // result, a repeat's per-date outcome). The skipped tick is owed, and
      // paid the moment the last dialog closes rather than up to 20 s later.
      // Nothing is decided from the picture behind a dialog: every booking,
      // edit and move is checked by the server when it is saved.
      if (document.querySelector('[role="dialog"]')) {
        catchUp ??= setInterval(() => {
          if (document.querySelector('[role="dialog"]')) return;
          if (catchUp) clearInterval(catchUp);
          catchUp = null;
          tick();
        }, 500);
        return;
      }
      tick();
    }, 20_000);
    return () => {
      clearInterval(iv);
      if (catchUp) clearInterval(catchUp);
    };
  }, [refreshAgenda, refreshWaitingCount]);

  function gotoMonth(delta: number) {
    let y = viewYear;
    let m = viewMonth + delta;
    if (m < 1) {
      m = 12;
      y -= 1;
    } else if (m > 12) {
      m = 1;
      y += 1;
    }
    setViewYear(y);
    setViewMonth(m);
    setSelectedDay(null); // collapse the day panel when switching months
    ensureMonthLoaded(y, m);
  }

  /**
   * Move the day view by N days. Paging off the end of a month has to bring
   * `viewYear`/`viewMonth` with it: they're what `refreshAgenda` and the poll
   * fetch, so leaving them behind would show Sep 1 while quietly polling
   * August - and the new day's rows would never arrive.
   */
  function gotoDay(delta: number) {
    gotoDayKey(shiftDayKey(shownDay, delta));
  }

  /** Jump straight to a day (the week strip taps this; gotoDay routes through it). */
  function gotoDayKey(next: string) {
    const [y, m] = next.split("-").map(Number);
    setSelectedDay(next);
    if (y !== viewYear || m !== viewMonth) {
      setViewYear(y!);
      setViewMonth(m!);
      ensureMonthLoaded(y!, m!);
    }
  }

  /** Jump both views back to today (the day view's "you've paged away" escape). */
  function gotoToday() {
    setSelectedDay(todayKey);
    if (todayParts.y !== viewYear || todayParts.m !== viewMonth) {
      setViewYear(todayParts.y);
      setViewMonth(todayParts.m);
      ensureMonthLoaded(todayParts.y, todayParts.m);
    }
  }

  /**
   * Switching views keeps the day you were on. Month -> Day opens the selected
   * day (or today); Day -> Month pages the grid to that day's month so the cell
   * you were just looking at is on screen and selected, rather than dumping you
   * back on whatever month you started from.
   */
  function switchView(next: CalendarView) {
    setView(next);
    // The week shown is the one holding the day you were on.
    if (next === "day" || next === "week") {
      setSelectedDay(shownDay);
      const [y, m] = shownDay.split("-").map(Number);
      if (y !== viewYear || m !== viewMonth) {
        setViewYear(y!);
        setViewMonth(m!);
        ensureMonthLoaded(y!, m!);
      }
    }
  }

  // ---- Build the month grid (weeks of 7, Sun-first, incl. leading/trailing) --
  const weeks = useMemo(
    () => buildMonthGrid(viewYear, viewMonth),
    [viewYear, viewMonth],
  );

  // A representative title-date for the month header (noon avoids DST edges).
  const monthTitle = monthTitleFmt.format(new Date(viewYear, viewMonth - 1, 15, 12));

  const selectedRows = selectedDay ? byDay.get(selectedDay) ?? [] : [];
  const isDayView = shownView === "day";
  const isWeekView = shownView === "week";
  // The day view's own rows/title, independent of whether a month cell is
  // selected - `shownDay` always names a day.
  const shownDayRows = byDay.get(shownDay) ?? [];
  const dayTitle = labelFromKey(shownDay, dayTitleFmt);
  // Same computation the footer inside DayPlanner uses, so the pinned headline
  // and the detail below it can never quote different numbers for one day.
  const shownDayTotals = useMemo(() => dayTotals(shownDayRows), [shownDayRows]);

  /**
   * The Sun-Sat week `shownDay` sits in, each day with its booking count.
   *
   * Counted the same way the day gauge counts (`countByCategory`): blocked time
   * isn't a booking and a cancellation isn't one either, so neither inflates the
   * number the barber is reading to decide where the room is.
   *
   * Every day in this strip is guaranteed to have its rows loaded: each month
   * fetch pads by ±7 days, and a week never reaches further than 6 days from
   * the day it contains — so an end-of-month week can't show a phantom 0.
   */
  const weekDays = useMemo(() => {
    const sunday = shiftDayKey(shownDay, -weekdayOfKey(shownDay));
    return Array.from({ length: 7 }, (_, i) => {
      const key = shiftDayKey(sunday, i);
      const rows = byDay.get(key) ?? [];
      let count = 0;
      for (const r of rows) {
        if (r.source === "block" || r.status === "canceled") continue;
        count++;
      }
      return { key, count, day: Number(key.slice(8)) };
    });
  }, [shownDay, byDay]);

  // Swipe between days. `touchAction: pan-y` on the container tells the browser
  // we handle horizontal ourselves, which stops the day flipping AND the page
  // scrolling on one diagonal drag. Where a touch may START is swipeStartAllowed's
  // call (daySwipe.ts) - most importantly, never inside an appointment's sheet.
  // A swipe only ever changes which day is SHOWN; it writes nothing.
  const swipeStart = useRef<{ x: number; y: number } | null>(null);
  const swipeHandlersFor = (move: (delta: -1 | 1) => void) => ({
    onTouchStart: (e: ReactTouchEvent<HTMLDivElement>) => {
      const t = e.touches[0];
      swipeStart.current =
        e.touches.length === 1 &&
        t &&
        swipeStartAllowed(e.target, e.currentTarget, t.clientX, window.innerWidth)
          ? { x: t.clientX, y: t.clientY }
          : null;
    },
    onTouchEnd: (e: ReactTouchEvent<HTMLDivElement>) => {
      const start = swipeStart.current;
      swipeStart.current = null;
      const t = e.changedTouches[0];
      if (!start || !t) return;
      const intent = swipeIntent(t.clientX - start.x, t.clientY - start.y);
      if (intent) move(intent === "prev" ? -1 : 1);
    },
    // The system took the gesture (iOS back-swipe, a scroll it claimed): the
    // drag is not ours to finish.
    onTouchCancel: () => {
      swipeStart.current = null;
    },
  });
  const daySwipeHandlers = swipeHandlersFor(gotoDay);
  // The month view's open day pages the same way. Crossing into another month
  // brings the grid along (gotoDayKey), so the selected cell stays on screen.
  // 🔴 Through a ref that always holds THIS render's move: that panel is keyed
  // by day, so for its 200ms exit the old one is still on screen holding the
  // last render's handlers - a quick second swipe landing on it would page
  // from the day it was showing, not the day that is showing now.
  const plannerMove = useRef<(delta: -1 | 1) => void>(() => {});
  plannerMove.current = (delta) => {
    if (selectedDay) gotoDayKey(shiftDayKey(selectedDay, delta));
  };
  const plannerSwipeHandlers = swipeHandlersFor((delta) => plannerMove.current(delta));

  /**
   * A TAPPED DAY GLIDES INTO VIEW. On a phone the month grid fills the
   * screen, so tapping a day changed a panel nobody could see: the barber
   * tapped, then had to scroll down to find the day they just asked for.
   *
   * Only a tap on the grid glides, never a swipe on the open planner (the
   * barber is already looking at it) or a month change. Today is left to the
   * planner's own "opens at now", which lands lower, on the booking in
   * progress, and two glides at once would fight. A planner whose top is
   * already in the upper half of the screen (a tall desktop window) stays put,
   * so the grid the barber is using does not jump away from them.
   *
   * The ref is on a wrapper that outlives the keyed planner: AnimatePresence
   * keeps the closing day mounted for its exit, and a ref on the planner itself
   * would be nulled by that exit just before the glide reads it.
   */
  const plannerWrapRef = useRef<HTMLDivElement>(null);
  const glideTo = useRef<string | null>(null);
  useEffect(() => {
    if (!selectedDay || glideTo.current !== selectedDay) return;
    glideTo.current = null;
    // After the open animation, plus a few frames for the closing day to drop.
    const timer = window.setTimeout(() => {
      const el = plannerWrapRef.current;
      if (!el || el.getBoundingClientRect().top < window.innerHeight / 2) return;
      const reduced =
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
      el.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
    }, PLANNER_OPEN_MS + 100);
    return () => window.clearTimeout(timer);
  }, [selectedDay]);

  /**
   * THE OPEN DAY KEEPS ITS WEEK IN SIGHT (month view, phones). On a phone the
   * month grid fills the screen, so a barber scrolling down a busy day soon
   * has the grid - the only thing saying which day this is, and the way to the
   * next one - off the top. From that point the day's week slides in under the
   * top bar, the same strip the Day view pins, and leaves again the moment the
   * grid is back or the day has scrolled away. A computer shows both at once,
   * so the strip is phone-only (`sm:hidden`).
   */
  const monthGridRef = useRef<HTMLDivElement>(null);
  const [weekPinned, setWeekPinned] = useState(false);
  const monthDayOpen = shownView === "month" && selectedDay !== null;
  useEffect(() => {
    if (!monthDayOpen) {
      setWeekPinned(false);
      return;
    }
    let frame = 0;
    const read = () => {
      frame = 0;
      const grid = monthGridRef.current?.getBoundingClientRect();
      const wrap = plannerWrapRef.current?.getBoundingClientRect();
      setWeekPinned(
        !!grid &&
          !!wrap &&
          grid.bottom <= PHONE_TOP_BAR_PX &&
          wrap.bottom > PHONE_TOP_BAR_PX + PINNED_WEEK_PX,
      );
    };
    const onScroll = () => {
      if (!frame) frame = window.requestAnimationFrame(read);
    };
    read();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [monthDayOpen]);

  /**
   * A day picked from that pinned week opens from its top, just under the
   * strip, instead of wherever the last day had been scrolled to. Today is left
   * to the planner's own "opens at now", exactly as a tapped cell leaves it.
   */
  function pickFromPinnedWeek(key: string) {
    if (key === selectedDay) return;
    gotoDayKey(key);
    if (key === todayKey) return;
    window.setTimeout(() => {
      const el = plannerWrapRef.current;
      if (!el) return;
      const above = el.getBoundingClientRect().top - (PHONE_TOP_BAR_PX + PINNED_WEEK_PX);
      if (above < 0) window.scrollBy({ top: above });
    }, PLANNER_OPEN_MS + 100);
  }

  const navBtn =
    "rounded-lg border border-subtle px-2.5 py-1.5 text-sm text-muted transition-colors hover:text-offwhite";

  /**
   * THE DEEP-LINKED BOOKING. Consumed ONCE on arrival and then dropped from the
   * URL, so closing the sheet does not immediately reopen it and a refresh
   * hours later does not resurrect a booking the barber is done with.
   *
   * If the id is not in the loaded window there is nothing to open and the
   * calendar simply renders as usual - honest, and the alerts that link here
   * fire minutes before the booking, which is always inside it.
   */
  const [deepLinkId, setDeepLinkId] = useState<string | null>(openAppointmentId ?? null);
  /**
   * THE ADDRESS FOLLOWS THE CALENDAR. The day being looked at (and Day vs
   * Month) is written back as it changes - by swipe, arrows, week strip or a
   * tapped cell - so a refresh, or the app's pull to refresh, reopens on that
   * day instead of jumping back to today's month. Replaced, never pushed: Back
   * still leaves the calendar rather than stepping through every day seen.
   * The appointment id is still dropped on arrival, per the note above.
   */
  useEffect(() => {
    const url = new URL(window.location.href);
    url.searchParams.delete("appointment");
    // Only a CHOSEN view is written - Month included, now that a computer
    // opens on the Week - so the default never clutters the address.
    if (chosenView) url.searchParams.set("view", chosenView);
    else url.searchParams.delete("view");
    if (selectedDay && selectedDay !== todayKey) url.searchParams.set("day", selectedDay);
    else url.searchParams.delete("day");
    const next = url.pathname + url.search;
    if (next !== window.location.pathname + window.location.search) {
      window.history.replaceState(window.history.state, "", next);
    }
  }, [chosenView, selectedDay, todayKey]);
  // Opened on a linked day in another month: load that month, and the
  // booking's sheet opens as soon as its row arrives (deepLinkedRow below).
  useEffect(() => {
    if (linkedDay) ensureMonthLoaded(viewYear, viewMonth);
    // Mount only: the linked day is where the calendar STARTS.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const deepLinkedRow = deepLinkId
    ? (agenda.find((r) => r.id === deepLinkId && r.source === "appointment") ?? null)
    : null;

  // The one appointment sheet a card opened - see SheetHost. It shows the
  // booking's row as the agenda has it NOW, so a save that moves it to 3:00 PM
  // re-renders the same open sheet instead of closing it.
  const [hosted, setHosted] = useState<HostedSheet | null>(null);
  const hostedLive = hosted
    ? agenda.find((r) => r.id === hosted.row.id && r.source === hosted.row.source)
    : undefined;
  // 🔴 A save that moves the booking beyond the loaded weeks (next month, say)
  // drops its row from the agenda, and a sheet left holding the old row would
  // start its next Edit from the OLD date - one time change away from moving
  // it back. So fetch the weeks around where the booking is now; the row
  // arrives and the sheet follows it again. If it can't be found there, the
  // sheet closes, as it always did when its booking left the calendar.
  const hostedId = hosted?.row.id ?? null;
  const hostedSource = hosted?.row.source ?? null;
  const hostedGone = hosted !== null && hostedLive === undefined;
  useEffect(() => {
    if (!hostedGone || !hostedId) return;
    let alive = true;
    void (async () => {
      try {
        const found = await getAppointmentDetailAction(
          hostedId,
          hostedSource === "visit" ? "visit" : "appointment",
        );
        if (!alive) return;
        if (found.ok && found.data) {
          const at = Date.parse(found.data.startsAt);
          const from = new Date(at - 7 * 24 * 60 * 60 * 1000).toISOString();
          const to = new Date(at + 7 * 24 * 60 * 60 * 1000).toISOString();
          const res = await getAgendaAction(from, to);
          if (!alive) return;
          if (res.ok && res.data && res.data.agenda.some((r) => r.id === hostedId)) {
            const win = agendaWindowOf(res.data, from, to);
            setAgenda((prev) => mergeAgendaWindow(prev, res.data!.agenda, win));
            return;
          }
        }
      } catch {
        if (!alive) return;
      }
      setHosted(null);
    })();
    return () => {
      alive = false;
    };
  }, [hostedGone, hostedId, hostedSource]);
  const openHostedSheet = useCallback<SheetOpener>(
    (row, view, render) => setHosted({ row, view, render }),
    [],
  );

  // ---- The week view's doors into the sheets every other view opens ----
  // Hosted like a card's, so a poll that moves the booking keeps the sheet.
  const openFromWeek = (row: AgendaRow, sheetView: SheetView) =>
    openHostedSheet(row, sheetView, (v, live, close) => (
      <AppointmentSheet
        row={live}
        toast={toast}
        initialView={v}
        onClose={close}
        onChanged={refreshAgenda}
        canBookAgain={isNative}
      />
    ));
  // A block of our own opens its sheet, as its Edit does on the day; an
  // external one (Acuity) has nothing to edit here, so its day opens instead.
  const openBlockFromWeek = (row: AgendaRow, dayKey: string) => {
    if (row.syncedExternal) {
      setSelectedDay(dayKey);
      setView("day");
      return;
    }
    openHostedSheet(row, "detail", (_v, live, close) => (
      <BlockEditSheet blockId={live.id} onClose={close} onChanged={refreshAgenda} toast={toast} />
    ));
  };
  const weekTitle = weekRangeLabel(weekDays[0]!.key, weekDays[6]!.key);
  // New appointment from the week starts on today when today is in it.
  const weekAnchorDay = weekDays.some((d) => d.key === todayKey) ? todayKey : weekDays[0]!.key;

  return (
    <SheetHost.Provider value={openHostedSheet}>
    <BlockMenu.Provider value={services}>
    <div className="flex flex-col gap-4">
      {/* Waitlist dropdown sits ABOVE the calendar. */}
      <WaitlistPanel initial={initialWaitlist} onOpenTab={onOpenWaitlist} />

      <Card className="p-4 sm:p-5">
      {/* View switch. Above the pager because it changes what the pager PAGES
          (months vs days) - reading it after the arrows would be backwards. */}
      <div className="mb-3 flex items-center justify-between gap-2">
        <Segmented
          options={weekFits ? VIEWS : VIEWS_NARROW}
          value={shownView}
          onChange={switchView}
          ariaLabel="Calendar view"
        />
        {/* Only offered once it does something - on today it's a no-op button.
            Paging months clears the selected day, so the month counts too: it
            used to vanish the moment the barber paged away. */}
        {(shownDay !== todayKey || viewYear !== todayParts.y || viewMonth !== todayParts.m) && (
          <button
            type="button"
            onClick={gotoToday}
            className="rounded-md border border-subtle px-3 py-1 text-xs text-muted transition-colors duration-150 ease-out hover:border-gold/50 hover:text-gold"
          >
            Today
          </button>
        )}
      </div>

      {/* Pager: months in month view, weeks in week view, days in day view. */}
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => (isDayView ? gotoDay(-1) : isWeekView ? gotoDay(-7) : gotoMonth(-1))}
          aria-label={isDayView ? "Previous day" : isWeekView ? "Previous week" : "Previous month"}
          className={navBtn}
        >
          ‹
        </button>
        <h2 className="min-w-0 truncate text-center font-display text-lg">
          {isDayView ? dayTitle : isWeekView ? weekTitle : monthTitle}
          {pendingMonth && <span className="ml-2 text-xs text-muted">loading…</span>}
        </h2>
        <button
          type="button"
          onClick={() => (isDayView ? gotoDay(1) : isWeekView ? gotoDay(7) : gotoMonth(1))}
          aria-label={isDayView ? "Next day" : isWeekView ? "Next week" : "Next month"}
          className={navBtn}
        >
          ›
        </button>
      </div>

      <ChairFilter people={chairs} value={chairId} onChange={setChairFilter} />

      {view === "week" && weekFits === null ? (
        /* Not measured yet (the first frame after mount): hold the space
           rather than flash a day planner that then scrolls the page. */
        <div className="mt-4 min-h-[24rem]" aria-busy="true" />
      ) : isWeekView ? (
        <WeekView
          days={weekDays}
          rowsByDay={byDay}
          todayKey={todayKey}
          timeZone={tz}
          timeFmt={timeFmt}
          minuteOf={(iso) => {
            const p = shopParts(iso);
            return p.h * 60 + p.min;
          }}
          staff={staff}
          chairs={cardChairs}
          isNative={isNative}
          onOpen={openFromWeek}
          onOpenBlock={openBlockFromWeek}
          onOpenDay={(key) => {
            gotoDayKey(key);
            setView("day");
          }}
          onAddAt={
            isNative
              ? (key, hour, minute) => {
                  setAddAt(isoForDayHour(key, hour, tz, minute));
                  setAddTapped(true);
                }
              : undefined
          }
          onNew={
            isNative
              ? () => {
                  setAddAt(isoForDayHour(weekAnchorDay, DEFAULT_START_HOUR, tz));
                  setAddTapped(false);
                }
              : undefined
          }
          onBlock={isNative ? () => setBlockDay({ dayKey: weekAnchorDay, hour: 12 }) : undefined}
        />
      ) : isDayView ? (
        /* DAY VIEW: the planner gets the whole card. Keyed on the day so it
           remounts as you page - which is what resets DayPlanner's category
           filter, exactly as tapping a different month cell does. */
        <div
          className="mt-4"
          style={{ touchAction: "pan-y" }}
          data-qa="day-view-swipe"
          {...daySwipeHandlers}
        >
          <DayHeader
            days={weekDays}
            shownDay={shownDay}
            todayKey={todayKey}
            onPick={gotoDayKey}
            totals={shownDayTotals}
          />
          <DayPlanner
            key={shownDay}
            standalone
            banner={<DayChangeBars changes={dayChanges(shownDay)} staff={staff} onOpen={setOpenChange} />}
            alsoHours={changeHours(dayChanges(shownDay))}
            // Remounts per day (the key), so paging back to today - the
            // Today button, the week strip, a swipe - opens at "now" again.
            isToday={shownDay === todayKey}
            rows={shownDayRows}
            categories={plannerCategories}
            chairs={cardChairs}
            title={dayTitle}
            hourOf={(iso) => shopParts(iso).h}
            minuteOf={(iso) => {
              const p = shopParts(iso);
              return p.h * 60 + p.min;
            }}
            timeFmt={timeFmt}
            toast={toast}
            isNative={isNative}
            staff={plannerStaff}
            onAddAt={(hour, tapped, minute) => {
              setAddAt(isoForDayHour(shownDay, hour, tz, minute));
              setAddTapped(tapped === true);
            }}
            onBlock={() => setBlockDay({ dayKey: shownDay, hour: 12 })}
            onOfferToTier={tierOpenings ? () => setTierDay(shownDay) : undefined}
            onChanged={refreshAgenda}
            waitingCount={waitingCount}
            onOpenWaitlist={onOpenWaitlist}
            timezone={tz}
          />
        </div>
      ) : (
      <>
      {/* Weekday header */}
      <div className="mt-4 grid grid-cols-7 gap-1 text-center text-[11px] font-medium text-muted">
        {WEEKDAY_LABELS.map((w, i) => (
          <div key={i} className="py-1">
            {w}
          </div>
        ))}
      </div>

      {/* Day grid */}
      <div ref={monthGridRef} data-qa="month-grid" className="mt-1 grid grid-cols-7 gap-1">
        {weeks.flat().map((cell) => {
          if (!cell) return <div key={Math.random()} />;
          const { key, dayNum, inMonth } = cell;
          const rows = byDay.get(key) ?? [];
          const active = rows.filter(
            (r) => r.source !== "block" && r.status !== "canceled",
          ).length;
          // Blocked-off time gets a quiet mark on the month grid, so a week
          // off reads as a week off from here rather than as seven empty
          // days that happen to take no bookings.
          const blocked = rows.some((r) => r.source === "block");
          // A service runs its own hours that day: the same gold as the bar
          // the day opens with, so a changed week reads as one from here.
          const changed = changedDayKeys.has(key);
          const isToday = key === todayKey;
          const isSelected = key === selectedDay;
          return (
            <button
              key={key}
              type="button"
              title={
                [changed ? "Has changed hours" : null, blocked ? "Has blocked-off time" : null]
                  .filter(Boolean)
                  .join(" · ") || undefined
              }
              onClick={() => {
                if (isSelected) {
                  setSelectedDay(null);
                  return;
                }
                // Today scrolls itself, to now (see the glide above).
                glideTo.current = key === todayKey ? null : key;
                setSelectedDay(key);
              }}
              className={cn(
                "relative flex aspect-square flex-col items-center justify-center rounded-lg text-sm transition-colors",
                inMonth ? "text-offwhite" : "text-muted/40",
                isSelected
                  ? "bg-gold/20 ring-1 ring-gold/50"
                  : isToday
                    ? "bg-charcoal-700"
                    : "hover:bg-charcoal-700/60",
              )}
            >
              <span className={cn(isToday && !isSelected && "font-semibold text-gold")}>
                {dayNum}
              </span>
              {active > 0 && (
                <span
                  className={cn(
                    "mt-0.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[9px] font-semibold leading-none",
                    isSelected ? "bg-primary text-on-primary" : "bg-gold/20 text-gold",
                  )}
                >
                  {active}
                </span>
              )}
              {changed && (
                <>
                  <span
                    aria-hidden
                    data-qa="day-changed-mark"
                    className="absolute left-1/2 top-0.5 h-0.5 w-3 -translate-x-1/2 rounded-full bg-gold"
                  />
                  <span className="sr-only">, changed hours</span>
                </>
              )}
              {blocked && (
                <span
                  aria-hidden
                  data-qa="day-blocked-mark"
                  className="absolute bottom-1 left-1/2 h-0.5 w-3 -translate-x-1/2 rounded-full bg-muted/50"
                />
              )}
            </button>
          );
        })}
      </div>

      {/* Expanded day planner. scroll-mt clears the sticky top bar. */}
      <div ref={plannerWrapRef} data-qa="month-day-planner-wrap" className="scroll-mt-20">
      {/* The open day's week, once the grid has scrolled away (phones; see
          weekPinned). A zero-height sticky anchor takes no room in the page;
          the strip hangs from it over the planner, just under the top bar. */}
      <div className="sticky top-14 z-[15] h-0 sm:hidden">
        <AnimatePresence>
          {weekPinned && (
            <motion.div
              key="pinned-week"
              data-qa="month-pinned-week"
              initial={{ opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.15, ease: "easeOut" }}
              className="-mx-1 rounded-xl border border-subtle bg-charcoal-800/90 px-1 py-1.5 shadow-sm backdrop-blur"
            >
              <WeekStrip days={weekDays} shownDay={shownDay} todayKey={todayKey} onPick={pickFromPinnedWeek} />
            </motion.div>
          )}
        </AnimatePresence>
      </div>
      <AnimatePresence initial={false}>
        {selectedDay && (
          <motion.div
            key={selectedDay}
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: PLANNER_OPEN_MS / 1000, ease: "easeOut" }}
            className="overflow-hidden"
            style={{ touchAction: "pan-y" }}
            data-qa="month-day-planner"
            {...plannerSwipeHandlers}
          >
            <DayPlanner
              // The default view, so this is the planner most visits open on.
              isToday={selectedDay === todayKey}
              banner={<DayChangeBars changes={dayChanges(selectedDay)} staff={staff} onOpen={setOpenChange} />}
              alsoHours={changeHours(dayChanges(selectedDay))}
              // The +100 is a few frames for AnimatePresence to drop a day
              // that is closing above this one once its animation ends.
              scrollDelayMs={PLANNER_OPEN_MS + 100}
              rows={selectedRows}
              categories={plannerCategories}
              chairs={cardChairs}
              title={
                selectedRows[0]
                  ? dayTitleFmt.format(new Date(selectedRows[0].start))
                  : selectedDay === todayKey
                    ? dayTitleFmt.format(new Date())
                    : labelFromKey(selectedDay, dayTitleFmt)
              }
              hourOf={(iso) => shopParts(iso).h}
              minuteOf={(iso) => {
                const p = shopParts(iso);
                return p.h * 60 + p.min;
              }}
              timeFmt={timeFmt}
              toast={toast}
              isNative={isNative}
              staff={plannerStaff}
              onAddAt={(hour, tapped, minute) => {
                setAddAt(isoForDayHour(selectedDay, hour, tz, minute));
                setAddTapped(tapped === true);
              }}
              onBlock={() => setBlockDay({ dayKey: selectedDay, hour: 12 })}
              onOfferToTier={tierOpenings ? () => setTierDay(selectedDay) : undefined}
              onChanged={refreshAgenda}
            waitingCount={waitingCount}
            onOpenWaitlist={onOpenWaitlist}
            timezone={tz}
            />
          </motion.div>
        )}
      </AnimatePresence>
      </div>
      </>
      )}
      </Card>

      {/* New Appointment / Block Off sheets (native only). */}
      {isNative && addAt && (
        <AppointmentForm
          offersEnabled={offersEnabled}
          staff={staff}
          services={services}
          addOns={addOns}
          timezone={tz}
          prefillISO={addAt}
          tapped={addTapped}
          // Booking from one person's calendar books that person, unless the
          // form is told otherwise.
          prefillStaffId={chairId}
          onClose={() => setAddAt(null)}
          onCreated={() => {
            setAddAt(null);
            // Both, and both earn their place: `refreshAgenda` is one request
            // and puts the new row on the calendar immediately, while
            // `router.refresh()` re-reads the siblings this write also touches
            // (the waitlist board, the day's server-rendered summary). The
            // effect above is what finally lets the second one land at all.
            refreshAgenda();
            router.refresh();
          }}
          toast={toast}
        />
      )}
      {isNative && waitlistBooking && (
        <AppointmentForm
          offersEnabled={offersEnabled}
          staff={staff}
          services={services}
          addOns={addOns}
          timezone={tz}
          // The day they asked for, when it has not passed - the form shows
          // ONE day's times, and "now" pinned every waitlist booking to today.
          prefillISO={
            waitlistBooking.dayKey && waitlistBooking.dayKey > todayKey
              ? isoForDayHour(waitlistBooking.dayKey, 12, tz)
              : new Date().toISOString()
          }
          waitlist={{
            entryId: waitlistBooking.entryId,
            name: `${waitlistBooking.firstName} ${waitlistBooking.lastName ?? ""}`.trim(),
            phone: waitlistBooking.phone,
            email: waitlistBooking.email,
            serviceId: waitlistBooking.serviceId,
            staffId: waitlistBooking.staffId,
            windowHint: waitlistBooking.windowHint,
          }}
          onClose={() => setWaitlistBooking(null)}
          onCreated={() => {
            setWaitlistBooking(null);
            refreshAgenda();
            router.refresh();
          }}
          toast={toast}
        />
      )}
      {isNative && rebookFrom && (
        <AppointmentForm
          staff={staff}
          services={services}
          addOns={addOns}
          timezone={tz}
          prefillISO={new Date().toISOString()}
          rebook={rebookFrom}
          onClose={() => setRebookFrom(null)}
          onCreated={(made) => {
            setRebookFrom(null);
            router.refresh();
            // Straight to what was just booked: its day, then its sheet - the
            // working link to the new appointment, opened for him.
            if (made) {
              gotoDayKey(dayKeyOf(made.startsAt));
              setDeepLinkId(made.id);
            }
            setRefetchAfterRebook(true);
          }}
          toast={toast}
        />
      )}
      {isNative && tierDay && (
        <TierOpeningForm
          staff={staff}
          services={services}
          timezone={tz}
          dayKey={tierDay}
          todayKey={todayKey}
          onClose={() => setTierDay(null)}
          onHeld={() => {
            setTierDay(null);
            refreshAgenda();
            router.refresh();
          }}
          toast={toast}
        />
      )}
      {isNative && blockDay && (
        <BlockOffForm
          staff={staff}
          services={services}
          dayKey={blockDay.dayKey}
          todayKey={todayKey}
          timezone={tz}
          defaultFromHour={blockDay.hour}
          acuityConnected={acuityConnected}
          onClose={() => setBlockDay(null)}
          onCreated={() => {
            setBlockDay(null);
            refreshAgenda();
            router.refresh();
          }}
          toast={toast}
        />
      )}

      {/* A changed day's own sheet, and the service's dates it can open. One
          at a time: the dates sheet replaces the change it was opened from. */}
      {openChange && !datesFor && (
        <DayChangeSheet
          key={`${openChange.serviceId}:${openChange.dates[0]}`}
          change={openChange}
          services={liveServices}
          staff={staff}
          onClose={closeChange}
          onSaved={onDatesSaved}
          onChangeDays={() => {
            setDatesFor({ serviceId: openChange.serviceId, startOn: { dates: openChange.dates } });
            setOpenChange(null);
          }}
          onRepeatFor={(serviceId, name) => {
            setDatesFor({
              serviceId,
              startOn: { dates: openChange.dates, hours: openChange.hours, staffIds: openChange.staffIds, name },
            });
            setOpenChange(null);
          }}
        />
      )}
      {datesFor && datesService && (
        <ServiceDatesSheet
          // The sheet reads the service once, when it opens.
          key={datesFor.serviceId}
          service={datesService}
          staff={staff}
          timezone={tz}
          startOn={datesFor.startOn}
          onClose={closeDatesFor}
          onSaved={(dateHours, dateOverrides) => onDatesSaved(datesFor.serviceId, dateHours, dateOverrides)}
        />
      )}

      {/* Opened straight from an alert. The same sheet a row opens, mounted
          here because the alert names a booking, not a day. */}
      {deepLinkedRow && (
        <AppointmentSheet
          row={deepLinkedRow}
          toast={toast}
          initialView="detail"
          onClose={() => setDeepLinkId(null)}
          onChanged={refreshAgenda}
          canBookAgain={isNative}
        />
      )}

      {hosted && (
        <Fragment key={`${hosted.row.source}:${hosted.row.id}`}>
          {hosted.render(hosted.view, hostedLive ?? hosted.row, () => setHosted(null))}
        </Fragment>
      )}
    </div>
    </BlockMenu.Provider>
    </SheetHost.Provider>
  );
}

/**
 * 🔴 WHERE A CARD'S APPOINTMENT SHEET IS MOUNTED.
 *
 * It used to be mounted inside its calendar card, and the cards are grouped by
 * HOUR. So anything that moved the booking - the barber's own edit to 3:00 PM,
 * the 20 s poll, a server re-render - remounted the card in its new hour and
 * closed the sheet along with whatever it was saying: "Saved — still
 * confirming the time on Acuity" was gone 300 ms after Save, on a production
 * build. The calendar now mounts the sheet, keyed by the booking, and the card
 * only asks. The card still decides WHAT the sheet is (its props live in the
 * card's `renderSheet`); the calendar decides how long it lives.
 *
 * Without a provider (a card rendered on its own, as the card tests do) the
 * card falls back to mounting the sheet itself.
 */
type SheetOpener = (
  row: AgendaRow,
  view: SheetView,
  render: (view: SheetView, row: AgendaRow, close: () => void) => ReactNode,
) => void;
type HostedSheet = { row: AgendaRow; view: SheetView; render: Parameters<SheetOpener>[2] };
const SheetHost = createContext<SheetOpener | null>(null);

/**
 * Build an ISO instant for a (YYYY-MM-DD day, hour) as a prefill. Converts in
 * the SHOP's tz (the zone the day grid is rendered in), so the anchor stays on
 * the tapped day/hour even when the device is in another zone. The appointment
 * form then fetches the REAL open slots for that day - this is only an anchor.
 */
/** A refused calendar action, in words - the codes the approve route sends. */
const ACT_REFUSAL: Record<string, string> = {
  slot_taken: "That time is booked now. Decline the request or offer another time.",
  external_block: "That time is blocked in Acuity. Decline the request, or clear the block there first.",
  not_found: "That request is gone. It may have been approved or cancelled elsewhere.",
  party_changed: "That group request changed while you were looking. Refresh and try again.",
  not_started: "It hasn't started yet, so it can't be a no-show. Cancel it instead.",
  not_booked: "This booking isn't booked anymore - it was finished, cancelled or already marked. Refresh to see it.",
};

function isoForDayHour(dayKey: string, hour: number, tz: string, minute = 0): string {
  const [y, m, d] = dayKey.split("-").map(Number);
  return zonedWallTimeToUtc(y!, m! - 1, d!, hour * 60 + minute, tz).toISOString();
}

/**
 * Collapsible "Waitlist (N)" panel above the calendar. Collapsed by default;
 * shows the count as a badge. Each row: who + what they want + how to reach them,
 * with status actions (Contacted / Booked / Remove). REMOVED/BOOKED entries are
 * hidden from the default view (they've been handled).
 */
function WaitlistPanel({
  initial,
  onOpenTab,
}: {
  initial: WaitlistRow[];
  onOpenTab: () => void;
}) {
  const waitingCount = initial.filter((w) => w.status === "WAITING").length;
  const contactedCount = initial.filter((w) => w.status === "CONTACTED").length;

  // Nothing to show and none ever added: hide the panel entirely to avoid clutter.
  if (initial.length === 0) return null;

  return (
    <Card className="overflow-hidden">
      <button
        type="button"
        onClick={onOpenTab}
        className="flex w-full items-center justify-between gap-3 px-5 py-4 text-left transition-colors hover:bg-charcoal-700/40"
      >
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="font-display text-base">Waitlist</span>
          {waitingCount > 0 && (
            <span className="rounded-md bg-gold/15 px-2 py-0.5 text-xs font-semibold text-gold">
              {waitingCount} waiting
            </span>
          )}
          {contactedCount > 0 && (
            <span className="rounded-md bg-info-soft/15 px-2 py-0.5 text-xs font-medium text-info-soft">
              {contactedCount} contacted
            </span>
          )}
        </span>
        <span className="shrink-0 text-xs font-medium text-muted">Open →</span>
      </button>
    </Card>
  );
}

/**
 * The week the shown day belongs to, pinned above the planner.
 *
 * Paging a day at a time through ‹ › told the barber nothing about the days
 * either side, so "where's my room this week?" meant seven taps or a trip back
 * to the month grid. The strip answers it in place: the count under each date
 * is that day's bookings, so a light day is visible without leaving the one
 * you're on.
 *
 * Rendered inside the pinned day header (see DayHeader), so it stays reachable
 * from the bottom of a long day.
 */
function WeekStrip({
  days,
  shownDay,
  todayKey,
  onPick,
}: {
  days: { key: string; count: number; day: number }[];
  shownDay: string;
  todayKey: string;
  onPick: (key: string) => void;
}) {
  return (
      <div className="grid grid-cols-7 gap-1">
        {days.map((d, i) => {
          const selected = d.key === shownDay;
          const isToday = d.key === todayKey;
          return (
            <button
              key={d.key}
              type="button"
              onClick={() => onPick(d.key)}
              aria-current={selected ? "date" : undefined}
              // The visible content is three terse glyphs; the full sentence
              // lives here so it isn't "S 14 3" to a screen reader.
              aria-label={`${labelFromKey(d.key, WEEKDAY_FULL_FMT)}${
                isToday ? " (today)" : ""
              } — ${d.count === 0 ? "nothing booked" : `${d.count} booked`}`}
              className={cn(
                // min-h keeps the 44px touch target the rest of the app uses;
                // min-w-0 keeps a 7-col grid from being widened by its content
                // at 320px (a grid item's default min-width is auto).
                "flex min-h-[2.75rem] min-w-0 flex-col items-center justify-center gap-0.5 rounded-lg px-0.5 py-1 transition-colors duration-150 ease-out",
                selected
                  ? "bg-primary text-on-primary"
                  : "text-muted hover:bg-charcoal-700 hover:text-offwhite",
              )}
            >
              <span className="text-[10px] font-medium leading-none">
                {WEEKDAY_LABELS[i]}
              </span>
              <span
                className={cn(
                  "text-sm font-semibold leading-none tabular-nums",
                  selected ? "" : isToday ? "text-gold" : "text-offwhite",
                )}
              >
                {d.day}
              </span>
              {/* A dot rather than "0": an empty day should read as empty at a
                  glance, not as a number to compare against the others. */}
              <span
                className={cn(
                  "text-[10px] leading-none tabular-nums",
                  selected ? "text-charcoal-900/70" : "text-muted",
                )}
              >
                {d.count === 0 ? "·" : d.count}
              </span>
            </button>
          );
        })}
      </div>
  );
}

/**
 * The pinned head of the day view: the week, then the day's money.
 *
 * ONE sticky container rather than two stacked ones - the week strip and the
 * total have to stay glued together, and stacking two `sticky` elements means
 * hand-maintaining a pixel offset that silently breaks the moment either one
 * changes height.
 *
 * Sits right below the dashboard header (which is `sticky top-0 z-20`, 56px
 * tall on a phone and 64px from `sm`; `top-16` everywhere left a strip of
 * appointments showing through between the two on a phone) at a lower z, so
 * it slides under rather than over it. Above the planner's own z-10 chips,
 * which would otherwise scroll over it.
 *
 * The total here is deliberately the headline only. The full breakdown - done
 * vs to come, unpriced, awaiting approval, no-shows, and the to-fill chips -
 * stays in the footer at the bottom of the day, because pinning all of it would
 * cost about a third of a phone screen before any appointment was visible. Both
 * read from the same `dayTotals`, so they can never disagree.
 */
function DayHeader({
  days,
  shownDay,
  todayKey,
  onPick,
  totals,
}: {
  days: { key: string; count: number; day: number }[];
  shownDay: string;
  todayKey: string;
  onPick: (key: string) => void;
  totals: DayTotals;
}) {
  const showTotal =
    totals.count > 0 || totals.revenue > 0 || totals.blockedMin > 0;
  return (
    <div className="sticky top-14 z-[15] -mx-1 mb-3 rounded-xl bg-charcoal-800/80 px-1 py-1.5 backdrop-blur sm:top-16">
      <WeekStrip days={days} shownDay={shownDay} todayKey={todayKey} onPick={onPick} />
      {showTotal && (
        <div className="mt-1.5 flex items-center justify-between gap-3 border-t border-subtle px-1.5 pt-1.5">
          <p className="flex min-w-0 items-baseline gap-1.5">
            <span className="shrink-0 text-[10px] uppercase tracking-wide text-muted">
              On the books
            </span>
            <span className="truncate font-display text-base tabular-nums text-gold">
              ${Math.round(totals.revenue).toLocaleString()}
            </span>
            {/* Tips beside the total, never inside it (dayTotals.ts). */}
            {totals.tips > 0 && (
              <span data-testid="day-tips" className="shrink-0 text-[11px] tabular-nums text-emerald-soft">
                + ${Math.round(totals.tips).toLocaleString()} tips
              </span>
            )}
          </p>
          <p className="shrink-0 text-[11px] tabular-nums text-muted">
            {totals.count} {totals.count === 1 ? "appointment" : "appointments"}
            {totals.blockedMin > 0 && ` · ${fmtDuration(totals.blockedMin)} off`}
          </p>
        </div>
      )}
    </div>
  );
}

/** One stable empty list, so "nobody to name" never re-renders a memo. */
const NO_CHAIRS: StaffRow[] = [];

function countByCategory(rows: AgendaRow[]): { all: number; byId: Map<string, number> } {
  const byId = new Map<string, number>();
  let all = 0;
  for (const r of rows) {
    if (r.source === "block" || r.status === "canceled") continue;
    all++;
    if (r.categoryId) byId.set(r.categoryId, (byId.get(r.categoryId) ?? 0) + 1);
  }
  return { all, byId };
}

/**
 * The "All" denominator: the sum of every bucket's target - but ONLY when that
 * sum actually describes the whole day. It's withheld when any bucket has no
 * target, or when some booking sits outside every bucket, because in either
 * case the numerator counts things the denominator doesn't cover and "14/16"
 * would be a quietly wrong number. Returning null just falls back to a plain
 * count, which is honest.
 */
function sumTargets(
  categories: AgendaCategory[],
  counts: { all: number; byId: Map<string, number> },
): number | null {
  if (categories.length === 0) return null;
  let total = 0;
  let bucketed = 0;
  for (const c of categories) {
    if (c.target === null) return null;
    total += c.target;
    bucketed += counts.byId.get(c.id) ?? 0;
  }
  return bucketed === counts.all ? total : null;
}

/**
 * The headline "12 / 16" (or a plain count when the bucket has no target).
 * Hitting the target is the good outcome, so full reads GOLD, not red - and
 * going past it is allowed by design (nothing enforces a target), so an
 * over-target day reads 17/16 rather than clamping or alarming.
 */
function DayGauge({ count, target }: { count: number; target: number | null }) {
  if (target === null) {
    return (
      <span className="shrink-0 text-xs text-muted">
        {count} {count === 1 ? "appointment" : "appointments"}
      </span>
    );
  }
  const full = count >= target;
  return (
    <span
      className="shrink-0 text-xs text-muted"
      // One label for the pair - a screen reader hearing "12 16" learns nothing.
      aria-label={`${count} of ${target} slots booked`}
    >
      <span className={cn("text-sm font-semibold", full ? "text-gold" : "text-offwhite")}>
        {count}
      </span>
      <span aria-hidden="true"> / {target} slots</span>
    </span>
  );
}

/** One filter chip, carrying its own bucket's count so the row reads at a glance. */
function CategoryChip({
  label,
  count,
  target,
  active,
  onClick,
}: {
  label: string;
  count: number;
  target: number | null;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "shrink-0 whitespace-nowrap rounded-md border px-3 py-1 text-xs transition-colors",
        active
          ? "border-gold/50 bg-gold/15 text-gold"
          : "border-subtle text-muted hover:border-gold/40 hover:text-offwhite",
      )}
    >
      {label}{" "}
      <span className={cn("tabular-nums", !active && "text-offwhite")}>
        {count}
        {target !== null && `/${target}`}
      </span>
    </button>
  );
}

// How long a block runs comes from the shared formatter (lib/duration.ts), so
// an all-day block reads "1d" instead of "24h".

// Soft diagonal hatching for blocked-off time - the one texture in the app, so
// blocked bands read as "not sellable" at a glance without shouting. Must stay
// a literal for the Tailwind JIT to pick it up.
const BLOCK_STRIPES =
  "bg-[repeating-linear-gradient(-45deg,transparent,transparent_6px,rgb(var(--cb-fg)/0.05)_6px,rgb(var(--cb-fg)/0.05)_12px)]";

/** "2026-09-21T14:30": an instant as a datetime-local value in the SHOP's zone -
 *  device-local formatting would show a different hour than the calendar. */
function shopLocalInput(at: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(at);
  const get = (t: string) => parts.find((x) => x.type === t)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour") === "24" ? "00" : get("hour")}:${get("minute")}`;
}

/** The instant a datetime-local value names, read in the SHOP's zone - never
 *  `new Date(value)`, which reads it in the device's. Null when malformed. */
function shopInputToUtc(value: string, timeZone: string): Date | null {
  const [day, time] = value.split("T");
  const [y, m, d] = (day ?? "").split("-").map(Number);
  const [hh, mm] = (time ?? "").split(":").map(Number);
  if (![y, m, d, hh, mm].every((n) => Number.isInteger(n))) return null;
  const at = zonedWallTimeToUtc(y!, m! - 1, d!, hh! * 60 + mm!, timeZone);
  return Number.isNaN(at.getTime()) ? null : at;
}

/** A refused walk-in time in words - the API's codes, which the check here
 *  shares with it. Null for any other error. */
function backdateRefusalCopy(code: string | null | undefined): string | null {
  if (code === "occurred_at_not_in_past") return "Pick a time that has already happened";
  if (code === "occurred_at_too_old") {
    return `Walk-ins can be logged up to ${WALK_IN_BACKDATE_MAX_DAYS} days back`;
  }
  return null;
}

/**
 * "Walk-in" — one tap, type what they paid, done.
 *
 * Deliberately an INLINE STRIP, not a sheet: the whole feature exists because
 * booking a walk-in properly (invent a name, a phone, pick a service) cost more
 * than it was worth, so the shop just... didn't. A modal would spend the saving
 * it's meant to create. Collapsed it is one button; expanded it is one number
 * field and Save, with Enter submitting and Esc backing out.
 *
 * The barber picker only appears when the shop has more than one active barber
 * AND the API says it can't tell whose chair it was - a solo shop and a
 * signed-in barber both resolve server-side and never see it.
 *
 * The time field opens at now and, left alone, is not sent at all - the
 * ordinary walk-in is untouched. Changed, it records one somebody forgot to
 * log when it happened.
 */
export function WalkInBar({
  staff,
  toast,
  onRecorded,
  timezone,
}: {
  staff: StaffRow[];
  toast: Toast;
  onRecorded: () => void;
  /** The SHOP's zone - the one the calendar draws in - for the time field. */
  timezone: string;
}) {
  const vocab = useVocab();
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState("");
  // Set only once the server says it genuinely can't resolve the chair.
  const [needStaff, setNeedStaff] = useState(false);
  const [staffId, setStaffId] = useState("");
  const [pending, start] = useTransition();
  /** Non-null once a receipt landed on time that was already taken. */
  const [conflicted, setConflicted] = useState<number | null>(null);
  /** Stable across retries of ONE submission; cleared on success or Cancel. */
  const operationIdRef = useRef<string | null>(null);
  /** When the cut happened, as a datetime-local value in the shop's zone. */
  const [when, setWhen] = useState("");
  /** What `when` opened at. Unchanged means now, and nothing is sent. */
  const [whenOpenedAt, setWhenOpenedAt] = useState("");
  /** The earliest time the field offers - the server's 30-day window, mirrored. */
  const [whenEarliest, setWhenEarliest] = useState("");
  /** The warning on screen is for a backdated walk-in - nobody left to call. */
  const [conflictWasBackdated, setConflictWasBackdated] = useState(false);
  const active = staff.filter((s) => s.active);

  function openBar() {
    const now = new Date();
    const nowInput = shopLocalInput(now, timezone);
    setWhen(nowInput);
    setWhenOpenedAt(nowInput);
    setWhenEarliest(shopLocalInput(earliestWalkInBackdate(now, timezone), timezone));
    setOpen(true);
  }

  function reset() {
    setOpen(false);
    setAmount("");
    setNeedStaff(false);
    setStaffId("");
    setConflicted(null);
    setWhen("");
    setWhenOpenedAt("");
    setWhenEarliest("");
    setConflictWasBackdated(false);
    // Cancel abandons this submission, so the next one is genuinely new.
    operationIdRef.current = null;
  }

  function submit() {
    const value = Number(amount);
    // Empty is not zero: "$0" is a real answer a barber may mean, but a blank
    // box is someone who hasn't typed yet.
    if (amount.trim() === "" || !Number.isFinite(value) || value < 0) {
      toast("Enter what they paid", "error");
      return;
    }
    if (needStaff && !staffId) {
      toast(`Pick whose ${vocab.stationNoun}`, "error");
      return;
    }
    // Left at its opening value the time means NOW and is not sent, so the
    // server's own clock makes the ordinary walk-in. Changed, it is when the
    // cut happened - checked by the SAME rule the server enforces: in the
    // past, and inside the shop's 30-day window.
    let occurredAt: string | undefined;
    if (when && when !== whenOpenedAt) {
      const at = shopInputToUtc(when, timezone);
      const refusal = at
        ? walkInBackdateRefusal(at, new Date(), timezone)
        : "occurred_at_not_in_past";
      if (!at || refusal) {
        toast(backdateRefusalCopy(refusal) ?? "Pick a time that has already happened", "error");
        return;
      }
      occurredAt = at.toISOString();
    }
    // 🔴 ONE ID PER SUBMISSION, REUSED BY ITS RETRIES. Minted here and only
    // cleared on success or Cancel, so tapping Save again after a timeout sends
    // the SAME id and the server returns the original receipt instead of
    // writing a second one. A genuinely new walk-in starts from reset() and
    // therefore gets a new id - two cuts seconds apart stay two receipts.
    operationIdRef.current ??=
      globalThis.crypto?.randomUUID?.() ?? `op-${Date.now()}-${Math.random().toString(36).slice(2)}`;

    start(async () => {
      const res = await recordWalkInAction({
        amount: value,
        ...(staffId ? { staffId } : {}),
        operationId: operationIdRef.current!,
        ...(occurredAt ? { occurredAt } : {}),
      });
      if (res.ok) {
        operationIdRef.current = null;
        onRecorded();
        if (res.conflict) {
          // 🔴 NOT A SUCCESS TOAST. The receipt is safe, but this chair is
          // double-booked and a toast would slide away before anyone read it.
          setConflicted(res.conflict.withAppointmentIds.length);
          setConflictWasBackdated(occurredAt !== undefined);
          setAmount("");
          return;
        }
        toast("Walk-in recorded", "success");
        reset();
        return;
      }
      if (res.error === "staff_required") {
        // Ask once, keep the amount they already typed.
        setNeedStaff(true);
        toast(`Whose ${vocab.stationNoun} was it?`, "error");
        return;
      }
      const refusedTime = backdateRefusalCopy(res.error);
      if (refusedTime) {
        // The device clock disagreed with the server's; keep what they typed.
        toast(refusedTime, "error");
        return;
      }
      toast("Couldn't record that walk-in", "error");
    });
  }

  // 🔴 THE WARNING, NOT A TOAST. All four facts a barber needs, in the place
  // they were already looking, staying until they dismiss it: the walk-in is
  // on the books, the chair is double-booked, someone must be called, nothing
  // was thrown away. A success toast here is what hid this for months.
  //
  // 🔴 IT DOES NOT SAY "PAYMENT SAVED", and the distinction is not pedantry.
  // The walk-in stores what the barber TYPED - paidAmount, paidMethod, paidAt -
  // money ChairBack never touched, never authorised and cannot confirm; the
  // amount is even allowed to be 0. "The payment was saved" would read as
  // "we've got your money", which is a promise nothing here can keep. What is
  // true, in every case including the zero one, is that the walk-in went onto
  // the books and nothing was thrown away - so that is what it says.
  if (conflicted !== null) {
    return (
      <div
        role="alert"
        className="flex flex-col gap-1.5 rounded-lg border border-warning-soft/60 bg-warning-soft/10 px-3 py-2"
      >
        <p className="text-xs font-semibold text-warning-soft">
          Walk-in recorded - but this {vocab.stationNoun} is double-booked
        </p>
        <p className="text-[11px] leading-snug text-offwhite/80">
          The walk-in is on the books and nothing was discarded. This time overlaps
          {conflicted === 1
            ? " an appointment that was already booked"
            : conflicted > 1
              ? ` ${conflicted} appointments that were already booked`
              : " something already on the calendar"}
          .{" "}
          {conflictWasBackdated
            ? // Over and done: there is nobody left to call, only a record
              // to put right.
              "Check the calendar - two records now claim the same time."
            : `Check the calendar and call whoever is booked so nobody turns up to a ${vocab.stationNoun} that is taken.`}
        </p>
        <button
          type="button"
          onClick={reset}
          className="self-start rounded-lg bg-warning-soft/20 px-3 py-1 text-[11px] font-semibold text-warning-soft transition-colors hover:bg-warning-soft/30"
        >
          Got it
        </button>
      </div>
    );
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={openBar}
        className={cn(ROW_BTN, "border border-subtle text-muted hover:border-gold/50 hover:text-gold")}
      >
        Walk-in
      </button>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-gold/40 bg-gold/5 px-2 py-1.5">
      <span className="text-xs font-medium text-gold">Walk-in</span>
      <label className="flex items-center gap-1 text-xs text-muted">
        <span aria-hidden="true">$</span>
        <span className="sr-only">Amount the walk-in paid</span>
        <input
          type="number"
          min={0}
          step="0.01"
          inputMode="decimal"
          autoFocus
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              submit();
            } else if (e.key === "Escape") {
              reset();
            }
          }}
          className="w-20 rounded-lg border border-subtle bg-charcoal-700 px-2 py-1 text-xs text-offwhite"
        />
      </label>
      <label className="flex min-w-0 items-center text-xs text-muted">
        <span className="sr-only">When the walk-in happened</span>
        <input
          type="datetime-local"
          value={when}
          min={whenEarliest || undefined}
          max={whenOpenedAt || undefined}
          onChange={(e) => setWhen(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") reset();
          }}
          className="min-w-0 rounded-lg border border-subtle bg-charcoal-700 px-2 py-1 text-xs text-offwhite"
        />
      </label>
      {needStaff && (
        <select
          value={staffId}
          onChange={(e) => setStaffId(e.target.value)}
          aria-label={`Whose ${vocab.stationNoun}`}
          className="rounded-lg border border-subtle bg-charcoal-700 px-2 py-1 text-xs text-offwhite"
        >
          <option value="">Whose {vocab.stationNoun}…</option>
          {active.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      )}
      <button
        type="button"
        onClick={submit}
        disabled={pending}
        className="rounded-lg bg-gold/20 px-3 py-1 text-xs font-semibold text-gold transition-colors hover:bg-gold/30 disabled:opacity-50"
      >
        {pending ? "Saving…" : "Save"}
      </button>
      <button
        type="button"
        onClick={reset}
        className="rounded px-1.5 py-1 text-xs text-muted transition-colors hover:text-offwhite"
      >
        Cancel
      </button>
    </div>
  );
}

/** A single day expanded into an every-hour planner. */
function DayPlanner({
  rows,
  categories,
  title,
  hourOf,
  minuteOf,
  timeFmt,
  toast,
  isNative,
  staff,
  onAddAt,
  onBlock,
  onOfferToTier,
  onChanged,
  waitingCount,
  onOpenWaitlist,
  standalone = false,
  timezone,
  isToday,
  scrollDelayMs = 0,
  banner,
  alsoHours = [],
  chairs = NO_CHAIRS,
}: {
  rows: AgendaRow[];
  /**
   * The people to name on each card: given only when the day shows more than
   * one of them. Empty (a one-person shop, or a day filtered to one) = no names.
   */
  chairs?: StaffRow[];
  /** Gauge buckets (groups + ungrouped services) with their display-only targets. */
  categories: AgendaCategory[];
  title: string;
  hourOf: (iso: string) => number;
  /** Minutes into the shop-local day, for block-coverage math. */
  minuteOf: (iso: string) => number;
  timeFmt: Intl.DateTimeFormat;
  toast: Toast;
  isNative: boolean;
  /** Active barbers - the walk-in bar asks whose chair when there's a choice. */
  staff: StaffRow[];
  /**
   * `tapped`: the barber tapped THIS hour's row, so it is the time he means.
   * `minute`: past the hour - the open stretch inside a busy hour (dayGaps.ts).
   */
  onAddAt: (hour: number, tapped?: boolean, minute?: number) => void;
  onBlock: () => void;
  /** "Offer to a tier" - absent when the shop has no tiers (rewards off). */
  onOfferToTier?: () => void;
  /** Refetch the agenda so a row mutation shows without waiting for the poll. */
  onChanged: () => void;
  /** How many people are WAITING right now - the shortcut's badge. */
  waitingCount: number;
  /** Switch to the Waitlist tab (its board already opens on Waiting). */
  onOpenWaitlist: () => void;
  /** DAY view: the planner owns the card, so it drops the repeated date
   *  heading and the divider that separated it from the month grid. */
  standalone?: boolean;
  /** The shop's zone, for the walk-in bar's time field. */
  timezone: string;
  /** This is TODAY in the shop's zone, so the planner opens scrolled to "now". */
  isToday: boolean;
  /** How long to wait before that scroll - see PLANNER_OPEN_MS. */
  scrollDelayMs?: number;
  /** Drawn over the day's hours: what is different about this day. */
  banner?: ReactNode;
  /**
   * Hours that must have a row even with nothing booked in them: a service
   * opened at 6 AM for the day needs a 6 AM row to be booked into.
   */
  alsoHours?: number[];
}) {
  const vocab = useVocab();
  // ---- Day gauge: how full is this day, and in what? ----
  // null = "All". Reset per day: `key={selectedDay}` on the wrapper remounts
  // this component when the barber taps a different day, so a filter never
  // silently carries over to a day where that category has nothing.
  const [categoryFilter, setCategoryFilter] = useState<string | null>(null);
  const counts = countByCategory(rows);
  // Only chip what's worth chipping: a bucket the barber set a target on (they
  // want to watch it) or one with bookings today (it's on the day). A shop with
  // no targets and one category gets no chip row at all - just the plain count.
  const chipCategories = categories.filter(
    (c) => c.target !== null || (counts.byId.get(c.id) ?? 0) > 0,
  );
  const showChips = chipCategories.length > 1;
  const selected = chipCategories.find((c) => c.id === categoryFilter) ?? null;
  // A filter the day can no longer satisfy (target cleared elsewhere) falls back
  // to All rather than showing an empty planner with no way back.
  const activeFilter = selected?.id ?? null;
  const shownRows = activeFilter
    ? rows.filter((r) => r.categoryId === activeFilter || r.source === "block")
    : rows;
  // Blocked time always shows (it's context for the day, not a booking), so the
  // headline count comes from the bucket, never from shownRows.
  const shownCount = selected ? (counts.byId.get(selected.id) ?? 0) : counts.all;
  const shownTarget = selected ? selected.target : sumTargets(chipCategories, counts);

  // Group appointments into their start hour, then render every hour in the
  // day's working window (default 8a-11p, widened to fit any early/late booking).
  // A block that starts at local midnight and ends at (or past) the NEXT
  // midnight is the whole day. It is bucketed at the top of the working window
  // rather than at 12 AM, so a day off does not drag the grid open at
  // midnight just to hold its card; its label says "All day" instead of
  // "12:00 AM–12:00 AM".
  const isAllDayBlock = (r: AgendaRow) =>
    r.source === "block" &&
    !!r.end &&
    r.end > r.start &&
    minuteOf(r.start) === 0 &&
    minuteOf(r.end) === 0;
  const timedRows = shownRows.filter((r) => !isAllDayBlock(r));
  const bookedHours = timedRows.map((r) => hourOf(r.start));
  // We show each appointment on its START hour, and hours are 0-23, so the window
  // never needs to exceed 23 (an 11 PM cut just needs the 11 PM row to exist -
  // no +1, which would spill into a bogus hour 24 labelled "12 PM").
  const startHour = Math.max(0, Math.min(DEFAULT_START_HOUR, ...bookedHours, ...alsoHours));
  const endHour = Math.min(23, Math.max(DEFAULT_END_HOUR, ...bookedHours, ...alsoHours));
  const hours: number[] = [];
  for (let h = startHour; h <= endHour; h++) hours.push(h);
  const byHour = new Map<number, AgendaRow[]>();
  for (const r of shownRows) {
    const h = isAllDayBlock(r) ? startHour : hourOf(r.start);
    byHour.set(h, [...(byHour.get(h) ?? []), r]);
  }

  // Blocked intervals in shop-local minutes, so a 12-3 PM block can mark the
  // 1 PM and 2 PM rows as blocked instead of leaving them inviting "+ Add
  // appointment" inside time the barber explicitly took off. A block only
  // renders its card on its START hour; the covered hours get a slim
  // continuation strip via blockCovering().
  //
  // 🔴 A block that runs PAST midnight ends on a later day, so its end's
  // wall-clock minute is at or before its start's (an all-day block reads
  // 0..0). On THIS day it covers through 24:00 - clipping it there is what
  // lets a day off mark every hour instead of none of them.
  //
  // A block of SOME services ("Shape-ups only") is left out: the chair is
  // still open for everything else, so its hours keep "+ Add appointment".
  // Its card still shows on its start hour, saying which services it stops.
  const blockIntervals = rows
    .filter(
      (r) =>
        r.source === "block" &&
        r.end &&
        r.end > r.start &&
        (r.blockServiceIds?.length ?? 0) === 0,
    )
    .map((r) => {
      const startMin = minuteOf(r.start);
      const rawEnd = minuteOf(r.end!);
      const endMin = rawEnd <= startMin ? 24 * 60 : rawEnd;
      return {
        staffId: r.staffId ?? null,
        startMin,
        endMin,
        endIso: r.end!,
        allDay: startMin === 0 && endMin === 24 * 60,
      };
    });
  // 🔴 An hour folds into a "blocked" band only when EVERY chair is blocked
  // through it. One barber's block used to fold the hour for the whole shop,
  // hiding the other chairs' open time. A block with no barber (an Acuity
  // block) still covers them all.
  const blockCovering = (h: number) => {
    const covering = blockIntervals.filter((iv) => iv.startMin <= h * 60 && iv.endMin >= (h + 1) * 60);
    if (covering.length === 0) return null;
    const chairs = chairIds.length > 0 ? chairIds : [null];
    const everyChair = chairs.every((chair) =>
      covering.some((iv) => iv.staffId === null || chair === null || iv.staffId === chair),
    );
    return everyChair ? covering[0]! : null;
  };

  // Room left INSIDE an hour that already holds bookings (dayGaps.ts), per
  // chair. Every row counts, whatever the category filter shows: open time is
  // a fact about the calendar, not about the chip that is selected. A
  // cancelled booking holds nothing; a row with no end (or a zero-length one,
  // as some synced visits arrive) is taken as half an hour.
  // Only barbers who still work here have a chair: a deactivated one's empty
  // chair made every booked hour offer "Add at <hour>:00".
  const chairIds = staff.filter((s) => s.active).map((s) => s.id);
  const busy: BusySpan[] = rows
    .filter((r) => r.status !== "canceled")
    .map((r) => {
      const startMin = minuteOf(r.start);
      const hasEnd = !!r.end && r.end !== r.start;
      const rawEnd = hasEnd ? minuteOf(r.end!) : startMin + 30;
      // Past midnight it ends on a later day: on THIS day it runs to 24:00.
      const endMin = hasEnd && rawEnd <= startMin ? 24 * 60 : rawEnd;
      return { staffId: r.staffId ?? null, startMin, endMin };
    });

  // Collapse each RUN of covered, empty hours into one band. Printing the strip
  // per hour meant a day off rendered as fifteen identical "blocked until 11:00
  // PM" lines marching down the grid - the block card directly above them
  // already gives the range and the duration, so every repeat was noise you had
  // to scroll past to reach the next bookable hour. One band per run says the
  // same thing: this stretch is spoken for, here's when it lets up. Hours that
  // hold an appointment are never folded in - a booking made before the block
  // still has to be visible.
  type HourRow =
    | { kind: "hour"; hour: number }
    | { kind: "blocked"; hour: number; endIso: string; allDay: boolean };
  const hourRows: HourRow[] = [];
  for (const h of hours) {
    const covering = (byHour.get(h) ?? []).length === 0 ? blockCovering(h) : null;
    if (!covering) {
      hourRows.push({ kind: "hour", hour: h });
      continue;
    }
    // Same run only while it's the same block; back-to-back blocks with
    // different end times stay separate bands.
    const prev = hourRows[hourRows.length - 1];
    if (prev?.kind === "blocked" && prev.endIso === covering.endIso) continue;
    hourRows.push({ kind: "blocked", hour: h, endIso: covering.endIso, allDay: covering.allDay });
  }

  // ---- Open at "now" ----
  // A planner showing TODAY scrolls the page so the row that matters right now
  // is at the top of the screen, the way Acuity opens its day (which row, and
  // why: nowAnchor.ts).
  //
  // 🔴 ONCE PER MOUNT, DECIDED AT MOUNT. The 20-second poll re-renders this
  // list all day, and pulling the page back to "now" on any of those renders
  // would fight the barber's own scrolling - so the effect has no deps, and
  // the ref turns a re-run (StrictMode, fast refresh) into a no-op once it has
  // scrolled. A planner that opened on another day never scrolls, even if
  // midnight makes it today while it is on screen. Paging back to today
  // remounts the planner, which is how the Today button scrolls again.
  const listRef = useRef<HTMLDivElement>(null);
  const openedAtNow = useRef(false);
  const rowStartHours = hourRows.map((r) => r.hour);
  useEffect(() => {
    if (!isToday || openedAtNow.current) return;
    const timer = window.setTimeout(() => {
      openedAtNow.current = true;
      const hour = nowAnchorHour(rows, rowStartHours, hourOf, Date.now());
      const row =
        hour === null
          ? null
          : listRef.current?.querySelector<HTMLElement>(`[data-hour="${hour}"]`);
      // No glide for someone who asked their device for less motion (the
      // demo tour's rule). Optional-called: not every runtime has matchMedia.
      const reduced =
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
      row?.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
    }, scrollDelayMs);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Where a scrolled-to row comes to rest: below whatever is pinned over the
  // top of the page, or "now" lands underneath it. In the month view that is
  // the dashboard's sticky top bar (about 4rem). The day view also pins its
  // week strip and total just under that bar (DayHeader, `top-14`/`top-16`, up
  // to about 6rem tall), so it needs the bigger margin. On a phone the month
  // view's open day can pin its week too (weekPinned), so it clears that.
  const rowScrollMargin = standalone ? "scroll-mt-44" : "scroll-mt-32 sm:scroll-mt-20";

  // ---- Day summary (the totals footer) ----
  // Shared with the pinned header above the planner (see DayHeader): two copies
  // of this arithmetic would eventually disagree, and a calendar quoting two
  // different totals for one day is worse than either being wrong.
  const {
    revenue: dayRevenue,
    doneRevenue,
    toComeRevenue,
    pendingRevenue,
    unpricedCount,
    noShowCount,
    blockedMin,
    tips: dayTips,
  } = dayTotals(rows);
  // "N to fill" per bucket, from the same display-only targets the gauge uses.
  const fillables = categories
    .filter((c) => c.target !== null)
    .map((c) => ({
      id: c.id,
      name: c.name,
      left: Math.max(0, c.target! - (counts.byId.get(c.id) ?? 0)),
    }));
  const allFull = fillables.length > 0 && fillables.every((f) => f.left === 0);
  const showSummary = counts.all > 0 || fillables.length > 0 || blockedMin > 0;

  return (
    <div className={standalone ? "" : "mt-4 border-t border-subtle pt-4"}>
      {/* In DAY view the pager heading above already IS this date, and the
          planner owns the whole card - so no repeated title, and no divider
          separating it from a grid that isn't there. */}
      <div
        className={cn(
          "mb-3 flex items-baseline gap-3",
          standalone ? "justify-end" : "justify-between",
        )}
      >
        {!standalone && <h3 className="font-display text-base">{title}</h3>}
        <DayGauge count={shownCount} target={shownTarget} />
      </div>

      {banner}

      {/* Category filter: retunes the gauge AND the planner below, so "just
          retwists" shows him the retwist bookings, not only their count. */}
      {showChips && (
        <div
          // Opt this strip out of the day swipe: it scrolls horizontally
          // itself, so a sideways drag here already means something.
          data-noswipe
          className="mb-3 flex gap-1.5 overflow-x-auto pb-1"
          role="group"
          aria-label="Filter this day by service"
        >
          <CategoryChip
            label="All"
            count={counts.all}
            target={sumTargets(chipCategories, counts)}
            active={activeFilter === null}
            onClick={() => setCategoryFilter(null)}
          />
          {chipCategories.map((c) => (
            <CategoryChip
              key={c.id}
              label={c.name}
              count={counts.byId.get(c.id) ?? 0}
              target={c.target}
              active={activeFilter === c.id}
              onClick={() =>
                setCategoryFilter((cur) => (cur === c.id ? null : c.id))
              }
            />
          ))}
        </div>
      )}

      {/* Barber actions (native booking only). */}
      {isNative && (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onAddAt(DEFAULT_START_HOUR)}
            className={cn(ROW_BTN, "bg-gold/15 text-gold hover:bg-gold/25")}
          >
            + New appointment
          </button>
          <WalkInBar staff={staff} toast={toast} onRecorded={onChanged} timezone={timezone} />
          <button
            type="button"
            onClick={onBlock}
            className={cn(
              ROW_BTN,
              "border border-subtle text-muted hover:text-offwhite",
            )}
          >
            Block off time
          </button>
          {onOfferToTier && (
            <button
              type="button"
              onClick={onOfferToTier}
              className={cn(ROW_BTN, "border border-subtle text-muted hover:text-offwhite")}
            >
              Offer to a tier
            </button>
          )}
          <WaitlistShortcut count={waitingCount} onOpen={onOpenWaitlist} />
        </div>
      )}

      <motion.div
        ref={listRef}
        variants={staggerContainer}
        initial="hidden"
        animate="show"
        className="flex flex-col"
      >
        {hourRows.map((item) => {
          // An hour sitting fully inside a block is NOT open - don't invite a
          // booking into it. One slim band covers the whole covered run.
          // `data-hour` is the hour a row STARTS at - a band's first hour -
          // which is how the scroll to "now" finds its row.
          if (item.kind === "blocked") {
            return (
              <motion.div
                key={`blocked-${item.hour}`}
                data-hour={item.hour}
                variants={fadeUp}
                className={cn(
                  "flex gap-3 border-b border-subtle py-2 last:border-b-0",
                  rowScrollMargin,
                )}
              >
                <div className="w-14 shrink-0 pt-0.5 text-right text-[11px] font-medium text-muted">
                  {formatHour(item.hour)}
                </div>
                <div className="min-w-0 flex-1">
                  <div
                    className={cn(
                      "flex items-center gap-2 rounded-md border-l-2 border-charcoal-600 py-1 pl-2 text-[11px] text-muted/50",
                      BLOCK_STRIPES,
                    )}
                  >
                    {item.allDay
                      ? "blocked all day"
                      : `blocked until ${timeFmt.format(new Date(item.endIso))}`}
                  </div>
                </div>
              </motion.div>
            );
          }
          const h = item.hour;
          const slot = (byHour.get(h) ?? []).sort((a, b) => a.start.localeCompare(b.start));
          // The room this hour has left, at the minute it starts - for EVERY
          // hour. An hour with nothing STARTING in it can still be inside a
          // long appointment, and its "+" used to book over it.
          const openAt = isNative ? firstOpenMinute(busy, h, chairIds) : null;
          return (
            <motion.div
              key={h}
              data-hour={h}
              variants={fadeUp}
              className={cn(
                "flex gap-3 border-b border-subtle py-2 last:border-b-0",
                rowScrollMargin,
              )}
            >
              <div className="w-14 shrink-0 pt-0.5 text-right text-[11px] font-medium text-muted">
                {formatHour(h)}
              </div>
              <div className="min-w-0 flex-1">
                {slot.length === 0 ? (
                  isNative && openAt === null ? (
                    // Every chair is taken through this hour by something that
                    // started earlier: nothing to add here.
                    <div className="py-1 text-xs text-muted/40">— booked —</div>
                  ) : isNative && openAt !== null && openAt > h * 60 ? (
                    <button
                      type="button"
                      onClick={() => onAddAt(h, true, openAt - h * 60)}
                      className="group flex w-full items-center gap-2 py-1 text-xs text-muted transition-colors hover:text-gold"
                    >
                      <span className="flex h-5 w-5 items-center justify-center rounded-full border border-subtle text-muted transition-colors group-hover:border-gold/50 group-hover:text-gold">
                        +
                      </span>
                      <span>Add at {clockLabel(openAt)}</span>
                    </button>
                  ) : isNative ? (
                    // A "+" bubble to add an appointment at this open hour.
                    <button
                      type="button"
                      onClick={() => onAddAt(h, true)}
                      className="group flex w-full items-center gap-2 py-1 text-xs text-muted/40 transition-colors hover:text-gold"
                    >
                      <span className="flex h-5 w-5 items-center justify-center rounded-full border border-subtle text-muted transition-colors group-hover:border-gold/50 group-hover:text-gold">
                        +
                      </span>
                      <span className="opacity-0 transition-opacity group-hover:opacity-100">
                        Add appointment
                      </span>
                    </button>
                  ) : (
                    <div className="py-1 text-xs text-muted/40">— open —</div>
                  )
                ) : (
                  <div className="flex flex-col gap-1.5">
                    {slot.map((r) => (
                      <AppointmentBlock
                        key={r.id}
                        row={r}
                        // Show the time RANGE so the barber sees how long each
                        // cut runs. Guard the cases that specifically hit synced/
                        // manual visits: no end, or a zero-length end (== start) -
                        // both fall back to just the start time (no bogus "2–2").
                        timeLabel={
                          isAllDayBlock(r)
                            ? "All day"
                            : r.end && r.end !== r.start
                              ? `${timeFmt.format(new Date(r.start))}–${timeFmt.format(new Date(r.end))}`
                              : timeFmt.format(new Date(r.start))
                        }
                        toast={toast}
                        onChanged={onChanged}
                        canBookAgain={isNative}
                        chairName={chairNameFor(r, chairs)}
                        startLabel={timeFmt.format(new Date(r.start))}
                      />
                    ))}
                    {openAt !== null && (
                      <button
                        type="button"
                        onClick={() => onAddAt(h, true, openAt - h * 60)}
                        className="group flex w-full items-center gap-2 py-1 text-xs text-muted transition-colors hover:text-gold"
                      >
                        <span className="flex h-5 w-5 items-center justify-center rounded-full border border-subtle text-muted transition-colors group-hover:border-gold/50 group-hover:text-gold">
                          +
                        </span>
                        {/* Said out loud, not on hover: a phone has no hover,
                            and the time is what makes the gap worth tapping. */}
                        <span>Add at {clockLabel(openAt)}</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            </motion.div>
          );
        })}
      </motion.div>

      {/* ---- Day totals: what the day is worth, and what's left to fill ---- */}
      {showSummary && (
        <div className="mt-4 overflow-hidden rounded-xl border border-gold/25 bg-gradient-to-br from-gold/10 via-charcoal-800/60 to-charcoal-800/30">
          <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2 px-4 pb-2 pt-3">
            <div>
              <p className="text-[10px] uppercase tracking-wide text-muted">
                On the books
              </p>
              <p className="font-display text-2xl tabular-nums text-gold">
                ${Math.round(dayRevenue).toLocaleString()}
              </p>
              <p className="mt-0.5 text-[11px] tabular-nums text-muted">
                {doneRevenue > 0 || toComeRevenue > 0 ? (
                  <>
                    <span className="text-emerald-soft">
                      ${Math.round(doneRevenue).toLocaleString()} done
                    </span>
                    {" · "}${Math.round(toComeRevenue).toLocaleString()} to come
                  </>
                ) : (
                  "nothing booked yet"
                )}
                {unpricedCount > 0 &&
                  ` · ${unpricedCount} unpriced`}
                {pendingRevenue > 0 &&
                  ` · +$${Math.round(pendingRevenue).toLocaleString()} awaiting approval`}
                {dayTips > 0 && (
                  <span className="text-emerald-soft">
                    {` · + $${Math.round(dayTips).toLocaleString()} tips`}
                  </span>
                )}
              </p>
            </div>
            <div className="text-right text-[11px] text-muted">
              <p className="text-sm text-offwhite">
                <span className="font-semibold tabular-nums">{counts.all}</span>{" "}
                {counts.all === 1 ? "appointment" : "appointments"}
              </p>
              {noShowCount > 0 && (
                <p className="text-danger-soft">
                  {noShowCount} no-show{noShowCount === 1 ? "" : "s"} — earned $0
                </p>
              )}
              {blockedMin > 0 && <p>{fmtDuration(blockedMin)} blocked off</p>}
            </div>
          </div>
          {fillables.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 border-t border-gold/15 px-4 py-2.5">
              <span className="mr-1 text-[10px] uppercase tracking-wide text-muted">
                To fill
              </span>
              {allFull ? (
                <span className="rounded-md border border-emerald-soft/40 bg-emerald-soft/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-soft">
                  Every target hit — the day is full ✦
                </span>
              ) : (
                fillables.map((f) =>
                  f.left === 0 ? (
                    <span
                      key={f.id}
                      className="rounded-md border border-emerald-soft/40 bg-emerald-soft/10 px-2.5 py-0.5 text-[11px] tabular-nums text-emerald-soft"
                    >
                      {f.name} full ✓
                    </span>
                  ) : (
                    <span
                      key={f.id}
                      className="rounded-md border border-gold/40 bg-gold/10 px-2.5 py-0.5 text-[11px] tabular-nums text-gold"
                    >
                      {f.name} · {f.left} to fill
                    </span>
                  ),
                )
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// Preset "come early" nudge messages (the pilot barber's own words). Custom
// text is capped at 140 chars to match the server's zod limit.
// A function of the shop's words rather than a module constant: one preset names
// the workspace, and a module-level constant has no vocabulary to read.
const nudgePresets = (v: BusinessVocabulary): string[] => [
  "I'm running 15 min ahead — come early if you can",
  "Running about 20 min behind, no rush",
  `${cap(v.stationNoun)}'s open, pull up whenever`,
];
const NUDGE_MAX_LEN = 140;

/** Pencil. Inherits currentColor so it matches whatever button hosts it. */
/**
 * Shared sizing for the barber action row.
 *
 * 44px on phones is the touch-target floor the rest of the app already keeps;
 * these four controls sit in one row and read as one group, so they take it
 * together - a lone 44px control beside three 28px ones looks like a mistake.
 * The floor holds through TABLET too - 768px is a touch device, so relaxing at
 * `sm` would drop the target exactly where fingers still use it. Only real
 * pointer widths (`lg` and up) step down to the dashboard's usual 36px.
 */
const ROW_BTN =
  "inline-flex h-11 items-center justify-center rounded-lg px-3 text-xs " +
  "font-medium transition-colors lg:h-9";

/**
 * WAITLIST SHORTCUT.
 *
 * A barber looking at a thin day wants the waitlist NOW - it was two taps away
 * behind a tab, and the panel that advertised it is hidden entirely when the
 * list is empty. This puts it in the action row where the day is being worked.
 *
 * The badge counts WAITING only. CONTACTED people have already been reached,
 * and BOOKED/REMOVED/EXPIRED are done - counting any of them would send the
 * barber to a board with fewer people on it than the badge promised.
 */
function WaitlistShortcut({ count, onOpen }: { count: number; onOpen: () => void }) {
  // Past 99 the exact number stops being actionable and starts breaking the
  // row's width at 320px, so it caps.
  const shown = count > 99 ? "99+" : String(count);
  // Em dash, like every other user-facing string in the app (code comments
  // keep ASCII). Reads as one sentence to a screen reader.
  const label =
    count === 0
      ? "Open waitlist — nobody waiting."
      : `Open waitlist — ${count} waiting.`;

  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={label}
      title={label}
      className={cn(
        ROW_BTN,
        "group relative w-11 shrink-0 gap-1.5 border px-0 lg:w-auto lg:px-3",
        count > 0
          ? "border-gold/40 bg-gold/10 text-gold hover:bg-gold/20"
          : "border-subtle text-muted hover:border-gold/50 hover:text-gold",
      )}
    >
      <ClockIcon />
      {/* Phones show the count as a corner badge over a square icon button;
          from `sm` up the row has room to spell it out inline. */}
      {count > 0 && (
        <span
          aria-hidden
          className="absolute -right-1 -top-1 min-w-[1.15rem] rounded-full bg-primary px-1 text-[10px] font-bold leading-[1.15rem] text-on-primary lg:hidden"
        >
          {shown}
        </span>
      )}
      <span aria-hidden className="hidden lg:inline">
        Waitlist{count > 0 ? ` · ${shown}` : ""}
      </span>
    </button>
  );
}

/** Clock face - "people waiting on time to open up". */
function ClockIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-4 w-4 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </svg>
  );
}

function ChevronDownIcon() {
  return (
    <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor"
         strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

function NoteIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-3 w-3 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Z" />
      <path d="M14 3v6h6" />
      <path d="M8 13h8M8 17h5" />
    </svg>
  );
}

function PencilIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-3.5 w-3.5 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  );
}

// Shared card language (name wrapping + initials) - see appointmentCardStyles.
// The card is PRESENTATION-only work: statuses, permissions and every action
// handler below are exactly as they were.
// Exported for tests: the collapsed-card contract (time, who, service,
// colour, status) is the thing Drick asked for and the thing a future density
// pass would quietly undo.
export function AppointmentBlock({
  row,
  timeLabel,
  toast,
  onChanged,
  canBookAgain = false,
  chairName = null,
  startLabel = null,
}: {
  row: AgendaRow;
  timeLabel: string;
  toast: Toast;
  onChanged: () => void;
  /** Its sheet offers "Book again" (the calendar's form is there to answer). */
  canBookAgain?: boolean;
  /** Who this booking is with, when the calendar shows more than one person. */
  chairName?: string | null;
  /** The start alone ("9:00 AM"), for "No-show at 9:00 AM" before it opens. */
  startLabel?: string | null;
}) {
  const vocab = useVocab();
  const [pending, start] = useTransition();
  const [seriesMenu, setSeriesMenu] = useState(false);
  const [nudgeMenu, setNudgeMenu] = useState(false);
  // ONE sheet for this row. The value is which view it opens on; null = closed.
  // Opened through the calendar's SheetHost when there is one, so the sheet
  // outlives this card being remounted in another hour.
  const [sheet, setSheet] = useState<SheetView | null>(null);
  const host = useContext(SheetHost);
  const renderSheet = (view: SheetView, live: AgendaRow, close: () => void) => (
    <AppointmentSheet
      row={live}
      toast={toast}
      initialView={view}
      onClose={close}
      onChanged={onChanged}
      canBookAgain={canBookAgain}
    />
  );
  const openSheet = (view: SheetView) => (host ? host(row, view, renderSheet) : setSheet(view));
  const hasNote = Boolean(row.clientNote || row.notes?.trim());
  // A native block opens its own sheet (BlockEditSheet) - hosted like the
  // appointment sheet, so a poll that remounts this card does not close it.
  const [blockSheet, setBlockSheet] = useState(false);
  const renderBlockSheet = (_view: SheetView, live: AgendaRow, close: () => void) => (
    <BlockEditSheet blockId={live.id} onClose={close} onChanged={onChanged} toast={toast} />
  );
  const openBlockSheet = () => (host ? host(row, "detail", renderBlockSheet) : setBlockSheet(true));
  /**
   * COLLAPSED BY DEFAULT. A day with eight cuts used to be eight full cards of
   * service lines and button rows, which is a lot of scrolling to answer "who
   * is in at 2". Collapsed, a row is the three things that make a schedule
   * readable — when, who, and what state it is in — and everything else is one
   * tap away. A REQUEST is the exception: it is asking the barber for
   * something, so it opens already expanded with Approve/Decline in reach.
   */
  const [expanded, setExpanded] = useState(row.status === "pending");
  const [customNudge, setCustomNudge] = useState("");
  // Skip = dismiss for THIS render only; the reward stays ready and the prompt
  // returns on reload (deliberate - skipping never consumes anything).
  const [rewardSkipped, setRewardSkipped] = useState(false);
  // 🔴 ONE APPLY, ONE REDEMPTION. Kept across an unknown outcome (no answer,
  // a 5xx), so tapping Apply again is the same redemption - never a second
  // reward off a client holding punches for two. Bound to the reward.
  const applyTap = useRef<{ rewardId: string; id: string } | null>(null);
  // Non-null = this row was cancelled in THIS session (from the card or from
  // its sheet) and the way back is still on offer. Held outside the card
  // (undoCancel.ts) so paging to another day and back does not drop it.
  const undoUntil = useUndoOffer(row.id);
  const undoLive = useUndoWindow(undoUntil);
  // Undo lives in the expanded card. Open it when the way back is on offer, so
  // a card remounted collapsed (paging away and back) still shows it.
  const undoShowable = undoLive && row.status === "canceled";
  useEffect(() => {
    if (undoShowable) setExpanded(true);
  }, [undoShowable]);
  // One shared table (appointmentCardStyles) so this card and the appointment
  // sheet can never describe the same booking two different ways.
  const pill = appointmentStatusPill({
    status: row.status,
    checkInStatus: row.checkInStatus,
    etaMinutes: row.etaMinutes,
    runningLate: row.runningLate,
  });
  const canAct = row.source === "appointment" && row.status === "upcoming";
  // 🔴 A no-show only once the start has come (the server refuses earlier:
  // engines/noShowUndo.ts). A future booking marked one by a misclick used to
  // charge a kept card the no-show fee at once. Before the start the card says
  // when it opens rather than hiding the button: "where did No-show go?" was a
  // real barber's question at 8:54 for a 9:00 booking. A timer flips it at the
  // start, so the card never waits on the next poll to offer it.
  const noShowOpen = useHasPassed(new Date(row.start).getTime());
  // Two taps: the first arms it ("Confirm no-show"), the second marks it. A
  // stray tap on a busy card no longer ends a booking.
  const [confirmNoShow, setConfirmNoShow] = useState(false);
  // Cancel on a booking that already ENDED asks first (cancelOrAsk below).
  type CancelKind = "single" | "this" | "future" | "all";
  const [cancelPastAsk, setCancelPastAsk] = useState<CancelKind | null>(null);
  // A ref, not just `pending`: a double tap lands before the transition shows.
  const cancelBusy = useRef(false);
  useEffect(() => {
    if (!confirmNoShow) return;
    const t = setTimeout(() => setConfirmNoShow(false), 5000);
    return () => clearTimeout(t);
  }, [confirmNoShow]);
  // A PENDING request (request-before-booking) gets Approve / Decline instead.
  const canApprove = row.source === "appointment" && row.status === "pending";
  const isRecurring = Boolean(row.seriesId);

  // Blocked-off time: a calm hatched band (no client/service/actions). The
  // reason rides in clientName; a synced Acuity block says where it came from.
  // The covered hours below this card get continuation strips (DayPlanner), so
  // the card itself just needs to read clearly: when, how long, why.
  if (row.source === "block") {
    const durMin =
      row.end && row.end > row.start
        ? Math.round((Date.parse(row.end) - Date.parse(row.start)) / 60_000)
        : null;
    // The Acuity badge already says where a synced block came from; a custom
    // reason ("Lunch + bank run") gets its own line so a narrow screen never
    // truncates it into nothing.
    const reason = row.clientName === "Blocked in Acuity" ? "" : row.clientName || "";
    // Duration rides INSIDE the identity pill rather than beside it. Three
    // separate chips (11h / Blocked / Unblock) crowded the right edge of every
    // band, and "how long" is a property of the block, not a second fact.
    const durSuffix = durMin !== null ? ` · ${fmtDuration(durMin)}` : "";
    const dupeCount = row.duplicateCount ?? 1;
    return (
      <div
        className={cn(
          "flex flex-col gap-0.5 rounded-lg border border-subtle border-l-2 border-l-charcoal-600 bg-charcoal-800/30 px-3 py-2 text-xs",
          BLOCK_STRIPES,
        )}
      >
        <div className="flex items-center gap-2.5">
          <span className="min-w-0 truncate tabular-nums text-muted">{timeLabel}</span>
          <span className="ml-auto flex shrink-0 items-center gap-1.5">
            {/* The external calendar holds several identical blocks for this
                span. One band with a count, rather than N bands nobody can tell
                apart - and it has to be VISIBLE, not silent, because the count
                is the only sign there is more than one thing to delete over
                there. */}
            {dupeCount > 1 && (
              <span
                title={`${dupeCount} identical blocks in the connected calendar`}
                className="rounded-full bg-charcoal-700 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-muted"
              >
                ×{dupeCount}
              </span>
            )}
            {row.syncedExternal ? (
              <span className="rounded-md bg-info-soft/15 px-2 py-0.5 text-[10px] font-medium tabular-nums text-info-soft">
                Acuity{durSuffix}
              </span>
            ) : (
              <span className="rounded-md bg-charcoal-700 px-2 py-0.5 text-[10px] font-medium tabular-nums text-muted">
                Blocked{durSuffix}
              </span>
            )}
            {/* Open, right on the band: the block's sheet shows what it is and
                the save it came from, changes its note or hours, and removes it
                (or its whole group) - asking first. It used to be a one-tap
                "Unblock" that gave a day off away with no question at all. */}
            {!row.syncedExternal && (
              <button
                type="button"
                onClick={openBlockSheet}
                aria-label={`Open block ${timeLabel}`}
                data-qa="block-open"
                className="rounded-md border border-subtle-strong px-2.5 py-1 text-[11px] font-medium text-offwhite/85 transition-colors hover:bg-charcoal-700/60"
              >
                Edit
              </button>
            )}
          </span>
        </div>
        {(row.blockServiceIds?.length ?? 0) > 0 && row.blockScope && (
          <p data-qa="block-scope-line" className="min-w-0 text-[11px] text-muted [overflow-wrap:anywhere]">
            {row.blockScope}. Other services stay bookable.
          </p>
        )}
        {reason && reason !== "Blocked" && (
          <p className="truncate font-medium text-offwhite/75">{reason}</p>
        )}
        {/* Say WHY there's no button here, instead of leaving a dead band that
            looks identical to a removable one. */}
        {row.syncedExternal && (
          <p className="text-[10px] text-muted">
            {dupeCount > 1
              ? // Say it plainly: the band is one row now, but deleting one
                // block over there still leaves the others behind.
                `${dupeCount} identical blocks in Acuity — removing one leaves the rest.`
              : "Remove this in Acuity — it syncs back."}
          </p>
        )}
        {blockSheet && renderBlockSheet("detail", row, () => setBlockSheet(false))}
      </div>
    );
  }

  function act(
    fn: (id: string) => Promise<{ ok: boolean; error?: string; message?: string; party?: number }>,
    label: string,
  ) {
    start(async () => {
      const res = await fn(row.id);
      // A group request is answered as one: say that it was everyone.
      const said =
        res.party !== undefined && res.party > 1 ? `${label} the whole group (${res.party})` : label;
      // The server's own sentence first: it knows WHY (Drick, 2026-10-27 - a
      // no-show refused a day after the visit read "Couldn't update").
      toast(
        res.ok ? said : (res.message ?? ACT_REFUSAL[res.error ?? ""] ?? "Couldn't update"),
        res.ok ? "success" : "error",
      );
      if (res.ok) onChanged();
    });
  }

  /**
   * Mark no-show from the card, and SAY what the kept card did - charged,
   * declined, or why nothing was - instead of a bare "Marked no-show" whatever
   * happened (the sheet already does; this card did not).
   */
  function markNoShow() {
    start(async () => {
      let res: Awaited<ReturnType<typeof noShowAppointmentAction>>;
      try {
        res = await noShowAppointmentAction(row.id);
      } catch {
        res = { ok: false };
      }
      if (!res.ok) {
        toast(res.message ?? ACT_REFUSAL[res.error ?? ""] ?? "Couldn't update", "error");
        // The row may have moved on under us (finished, cancelled): show it.
        onChanged();
        return;
      }
      if (res.card) {
        const said = describeNoShowChargeResult(res.card, null);
        toast(`Marked no-show. ${said.text}`, said.tone === "good" ? "success" : "info");
      } else {
        toast("Marked no-show", "success");
      }
      onChanged();
    });
  }

  /**
   * Cancel, with a way back.
   *
   * The undo is offered on the ROW rather than in a toast: a toast is gone in
   * three seconds and takes the only way back with it, while the cancelled card
   * is still sitting right there being the thing the barber is looking at. It's
   * deliberately scoped to a cancel THEY just did in this session - an old
   * cancelled row gets Remove, not Undo, because "undo" on something you did
   * last Tuesday isn't an undo.
   */
  // 🔴 CANCEL ON A BOOKING THAT ALREADY ENDED ASKS FIRST. The sweep now leaves
  // a booking BOOKED for a day after its end (NO_SHOW_WINDOW_MS) so a no-show
  // can still be marked - and Cancel sits right beside No-show on it. A barber
  // cancel refunds any deposit and emails the client; a no-show does neither.
  // So past the end, Cancel shows a confirm on the card offering Mark no-show
  // and Cancel anyway. The server stays permissive. Before the end: one tap.

  function runCancel(kind: CancelKind) {
    if (kind === "single") cancelWithUndo();
    else cancelScope(kind);
  }

  function cancelOrAsk(kind: CancelKind) {
    if (appointmentEnded(row.end)) {
      setSeriesMenu(false);
      setConfirmNoShow(false);
      setCancelPastAsk(kind);
      return;
    }
    runCancel(kind);
  }

  function answerCancelPast(choice: "no_show" | "cancel") {
    const kind = cancelPastAsk;
    if (!kind || cancelBusy.current) return;
    cancelBusy.current = true;
    setCancelPastAsk(null);
    try {
      if (choice === "no_show") {
        // A kept card: the sheet asks charge or no fee, with its figure.
        if (row.cardKept) openSheet("no_show");
        else markNoShow();
      } else runCancel(kind);
    } finally {
      cancelBusy.current = false;
    }
  }

  function cancelWithUndo() {
    start(async () => {
      const res = await cancelAppointmentAction(row.id);
      if (!res.ok) {
        toast("Couldn't cancel", "error");
        return;
      }
      toast("Canceled", "success");
      offerUndo(row.id);
      onChanged();
    });
  }

  function undoCancel() {
    start(async () => {
      const res = await restoreAppointmentAction(row.id);
      if (res.ok) {
        withdrawUndo(row.id);
        toast("Booking restored", "success");
        onChanged();
        return;
      }
      // Say WHICH no. "Couldn't undo" tells a barber whose slot was just
      // claimed nothing about what to do next.
      toast(UNDO_FAILURES[res.error ?? ""] ?? "Couldn't undo that", "error");
      // The slot is gone or the row moved on: stop offering a button that
      // cannot work, and re-read so the calendar shows whatever is true now.
      withdrawUndo(row.id);
      onChanged();
    });
  }

  function sendNudge(body: string) {
    const trimmed = body.trim().slice(0, NUDGE_MAX_LEN);
    if (!trimmed) return;
    setNudgeMenu(false);
    setCustomNudge("");
    start(async () => {
      const res = await nudgeAppointmentAction(row.id, trimmed);
      if (!res.ok) {
        // The menu closed up front (so a preset can't go twice); a failure
        // puts the typed message back instead of making him retype it.
        if (res.error !== "nudge_limit") {
          setCustomNudge(trimmed);
          setNudgeMenu(true);
        }
        toast(
          res.error === "nudge_limit"
            ? "Nudge limit reached for this appointment"
            : "Couldn't send the nudge",
          "error",
        );
        return;
      }
      toast(
        res.delivered ? "Nudge sent" : "Logged — their notifications are off",
        res.delivered ? "success" : "error",
      );
      onChanged();
    });
  }

  function cancelScope(scope: "this" | "future" | "all") {
    if (!row.seriesId) return;
    start(async () => {
      const res = await cancelSeriesAction(
        row.seriesId!,
        scope,
        scope === "all" ? undefined : row.id,
      );
      setSeriesMenu(false);
      toast(res.ok ? "Canceled" : "Couldn't cancel", res.ok ? "success" : "error");
      if (res.ok) onChanged();
    });
  }

  // Service colour: the barber's explicit choice, else a deterministic one
  // derived from the service name. Never null for a row that HAS a service,
  // because an unset palette is what made the whole feature look broken.
  const colorHex = resolveServiceColor({
    explicitKey: row.serviceColor,
    serviceName: row.serviceName,
  }).hex;
  const durMin =
    row.end && row.end > row.start
      ? Math.round((Date.parse(row.end) - Date.parse(row.start)) / 60_000)
      : null;
  return (
    <div
      className={cn(
        // Studio density (Drick, 20 a day): two lines, ~64px, where the card
        // was three lines and an avatar at ~107px. A full day is a scroll,
        // not a wall; everything the collapsed card promised is still on it.
        "rounded-lg border border-subtle bg-charcoal-800 px-3 py-2.5 transition-colors duration-150 ease-out hover:border-subtle-strong",
        colorHex && "border-l-[3px]",
        row.status === "canceled" && "opacity-60",
      )}
      style={colorHex ? { borderLeftColor: colorHex } : undefined}
    >
      {/* WHO + status, and the toggle. The name is the one fact this card
          exists to show: wraps naturally, never truncates - "Ab…" is how
          double-books happen. Tapping opens the rest of the card in place;
          the sheet (contact, payment, history) is one more tap from inside.
          🔴 The button is one text line tall, so its ::after stretches the
          tap area over the whole collapsed card (44px+), the service line
          included. Anything clickable below it sits above that layer. */}
      <div className="relative flex items-start gap-2">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        aria-label={`${expanded ? "Collapse" : "Expand"} appointment for ${row.clientName || "this client"}`}
        className="flex min-w-0 flex-1 items-start text-left after:absolute after:-inset-x-3 after:-bottom-8 after:-top-2.5 after:rounded-lg"
      >
        {/* The chip rides WITH the name (Drick: "in the name it should say
            after hour"), wrapping under it rather than squeezing it. */}
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
          <span className={cn(NAME_WRAP_CLS, "text-[15px] leading-[22px]")}>
            {row.clientName || "Client"}
            {/* Which Mike: the handle a first-name-only client gave instead of
                a last name. Plain text - this whole line is the expand toggle. */}
            {row.clientInstagram && (
              <span className="ml-1.5 text-sm font-normal text-muted">@{row.clientInstagram}</span>
            )}
          </span>
          {row.special && <SpecialChip afterHours={row.afterHours} premium={row.premium} />}
          {/* Booked over another appointment on purpose ("Book anyway"). By
              the name, like the special chip, so it is seen before anything
              else about the card. Theme token, not a raw palette class. */}
          {row.doubleBooked && (
            <span
              data-testid="double-booked-chip"
              title="You booked this over another appointment on purpose"
              className="shrink-0 rounded-full bg-danger-soft/15 px-1.5 py-0.5 text-[10px] font-medium text-danger-soft"
            >
              Double-booked
            </span>
          )}
        </span>
      </button>
        <span
          className={cn(
            "mt-0.5 shrink-0 rounded-md px-2 py-0.5 text-[10px] font-semibold",
            pill.cls,
          )}
        >
          {pill.label}
        </span>
        <span
          aria-hidden
          className={cn(
            "mt-0.5 shrink-0 text-muted transition-transform duration-150 ease-out",
            expanded && "rotate-180",
          )}
        >
          <ChevronDownIcon />
        </span>
      </div>

      {/* 🔴 THE SERVICE NAME IS NOT BEHIND THE TAP. It used to be: this whole
          line sat inside `expanded`, so a collapsed card showed when, who and
          a status pill, and "what am I actually doing at 2pm" cost a tap per
          appointment. Drick asked for it back after comparing with Acuity.
          What stays hidden is what actually made the day an unscrollable wall
          - the price, the duration and six buttons. The time rides at the
          front of this line ("1:15–1:45 PM · Haircut"), as on the board. */}
      <p
        data-testid="service-line"
        className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted"
      >
        <span className="whitespace-nowrap tabular-nums text-offwhite/80">{timeLabel}</span>
        {/* WHO IT IS WITH, on a calendar several people share. Straight after
            the time, ahead of the service: "2:00 with Joe" is the question a
            shared calendar gets asked. Never rendered for a one-person shop. */}
        {chairName && (
          <span
            data-testid="chair-chip"
            className="max-w-[9rem] shrink-0 truncate rounded-full bg-charcoal-700 px-2 py-0.5 text-[11px] font-medium text-offwhite/85"
          >
            {chairName}
          </span>
        )}
        {/* The dot travels WITH the service name: as separate wrap items, an
            expanded card (" · 30m · $35") left the dot alone on the time line. */}
        <span className="flex min-w-0 items-center gap-1.5">
        {colorHex && (
          <span
            aria-hidden
            className="inline-block h-2 w-2 shrink-0 rounded-full"
            style={{ backgroundColor: colorHex }}
          />
        )}
        <span className="min-w-0 [overflow-wrap:anywhere]">
          {row.serviceName ?? "Appointment"}
          {/* The add-ons the customer picked, written the way an Acuity
              booking already reads ("Haircut + Hot towel"). The duration and
              price below already include them. */}
          {(row.addOns ?? []).map((a) => ` + ${a.name}`).join("")}
          {/* Duration and price stay behind the tap - they are reference, not
              the at-a-glance fact, and they are what crowded the line. */}
          {expanded && durMin !== null && ` · ${fmtDuration(durMin)}`}
          {expanded && row.price != null && ` · $${row.price.toFixed(0)}`}
        </span>
        </span>
        {isRecurring && (
          <span
            title="Repeat appointment"
            className="shrink-0 rounded-full bg-gold/15 px-1.5 py-0.5 text-[10px] font-medium text-gold"
          >
            ↻ Repeats
          </span>
        )}
        {/* A NOTE IS WAITING (X, Drick): the client wrote something when
            they booked, or there's a note on the booking. Only that it
            exists - the words are one tap away in the details, so the card
            stays one line tall. */}
        {hasNote && (
          <button
            type="button"
            onClick={() => openSheet("detail")}
            data-testid="note-chip"
            aria-label={`Read the note on ${row.clientName || "this client"}'s appointment`}
            // Above the card's stretched tap layer (see the toggle's ::after).
            className="relative z-10 inline-flex shrink-0 items-center gap-1 rounded-full bg-gold/15 px-1.5 text-[10px] font-medium leading-4 text-gold transition-colors duration-150 ease-out hover:bg-gold/25"
          >
            <NoteIcon />
            {row.clientNote ? "Client note" : "Note"}
          </button>
        )}
        {/* Booked in Acuity/Square, mirrored here. Says both "this time is
            taken for online booking" and "manage it where it was made". */}
        {row.syncedExternal && (
          <span
            title="Booked on your other platform (Acuity/Square). It blocks this time for online booking — change or cancel it there."
            data-testid="source-badge"
            className="shrink-0 rounded-full bg-info-soft/15 px-1.5 py-0.5 text-[10px] font-medium text-info-soft"
          >
            Synced
          </span>
        )}
      </p>

      {/* Everything from here down is the expanded card: reference and
          actions, which is what made the collapsed list unscrollable. */}
      {expanded && (
      <>

      {/* SOURCE, not status. A synced booking is just as booked as a native
          one; what differs is who OWNS it. ChairBack has no outbound
          appointment API, so editing it here would desynchronize the two
          systems - the barber is sent to the system that actually owns it. */}
      {row.syncedExternal && (
        <div className="mt-3 rounded-lg border border-info-soft/30 bg-info-soft/5 px-3 py-2">
          <p className="text-[11px] text-info-soft">
            Booked in Acuity. Change or cancel it there — this card mirrors it so the
            time stays blocked here.
          </p>
          <a
            href="https://secure.acuityscheduling.com/appointments.php"
            target="_blank"
            rel="noopener noreferrer"
            className={cn(
              BTN_BASE,
              "mt-2 border border-info-soft/40 text-info-soft hover:bg-info-soft/10",
            )}
          >
            Edit in Acuity
          </a>
        </div>
      )}

      {canApprove && (
        <div className="mt-3 grid grid-cols-2 gap-2">
          <button
            onClick={() => act(approveAppointmentAction, "Approved")}
            disabled={pending}
            className={cn(BTN_BASE, "border border-emerald-soft/45 bg-emerald-soft/10 font-semibold text-emerald-soft hover:bg-emerald-soft/15")}
          >
            Approve
          </button>
          <button
            onClick={() => act(declineAppointmentAction, "Declined")}
            disabled={pending}
            className={cn(BTN_BASE, "border border-danger-soft/40 text-danger-soft hover:bg-danger-soft/10")}
          >
            Decline
          </button>
        </div>
      )}

      {/* Reward ready - the manual-mode prompt. Apply redeems via the existing
          endpoint; Skip just hides it here (the reward stays available). */}
      {canAct && row.rewardReady && row.clientId && !rewardSkipped && (
        <div className="mt-2 flex flex-col gap-2 rounded-md border border-gold/30 bg-gold/10 px-2.5 py-2 sm:flex-row sm:items-center sm:justify-between">
          {/* Wraps rather than truncating: at 320px "Reward ready - apply Fre…"
              hid the reward's NAME, which is the one fact the prompt exists to
              convey. */}
          <span className="min-w-0 [overflow-wrap:anywhere] text-[11px] leading-snug text-gold">
            Reward ready — apply {row.rewardReady.rewardName} to this visit?
          </span>
          <span className="flex shrink-0 gap-1.5">
            <button
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const rewardId = row.rewardReady!.rewardId;
                  if (applyTap.current?.rewardId !== rewardId) {
                    applyTap.current = {
                      rewardId,
                      id:
                        globalThis.crypto?.randomUUID?.() ??
                        `rd-${Date.now()}-${Math.random().toString(36).slice(2)}`,
                    };
                  }
                  const res = await applyRewardAction(row.clientId!, rewardId, applyTap.current.id).catch(
                    // The phone lost the answer: unknown, like a 5xx.
                    () => ({ ok: false, answered: false }),
                  );
                  if (res.answered) applyTap.current = null;
                  toast(
                    res.ok
                      ? `${row.rewardReady!.rewardName} applied`
                      : res.answered
                        ? "Couldn't apply"
                        : "No answer from ChairBack - tap Apply again. It won't apply twice.",
                    res.ok ? "success" : "error",
                  );
                  if (res.ok) onChanged();
                })
              }
              className="rounded bg-primary px-2 py-0.5 text-[11px] font-semibold text-on-primary disabled:opacity-50"
            >
              Apply
            </button>
            <button
              disabled={pending}
              onClick={() => setRewardSkipped(true)}
              className="rounded border border-subtle px-2 py-0.5 text-[11px] text-muted disabled:opacity-50"
            >
              Skip
            </button>
          </span>
        </div>
      )}

      {/* A cancelled row: the way back, and the way out. Native only - a synced
          Acuity/Square row is managed where it was made. */}
      {row.source === "appointment" && row.status === "canceled" && (
        <div data-qa="canceled-actions" className="mt-3 flex items-center gap-2">
          {undoLive && (
            <button
              type="button"
              onClick={undoCancel}
              disabled={pending}
              className={cn(
                BTN_BASE,
                "flex-1 border border-gold/40 bg-gold/10 text-gold hover:bg-gold/20 disabled:opacity-50",
              )}
            >
              {pending ? "…" : "Undo"}
            </button>
          )}
          <button
            type="button"
            onClick={() => act(dismissAppointmentAction, "Removed from the day")}
            disabled={pending}
            // "Remove" reads like a delete, so say what it actually does. The
            // booking stays in the client's history and in reporting either way.
            title="Hide this from the day. The booking stays in the client's history."
            className={cn(
              BTN_BASE,
              "flex-1 border border-subtle text-muted hover:text-offwhite disabled:opacity-50",
            )}
          >
            {pending ? "…" : "Remove"}
          </button>
        </div>
      )}

      {canAct && (
        <div data-qa="appt-actions" className="mt-3 grid grid-cols-2 gap-2">
          {row.hasPush === false ? (
            <span
              title="This client hasn't allowed notifications, so a nudge won't reach them."
              className={cn(
                BTN_BASE,
                "col-span-2 cursor-default border border-subtle text-muted/60",
              )}
            >
              Notifications off
            </span>
          ) : (row.nudgesSent ?? 0) < (row.nudgeLimit ?? 2) ? (
            <div className="relative col-span-2">
              <button
                onClick={() => setNudgeMenu((v) => !v)}
                disabled={pending}
                className={cn(BTN_BASE, "border border-subtle text-muted hover:text-offwhite")}
              >
                Nudge{(row.nudgesSent ?? 0) > 0 ? " (1 left)" : ""}
              </button>
              {nudgeMenu && (
                <div className="absolute inset-x-0 z-20 mt-1 overflow-hidden rounded-lg border border-subtle bg-charcoal-900 p-1 shadow-lg sm:right-auto sm:w-64">
                  {/* Full column width on a phone: at 256px it ran past the card,
                      and Month view's overflow-hidden cut most of Send off. */}
                  {nudgePresets(vocab).map((preset) => (
                    <button
                      key={preset}
                      onClick={() => sendNudge(preset)}
                      className="block w-full rounded-md px-3 py-2 text-left text-[11px] text-offwhite hover:bg-charcoal-700"
                    >
                      {preset}
                    </button>
                  ))}
                  <div className="mt-1 flex gap-1 border-t border-subtle p-1.5">
                    <input
                      value={customNudge}
                      onChange={(e) => setCustomNudge(e.target.value.slice(0, NUDGE_MAX_LEN))}
                      placeholder="Custom message…"
                      maxLength={NUDGE_MAX_LEN}
                      // text-xs on phones so the global 16px floor in globals.css can catch it:
                      // an ARBITRARY value like text-[11px] cannot be enumerated by a
                      // shared rule, and at 11px iOS zooms the whole agenda on focus.
                      // sm: restores the original 11px from the sm breakpoint up, so the
                      // desktop popover is pixel-identical.
                      className="min-w-0 flex-1 rounded-md border border-subtle bg-charcoal-800 px-2 py-1 text-xs text-offwhite placeholder:text-muted/50 sm:text-[11px]"
                    />
                    <button
                      onClick={() => sendNudge(customNudge)}
                      disabled={!customNudge.trim() || pending}
                      className="rounded-md bg-gold/20 px-2 py-1 text-[11px] font-medium text-gold disabled:opacity-40"
                    >
                      Send
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <span
              className={cn(
                BTN_BASE,
                "col-span-2 cursor-default border border-subtle text-muted/60",
              )}
            >
              Nudged ×2
            </span>
          )}
          {row.checkInStatus !== "arrived" && (
            <button
              onClick={() => act(markArrivedAction, "Marked arrived")}
              disabled={pending}
              className={cn(BTN_BASE, "border border-gold/45 text-gold hover:bg-gold/10")}
            >
              Arrived
            </button>
          )}
          {/* Checkout: the money moment - THE primary action on the card, so
              it's the one solid-gold button. Sits BEFORE Done because that is
              the order the chair runs in: take the money, then finish the cut.
              🔴 Checkout does NOT complete the appointment - Done still does,
              and Done is still where the loyalty punch is earned. */}
          <button
            onClick={() => openSheet("charges")}
            disabled={pending}
            className={cn(
              BTN_BASE,
              row.paid != null
                ? "border border-gold/40 bg-gold/10 font-semibold text-gold"
                : "bg-primary font-semibold text-on-primary hover:bg-primary/90",
            )}
          >
            {row.paid != null ? "Paid ✓" : "Checkout"}
          </button>
          <button
            onClick={() => act(completeAppointmentAction, "Marked done")}
            disabled={pending}
            className={cn(BTN_BASE, "border border-emerald-soft/45 text-emerald-soft hover:bg-emerald-soft/10")}
          >
            Done
          </button>
          {!noShowOpen && (
            <span
              data-testid="card-no-show-later"
              className={cn(BTN_BASE, "cursor-default border border-subtle text-muted/70")}
            >
              No-show at {startLabel ?? timeLabel.split("–")[0]}
            </span>
          )}
          {noShowOpen && (
            <button
              onClick={() => {
                // 🔴 A KEPT CARD: THE BARBER CHOOSES WHETHER TO CHARGE (Eric,
                // 2026-11-28). The card doesn't know the fee, so the sheet
                // opens on the confirm that does: "Mark no-show and charge
                // $25" or "Mark no-show, no fee". Never a charge from here.
                if (row.cardKept) {
                  setConfirmNoShow(false);
                  openSheet("no_show");
                  return;
                }
                if (!confirmNoShow) {
                  setConfirmNoShow(true);
                  return;
                }
                setConfirmNoShow(false);
                markNoShow();
              }}
              disabled={pending}
              data-testid="card-no-show"
              className={cn(
                BTN_BASE,
                confirmNoShow
                  ? "border border-danger-soft/50 text-danger-soft"
                  : "border border-subtle text-muted hover:text-offwhite",
              )}
            >
              {confirmNoShow ? "Confirm no-show" : "No-show"}
            </button>
          )}
          {isRecurring ? (
            <div className="relative">
              <button
                onClick={() => setSeriesMenu((v) => !v)}
                disabled={pending}
                className={cn(BTN_BASE, "border border-danger-soft/40 text-danger-soft hover:bg-danger-soft/10")}
              >
                Cancel ▾
              </button>
              {seriesMenu && (
                <div className="absolute right-0 z-20 mt-1 w-44 overflow-hidden rounded-lg border border-subtle bg-charcoal-900 shadow-lg">
                  <button
                    onClick={() => cancelOrAsk("this")}
                    className="block w-full px-3 py-2 text-left text-[11px] text-offwhite hover:bg-charcoal-700"
                  >
                    Just this one
                  </button>
                  <button
                    onClick={() => cancelOrAsk("future")}
                    className="block w-full px-3 py-2 text-left text-[11px] text-offwhite hover:bg-charcoal-700"
                  >
                    This &amp; all future
                  </button>
                  <button
                    onClick={() => cancelOrAsk("all")}
                    className="block w-full px-3 py-2 text-left text-[11px] text-danger-soft hover:bg-charcoal-700"
                  >
                    The whole series
                  </button>
                </div>
              )}
            </div>
          ) : (
            <button
              onClick={() => cancelOrAsk("single")}
              disabled={pending}
              className={cn(BTN_BASE, "border border-danger-soft/40 text-danger-soft hover:bg-danger-soft/10")}
            >
              Cancel
            </button>
          )}
          {/* EDIT fills the slot beside Cancel. Neutral outline, not gold:
              Checkout is the card's one primary action and a second bright
              button would compete with the money moment. */}
          <button
            onClick={() => openSheet("edit")}
            disabled={pending}
            aria-label={`Edit appointment for ${row.clientName}`}
            className={cn(BTN_BASE, "gap-1.5 border border-subtle text-muted hover:text-offwhite")}
          >
            <PencilIcon />
            Edit
          </button>
        </div>
      )}
      {canAct && cancelPastAsk && (
        <div
          data-testid="card-cancel-past-confirm"
          className="mt-2 flex flex-col gap-2 rounded-lg border border-danger-soft/40 bg-charcoal-900/60 p-3"
        >
          <p className="text-xs leading-relaxed text-offwhite">{CANCEL_PAST_END_COPY}</p>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => answerCancelPast("no_show")}
              disabled={pending}
              className={cn(BTN_BASE, "border border-subtle text-offwhite hover:bg-charcoal-700")}
            >
              Mark no-show
            </button>
            <button
              type="button"
              onClick={() => answerCancelPast("cancel")}
              disabled={pending}
              className={cn(BTN_BASE, "border border-danger-soft/50 text-danger-soft hover:bg-danger-soft/10")}
            >
              Cancel anyway
            </button>
          </div>
          <button
            type="button"
            onClick={() => setCancelPastAsk(null)}
            disabled={pending}
            className="h-11 w-full rounded-lg text-xs font-medium text-muted transition-colors duration-150 ease-out hover:text-offwhite sm:h-9"
          >
            Keep it
          </button>
        </div>
      )}

      {/* The way through to everything the card does not carry: contact,
          the payment story, the client's other visits. Quiet, because the
          card's own actions are the common case and this is the deep one. */}
      <button
        type="button"
        onClick={() => openSheet("detail")}
        aria-label={`Open appointment details for ${row.clientName || "this client"}`}
        className="mt-2 flex h-11 w-full items-center justify-center gap-1.5 rounded-lg border border-subtle text-xs font-medium text-muted transition-colors duration-150 ease-out hover:text-offwhite sm:h-9"
      >
        Full details
      </button>
      </>
      )}

      {/* The appointment sheet: contact, payment truth, editing and the
          chair-side checkout, all behind one dialog. Normally the calendar
          mounts it (SheetHost) with the booking's live row; this is the
          fallback for a card rendered on its own. onChanged refreshes the
          agenda, which is what flips the button to "Paid ✓". */}
      {sheet && renderSheet(sheet, row, () => setSheet(null))}
    </div>
  );
}

//  helpers

type Cell = { key: string; dayNum: number; inMonth: boolean } | null;

/** Build a month as weeks of 7 cells (Sun-first), incl. leading/trailing days. */
function buildMonthGrid(year: number, month1to12: number): Cell[][] {
  const first = new Date(year, month1to12 - 1, 1);
  const startWeekday = first.getDay(); // 0=Sun
  const daysInMonth = new Date(year, month1to12, 0).getDate();
  const daysInPrev = new Date(year, month1to12 - 1, 0).getDate();

  const cells: Cell[] = [];
  // Leading days from the previous month.
  for (let i = 0; i < startWeekday; i++) {
    const d = daysInPrev - startWeekday + 1 + i;
    const pm = month1to12 === 1 ? 12 : month1to12 - 1;
    const py = month1to12 === 1 ? year - 1 : year;
    cells.push({ key: keyOf(py, pm, d), dayNum: d, inMonth: false });
  }
  // This month.
  for (let d = 1; d <= daysInMonth; d++) {
    cells.push({ key: keyOf(year, month1to12, d), dayNum: d, inMonth: true });
  }
  // Trailing days to complete the last week.
  while (cells.length % 7 !== 0) {
    const idx = cells.length - (startWeekday + daysInMonth) + 1;
    const nm = month1to12 === 12 ? 1 : month1to12 + 1;
    const ny = month1to12 === 12 ? year + 1 : year;
    cells.push({ key: keyOf(ny, nm, idx), dayNum: idx, inMonth: false });
  }

  const weeks: Cell[][] = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return weeks;
}

function keyOf(y: number, m: number, d: number): string {
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/**
 * Move a YYYY-MM-DD key by N calendar days, rolling months and years.
 *
 * Pure calendar arithmetic on a LOCAL noon Date: the key is a wall-clock day in
 * the shop's zone, and we only ever read y/m/d back out, so no zone conversion
 * happens in either direction. Noon (not midnight) so a DST jump can't land the
 * result on the previous day.
 */
/** 0-6 (Sun-Sat) for a YYYY-MM-DD key. Local noon, same reasoning as shiftDayKey. */
function weekdayOfKey(key: string): number {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y!, m! - 1, d!, 12).getDay();
}

function shiftDayKey(key: string, delta: number): string {
  const [y, m, d] = key.split("-").map(Number);
  const shifted = new Date(y!, m! - 1, d! + delta, 12);
  return keyOf(shifted.getFullYear(), shifted.getMonth() + 1, shifted.getDate());
}

/** Label a YYYY-MM-DD key for an EMPTY day (no real instant to format). Builds a
 *  local noon Date from the parts so the weekday/month are correct. */
function labelFromKey(key: string, fmt: Intl.DateTimeFormat): string {
  const [y, m, d] = key.split("-").map(Number);
  return fmt.format(new Date(y!, m! - 1, d!, 12));
}

/** "8 AM", "12 PM", "5 PM" from a 0-23 hour. */
function formatHour(h: number): string {
  const period = h < 12 ? "AM" : "PM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12} ${period}`;
}
