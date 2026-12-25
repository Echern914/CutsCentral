"use client";

import {
  type MutableRefObject,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import Link from "next/link";
import { DEMO } from "@chairback/config/demo";
import { serviceColorHex } from "@chairback/config/constants";
import { NEUTRAL_VOCABULARY } from "@chairback/config/businessTypes";
import { effectivePriceAt } from "@chairback/config/servicePricing";
import { chargeAtBookingCents } from "@chairback/config/shopPolicy";
import { lastNameHasLetter } from "@chairback/config/clientIdentity";
import { addOnOffersService } from "@chairback/config/addOns";
import {
  SAVED_CARD_CONSENT,
  SERVICE_CHARGE_CONSENT,
  SERVICE_CHARGE_CONSENT_SERIES,
} from "@chairback/config/checkoutConsent";
import {
  INVALID_EMAIL_MESSAGE,
  SLOT_CONFLICT_MESSAGE,
  isLikelyEmail,
  type BookingErrorField,
} from "@chairback/config/bookingErrors";
import { BackToDashboard } from "@/components/BackToDashboard";
import { AddToWallet } from "@/components/AddToWallet";
import { CustomerBack } from "@/components/CustomerBack";
import { GetTheApp } from "@/components/GetTheApp";
import { PullToRefresh } from "@/components/PullToRefresh";
import { useSignalNativeReady } from "@/lib/nativeReady";
import { DemoTour } from "@/components/tour/DemoTour";
import { useDemoTour } from "@/components/tour/state";
import type { BookShopData } from "./page";
import { readableOn } from "@/lib/contrast";
import {
  bookAction,
  bookingStatusAction,
  cardSavedAction,
  getDayBundlesAction,
  getMergedSlotsAction,
  getOpenDaysAction,
  getUpgradesAction,
  checkCodeAction,
  type CodeCheck,
  resumeCheckoutAction,
  requestSavedCardCodeAction,
  verifySavedCardCodeAction,
  type DayBundlesResult,
  type DayService,
  type MergedSlotsResult,
  type OpenDaysResult,
  type UpgradeOffer,
} from "./actions";
import { PaymentStep } from "./PaymentStep";
import { WaitlistForm } from "./WaitlistForm";
import { narrowDayToStaff, offersChoice, pickablePeople, worksOn } from "./barberFilter";
import { EmailMarketingChoice, emailMarketingYes } from "./EmailMarketingChoice";
import {
  BookingPolicyAgreed,
  BookingPolicyPanel,
  POLICY_CHANGED_MESSAGE,
  POLICY_HINT,
  moneyTermsLines,
  readBookingPolicy,
  useBookingPolicy,
} from "./BookingPolicy";
import { DEPOSIT_KEPT_LINE, DEPOSIT_TERMS_CHANGED_MESSAGE, readPaymentTerms } from "./depositTerms";
import {
  SERVICE_CHARGE_REQUIRED_HINT,
  SERVICE_CHARGE_REQUIRED_MESSAGE,
  serviceChargeBlocksConfirm,
  serviceChargeRequiredNote,
  serviceChargeTickRequired,
} from "./serviceChargeRule";
import {
  agreedAtFor,
  contactIdentity,
  forgetBooker,
  readRememberedBooker,
  rememberBooker,
  type RememberedBooker,
} from "./rememberedBooker";
import {
  forgetUnfinishedBooking,
  readUnfinishedBooking,
  rememberUnfinishedBooking,
  type UnfinishedBooking,
} from "./unfinishedBooking";
import {
  forgetDeviceSavedCard,
  readDeviceSavedCard,
  rememberDeviceSavedCard,
  savedCardLabel,
  type DeviceSavedCard,
} from "./savedCardDevice";
import { groupsToAutoExpand } from "./autoExpand";
import { dayHasTimes, dayMenuGroups } from "./dayMenu";
import { dayPriceLabel, timePriceLabel } from "./dayPrice";
import { revealElement } from "./reveal";
import { ClientNoteBlock } from "../ClientNoteBlock";
import { ShopLocationBooked, ShopLocationLine } from "./ShopLocation";
import { formatCents, formatPrice } from "@/lib/serviceFields";
import { reloadPage } from "@/lib/reloadPage";

/** One selectable time in the calendar grid, with who can serve it. */
interface DaySlot {
  startsAt: string;
  // Staff free at this instant (from the merged fetch); one for single-barber.
  staffIds: string[];
  // Present when this is a barber-published targeted "special" slot.
  targeted?: { id: string; price: number; label: string | null };
  // Spare minutes after the service here, for staffIds[0] (the barber the
  // booking is written against). Absent on a targeted slot — fixed inventory.
  maxExtraMin?: number;
}

// ---- Calendar date math. All operate on shop-local "YYYY-MM-DD" / "YYYY-MM"
// strings so there is NO Date parsing in the viewer's zone (which would drift a
// day near midnight). We only construct a UTC Date to walk the grid, then read
// it back with getUTCFullYear/Month/Date — never a local getter.

/** "YYYY-MM" month key for a "YYYY-MM-DD" day (or ISO — first 7 chars). */
function monthKey(dayOrIso: string): string {
  return dayOrIso.slice(0, 7);
}

/** Shift a "YYYY-MM" month by ±n months, returning a new "YYYY-MM". */
function addMonths(month: string, n: number): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12);
  const nm = total % 12;
  return `${ny}-${String(nm + 1).padStart(2, "0")}`;
}

/** Human month label, e.g. "July 2026", from a "YYYY-MM". */
function monthLabel(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return new Intl.DateTimeFormat("en-US", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(y, m - 1, 1)));
}

/**
 * The 6-week grid (42 cells, Sun-first) covering a "YYYY-MM" month. Each cell is
 * a "YYYY-MM-DD" day; leading/trailing cells spill into the adjacent months so
 * the weekday columns line up. Built with UTC so it never depends on the
 * viewer's timezone.
 */
function monthGrid(month: string): { day: string; inMonth: boolean }[] {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const first = new Date(Date.UTC(y, m - 1, 1));
  const startWeekday = first.getUTCDay(); // 0=Sun
  const cells: { day: string; inMonth: boolean }[] = [];
  const gridStart = new Date(first);
  gridStart.setUTCDate(1 - startWeekday); // back up to the Sunday of week 1
  for (let i = 0; i < 42; i++) {
    const d = new Date(gridStart);
    d.setUTCDate(gridStart.getUTCDate() + i);
    const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(
      d.getUTCDate(),
    ).padStart(2, "0")}`;
    cells.push({ day: key, inMonth: d.getUTCMonth() === m - 1 });
  }
  return cells;
}

const WEEKDAY_LABELS = ["S", "M", "T", "W", "T", "F", "S"];

/** The time grid's groups, by the hour a visit starts on the shop's clock. */
const DAY_PARTS = [
  { label: "Morning", from: 0, to: 12 },
  { label: "Afternoon", from: 12, to: 17 },
  { label: "Evening", from: 17, to: 24 },
] as const;

/**
 * Split a day's times into DAY_PARTS, dropping the empty parts. `hourOf` reads
 * the start on the SHOP's clock (see hourFmt). Both time grids - the day view
 * every client sees and a prefilled service's calendar - group through this,
 * so the two can't disagree about where 12:00 or 17:00 falls.
 */
function byDayPart<T extends { startsAt: string }>(
  slots: readonly T[],
  hourOf: (iso: string) => number,
): { label: string; slots: T[] }[] {
  return DAY_PARTS.map(({ label, from, to }) => ({
    label,
    slots: slots.filter((s) => {
      const h = hourOf(s.startsAt);
      return h >= from && h < to;
    }),
  })).filter((part) => part.slots.length > 0);
}

/**
 * Public native booking picker: pick service -> (provider, only when the service
 * has more than one barber) -> a day on the monthly calendar -> open slot ->
 * enter contact + SMS consent -> confirm. A single-barber service skips the
 * provider step and lands straight on the calendar. Slots come from a server
 * action (CSP blocks a direct browser fetch); the create action returns a manage
 * token so we can link the customer to cancel/reschedule. Accent-themed to the shop.
 */
/** Fixed gold for special slots — see the note in BookingClient. */
const SPECIAL_GOLD = "#D4AF37";
/** The special gold as TEXT: the theme gold, readable on light and dark. */
const SPECIAL_GOLD_INK = "rgb(var(--cb-gold))";

/**
 * A rebook prefill from a link: "the usual, just pick a time".
 *
 * Ids only, and only ones already public on this page - this preselects what
 * the client could have tapped themselves, and grants nothing.
 */
export interface BookingPrefill {
  serviceId: string | null;
  staffId: string | null;
}

export function BookingClient({
  data,
  prefill = null,
  customerHandoff = null,
}: {
  data: BookShopData;
  prefill?: BookingPrefill | null;
  /**
   * Opened from the ChairBack app: who is booking, signed by the API (config
   * bookingHandoff.ts). Passed through untouched; null on every other visit.
   */
  customerHandoff?: string | null;
}) {
  // Clear the native app's WebView spinner (reachable from the shop page's Book
  // CTA inside the app; the shell may be waiting on this ready signal).
  useSignalNativeReady();

  // What this business calls its people. NEUTRAL when the API is older than this
  // deploy or the shop has never chosen a type — "provider" is right for
  // everyone and wrong for nobody, which is what a fallback has to be.
  const vocab = data.shop.vocabulary ?? NEUTRAL_VOCABULARY;
  const accent = data.shop.accentColor || "#D4AF37";
  // Text painted ON the accent must actually read against it — shops pick
  // arbitrary accents, so a hardcoded near-black fails WCAG on dark ones.
  const onAccent = readableOn(accent);
  // The accent as TEXT: blended toward the page's own text colour, so a bright
  // accent (the default gold) still reads on a light page - darker on light,
  // lighter on dark - and stays recognisably the shop's colour. Fills keep
  // the pure accent.
  const accentInk = `color-mix(in srgb, ${accent} 68%, rgb(var(--cb-fg)))`;
  const tz = data.shop.timezone;

  /**
   * Specials (barber-published targeted slots — the late-night cut, the model
   * rate) are painted GOLD and starred, deliberately NOT in the shop's accent.
   *
   * They used to render in the accent at low opacity, which meant that for any
   * shop whose accent IS gold-ish the "extra" slot looked exactly like every
   * ordinary time. A special is a different KIND of thing — its own price, its
   * own hours — so it gets its own fixed colour and a ★ that survives whatever
   * accent the shop picks.
   */

  const [serviceId, setServiceId] = useState<string | null>(null);
  // The provider the slots were loaded for. For a MULTI-barber shop this is the
  // barber the customer explicitly chose. For a SINGLE-barber shop the provider
  // step is skipped and this is set implicitly to that lone barber.
  const [staffId, setStaffId] = useState<string | null>(null);
  const [day, setDay] = useState<string | null>(null); // YYYY-MM-DD (local)
  const [slot, setSlot] = useState<string | null>(null); // ISO startsAt
  // The concrete barber to WRITE the booking against. When the provider step is
  // skipped, several barbers may be free at the chosen instant; this is the one
  // we picked for the create POST (chosen when the slot is selected).
  const [pickedStaffId, setPickedStaffId] = useState<string | null>(null);
  // "Have a code?" - a shop's PUBLIC offer, checked by the API against this
  // exact booking. Anything that changes the booking clears it, so the total
  // shown is never one worked out for a different visit.
  const [codeOpen, setCodeOpen] = useState(false);
  const [codeText, setCodeText] = useState("");
  const [codeQuote, setCodeQuote] = useState<Extract<CodeCheck, { ok: true }> | null>(null);
  const [codeNote, setCodeNote] = useState<string | null>(null);
  const [checkingCode, setCheckingCode] = useState(false);
  // Set when the chosen slot is a barber-published TARGETED slot (fixed price,
  // no add-ons); its id goes on the booking POST so the server claims it.
  const [slotTargeted, setSlotTargeted] = useState<{
    id: string;
    price: number;
    label: string | null;
  } | null>(null);
  // "You have time for more." Spare minutes after the chosen slot comes off the
  // slot itself, so add-ons can be filtered the instant a chip is tapped with no
  // round trip; the UPGRADE offers need the server (a longer service steps its
  // own grid and has its own hours/caps — see getUpgradesAction) and arrive a
  // moment later.
  const [slotRoomMin, setSlotRoomMin] = useState<number | null>(null);
  const [upgrades, setUpgrades] = useState<UpgradeOffer[]>([]);
  // Guards the upsell fetch against out-of-order replies: tapping 4:00 then
  // 4:30 must never render 4:00's offers under 4:30. Bumped on every pick.
  const upsellToken = useRef(0);
  const [slotsByDay, setSlotsByDay] = useState<Map<string, DaySlot[]>>(new Map());
  const [loadingSlots, setLoadingSlots] = useState(false);
  // The barber pool the current calendar was loaded for, so a slot_taken refresh
  // can reload the SAME union (not just one barber). One element for single-
  // barber / a chosen provider; ready for multi-barber merges.
  const [loadedPool, setLoadedPool] = useState<string[]>([]);
  // Which calendar month is on screen ("YYYY-MM" month key, shop tz).
  const [viewMonth, setViewMonth] = useState<string | null>(null);

  // Chosen add-ons (ids) for the picked service. Add-ons extend the appointment
  // and the total; validated at create (if they overflow the slot, the create
  // returns invalid_slot and the customer picks another time).
  const [addOnIds, setAddOnIds] = useState<string[]>([]);
  const codeVisitKey = JSON.stringify([serviceId, staffId, pickedStaffId, slot, addOnIds]);
  useEffect(() => {
    setCodeQuote(null);
  }, [codeVisitKey]);
  /**
   * A standing appointment: null = just once. Offered only when the API says
   * the shop allows it (recurringAvailable) and no add-ons or special are in
   * play - both refused server-side, so the control hides rather than letting
   * a choice be silently dropped at submit.
   */
  const [repeat, setRepeat] = useState<{ interval: number; count: number } | null>(null);
  /** What the series booking actually produced, for the confirmation screen. */
  const [seriesResult, setSeriesResult] = useState<{
    booked: number;
    total: number;
    skipped: string[];
  } | null>(null);
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  /**
   * A correctable problem with ONE field, shown under that field.
   *
   * 🔴 THE DEFECT THIS REPLACES. There used to be a single `error` string for
   * the whole step, so a malformed email address had nowhere of its own to be
   * reported - and the server had one code for every malformed field, which
   * meant the page fell through to whichever branch matched first. A customer
   * who mistyped their address was told "That time was just taken. Pick another
   * slot." They picked another slot. Same answer.
   *
   * The field error is separate from `error` on purpose: `error` is about the
   * BOOKING (the slot went, the shop is paused), this is about the FORM, and
   * conflating the two is what made a typo look like a broken calendar.
   */
  const [fieldError, setFieldError] = useState<{ field: BookingErrorField; message: string } | null>(
    null,
  );
  /** The lost-slot banner, so it can be focused the moment it appears. */
  const conflictRef = useRef<HTMLParagraphElement | null>(null);
  const emailRef = useRef<HTMLInputElement | null>(null);
  const phoneRef = useRef<HTMLInputElement | null>(null);
  const firstNameRef = useRef<HTMLInputElement | null>(null);
  const lastNameRef = useRef<HTMLInputElement | null>(null);

  /**
   * Put the customer's cursor on the thing they have to fix.
   *
   * Focusing does the scrolling on every browser we support, and it is what a
   * screen reader follows - the `role="alert"` under the field announces the
   * message, and the focus move says WHERE. `preventScroll: false` is the
   * default and is what we want: on a phone the email field is often below the
   * fold behind the keyboard.
   */
  function showFieldError(field: BookingErrorField, message: string) {
    setFieldError({ field, message });
    setError(null);
    const target =
      field === "email"
        ? emailRef.current
        : field === "phone"
          ? phoneRef.current
          : field === "lastName"
            ? lastNameRef.current
            : firstNameRef.current;
    target?.focus();
    target?.scrollIntoView({ block: "center", behavior: "smooth" });
  }
  // MUST default to false: a pre-checked consent box is not valid consent under
  // TCPA and is explicitly rejected by 10DLC campaign vetting (the box must be
  // actively selected by the user). See the booking consent label below.
  const [consent, setConsent] = useState(false);
  // "Email me news and offers". MUST default to false for the same reason: a
  // pre-ticked box is not a yes to marketing email.
  const [emailMarketing, setEmailMarketing] = useState(false);
  /**
   * Whether the customer agreed that a card kept on file may be charged for the
   * SERVICE after their appointment. Defaults to FALSE and is never preselected:
   * an authorisation to take money is not something to have by default.
   */
  const [serviceChargeConsent, setServiceChargeConsent] = useState(false);
  // Card on file: the no-show / late-cancel fee, stated beside the condition
  // in the server's words (config/shopPolicy statedCardOnFileFee) - the
  // figure the client agrees to is the figure the settlement charges.
  const cardFee = data.shop.payment?.cardFee ?? null;
  const cardFeeClause = cardFee ? (
    <>
      {" "}- the fee is <strong className="text-offwhite">{cardFee}</strong>
    </>
  ) : null;
  // The shop's own policies and the lines the customer must tick ("Before you
  // book"). Every box starts unticked; Confirm waits until all are ticked.
  const bookingPolicy = useBookingPolicy(data.shop.bookingPolicy);
  /**
   * A RETURNING CLIENT, remembered on this device (rememberedBooker.ts): their
   * details are filled in, and a policy they already agreed to is not asked
   * again. Read after mount - the server render cannot see this browser - and
   * never on the demo shop, whose tour fills in its own sample person.
   */
  const isDemoShop = data.shop.slug === DEMO.SHOP_SLUG;
  const [remembered, setRemembered] = useState<RememberedBooker | null>(null);
  // "Remember my details on this device". A convenience, not a consent - it
  // lets nobody contact or charge anyone - so it starts on; unticking it at
  // booking forgets them.
  const [rememberMe, setRememberMe] = useState(true);
  useEffect(() => {
    if (isDemoShop) return;
    const r = readRememberedBooker();
    if (!r) return;
    setRemembered(r);
    setFirstName((cur) => cur || r.contact.firstName);
    setLastName((cur) => cur || r.contact.lastName);
    setPhone((cur) => cur || r.contact.phone);
    setEmail((cur) => cur || r.contact.email);
    // Once, on arrival. A later edit to the form is the customer's own.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * A booking this device started here and left at its card step
   * (unfinishedBooking.ts). While its hold lasts the page offers to finish it
   * - and must: the time is held BY that booking, so starting again would find
   * it taken. Read after mount; never on the demo shop.
   */
  const [unfinished, setUnfinished] = useState<UnfinishedBooking | null>(null);
  /** The start of a booking reopened from here, for the screens that follow. */
  const [resumedStartsAt, setResumedStartsAt] = useState<string | null>(null);
  const [resumeNote, setResumeNote] = useState<string | null>(null);
  const [resuming, setResuming] = useState(false);
  useEffect(() => {
    if (isDemoShop) return;
    setUnfinished(readUnfinishedBooking(data.shop.slug));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * THE CLIENT'S SAVED CARD, when this device holds the key to it
   * (savedCardDevice.ts): "Pay with Visa •••• 4242" and the booking goes
   * straight through - no card step, no hold. Chosen by default; "Use a
   * different card" is always one tap away. `saveCard` is the unticked box
   * that keeps a NEW card for next time - never ticked for them.
   */
  const [deviceCard, setDeviceCard] = useState<DeviceSavedCard | null>(null);
  const [useSavedCard, setUseSavedCard] = useState(true);
  const [saveCard, setSaveCard] = useState(false);
  useEffect(() => {
    if (isDemoShop) return;
    setDeviceCard(readDeviceSavedCard(data.shop.slug));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /**
   * When the person NOW on the form agreed to these exact words here, or null
   * (ask them). Recomputed as they type: change the phone to someone else's
   * and the boxes come back, unticked.
   */
  const carriedPolicyAt =
    remembered && bookingPolicy.policy && bookingPolicy.policy.checklist.length > 0
      ? agreedAtFor(
          remembered,
          data.shop.slug,
          bookingPolicy.policy.version,
          contactIdentity({ phone, email }),
        )
      : null;
  const policyReady = bookingPolicy.complete || carriedPolicyAt !== null;

  /** "Not you?" - forget this device's person, and clear what they filled. */
  function notMe() {
    forgetBooker();
    setRemembered(null);
    setFirstName("");
    setLastName("");
    setPhone("");
    setEmail("");
    firstNameRef.current?.focus();
  }

  /**
   * After a booking the server ACCEPTED: remember this person for next time -
   * or forget them, if they unticked "Remember my details". The agreement
   * keeps its first date when it was carried, so "when you booked on" stays
   * the day they actually read and ticked it.
   */
  function rememberAfterBooking() {
    if (isDemoShop) return;
    if (!rememberMe) {
      forgetBooker();
      setRemembered(null);
      return;
    }
    const p = bookingPolicy.policy;
    const next = rememberBooker(
      { firstName, lastName, phone, email },
      p && p.checklist.length > 0
        ? {
            shop: data.shop.slug,
            version: p.version,
            agreedAt: carriedPolicyAt ?? new Date().toISOString(),
          }
        : null,
    );
    if (next) setRemembered(next);
  }
  /**
   * The shop's own booking questions, keyed by question id.
   *
   * A mobile mechanic cannot start without a street address and the vehicle he
   * is quoting; a barber asks nothing and this whole block renders nothing.
   * Held as ONE record rather than a state per question because the questions
   * are per shop - there is no fixed set to declare.
   */
  const [answers, setAnswers] = useState<Record<string, string>>({});
  // Which question was refused, and what to say under it. Separate from
  // `fieldError` because these fields are the SHOP's, not our fixed set.
  const [questionError, setQuestionError] = useState<
    { questionId: string; message: string } | null
  >(null);
  const questionRefs = useRef<Record<string, HTMLElement | null>>({});
  const [error, setError] = useState<string | null>(null);

  /**
   * Bring the lost-slot banner to the customer the moment it appears.
   *
   * `role="alert"` alone announces it to a screen reader but does nothing for
   * a sighted customer whose phone may be scrolled anywhere; focusing does the
   * scrolling on every browser we support and puts the keyboard where the
   * message is. Guarded on `slot === null` so it only fires in the state the
   * banner actually renders in.
   */
  useEffect(() => {
    if (error && slot === null) conflictRef.current?.focus();
    // Only when a NEW message arrives - not on every unrelated re-render.
  }, [error, slot]);

  const [confirmedToken, setConfirmedToken] = useState<string | null>(null);
  // Booked from the app, onto a record the app account has not proven - so
  // the app will not list it until they add that phone or email there.
  const [notInApp, setNotInApp] = useState(false);
  // true when the shop requires approval: the customer submitted a REQUEST, not a
  // confirmed booking, so the success screen reads "Request sent".
  const [wasRequest, setWasRequest] = useState(false);
  // Set when the shop charges at booking. The appointment exists at this point
  // but as a HOLD, not a booking: it becomes real only when this payment
  // succeeds, and the chair is released if the customer abandons this screen.
  // So the confirmation screen genuinely must wait for the card to clear.
  const [paymentSecret, setPaymentSecret] = useState<string | null>(null);
  // What is actually being charged, straight from the API. Never derive this
  // from the service price: in DEPOSIT mode the two differ, and labelling the
  // button "Pay $45" while taking $20 is the one thing a payment screen must
  // never do.
  const [payCharge, setPayCharge] = useState<{
    amountCents: number;
    isDeposit: boolean;
    balanceDueCents: number;
    /** Minutes the chair is held while they pay; null if the API didn't say. */
    holdMinutes: number | null;
    /** The instant the chair goes back on sale, so the screen can count DOWN. */
    expiresAt: string | null;
    /** "setup" = card on file: the card is kept and NOTHING is charged now. */
    kind: "payment" | "setup";
    /** Taken on non-refundable terms: the card step says so before they pay. */
    nonRefundable?: boolean;
    /**
     * Card on file, OPTIONAL: they are booked already and nothing is held. The
     * step says "You're booked" and offers Skip - never "Not booked yet".
     */
    optional?: boolean;
  } | null>(null);
  // The money terms THIS page shows - the page-load summary, replaced by the
  // server's current one when it answers DEPOSIT_TERMS_CHANGED (the shop made
  // its deposit non-refundable meanwhile). Every money line on the page reads
  // it, so the warning and the "Before you book" lines never disagree, and
  // Confirm sends back what it showed.
  const [paymentTerms, setPaymentTerms] = useState(data.shop.payment ?? null);
  const depositKept = paymentTerms?.nonRefundable === true;
  // A shop may require the client's OK to charge their saved card for the
  // service before it will book online. Read from the terms THIS page shows,
  // so a shop that switched it on meanwhile is honoured the moment the server
  // says so.
  const serviceChargeRequired = serviceChargeTickRequired(paymentTerms);
  const serviceChargeBlocked = serviceChargeBlocksConfirm(paymentTerms, serviceChargeConsent);
  // The manage token of a booking awaiting payment (shown after the card clears).
  const [manageTokenPending, setManageTokenPending] = useState<string | null>(null);
  /**
   * What happened after the card cleared.
   *
   * 🔴 "The money left" and "you have a booking" are DIFFERENT FACTS. The
   * appointment is a hold until `payment_intent.succeeded` reaches the webhook
   * and promotes it, so this screen used to promise a confirmation it had no
   * way to know about: a slow webhook, or a payment that went to `processing`
   * and later failed, left the customer reading "You're booked!" while the
   * sweep quietly cancelled the chair out from under them.
   *
   * "checking" = paid, asking the server. "slow" = the money is away but the
   * booking has not appeared yet, which is worth saying honestly rather than
   * guessing in either direction. "gone" = the server says it did not survive.
   */
  const [payConfirm, setPayConfirm] = useState<"no" | "checking" | "slow" | "gone">("no");
  // The transition's own pending flag is deliberately unused: it ends the
  // moment an async callback returns (React 18), long before a booking's
  // answer - see `submitting`.
  const [, startTransition] = useTransition();
  /** A booking request is in flight - from Confirm until its answer is back. */
  const [submitting, setSubmitting] = useState(false);
  // Waitlist: null = hidden; "standing" = generic join; "slot" = join for the
  // currently-chosen service/provider (a fully-booked day).
  const [waitlistMode, setWaitlistMode] = useState<null | "standing" | "slot">(null);

  // Move screen-reader/keyboard focus onto the heading when the wizard swaps to
  // the payment or confirmation screen (a full-content replacement is otherwise
  // silent to assistive tech).
  const paymentHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const confirmHeadingRef = useRef<HTMLHeadingElement | null>(null);
  useEffect(() => {
    if (confirmedToken !== null) confirmHeadingRef.current?.focus();
    else if (paymentSecret !== null) paymentHeadingRef.current?.focus();
  }, [confirmedToken, paymentSecret]);

  // ---- Guided demo-tour mode (demo tenant only). While the tour runs, this
  // wizard never writes: submit() short-circuits to the seeded showcase
  // appointment's confirmation, and reaching the confirmation STEP forces that
  // same state. The wizard is also auto-driven (service/provider/slot picked,
  // contact prefilled) so every tour anchor exists without the viewer having
  // to fill a form — while staying fully interactive to play with.
  const { stepId: tourStepId } = useDemoTour();
  const demoTour = tourStepId !== null && data.shop.slug === DEMO.SHOP_SLUG;
  const autoDrove = useRef(false);
  useEffect(() => {
    if (!demoTour || autoDrove.current) return;
    autoDrove.current = true;
    setFirstName((cur) => cur || "Jordan");
    setLastName((cur) => cur || "D.");
    setEmail((cur) => cur || "jordan@example.com");
    if (!serviceId && bookableServices.length > 0) {
      const svc = bookableServices[0]!;
      const svcPool = staffPoolFor(svc.id);
      const stf = data.staff.find((s) => svcPool.includes(s.id));
      pickService(svc.id);
      // pickService already auto-loads a single-barber service's calendar; only
      // force the staff + fetch for a MULTI-barber demo service (where it didn't),
      // so the tour lands on a loaded calendar with exactly one fetch regardless
      // of how the demo shop is seeded.
      if (stf && svcPool.length > 1) {
        setStaffId(stf.id);
        loadSlots(svc.id, [stf.id]);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [demoTour]);
  // Once slots load, land on a day that shows a targeted "special" slot (so the
  // tour's badge step has one in view) and pre-pick a normal time.
  const autoPicked = useRef(false);
  useEffect(() => {
    if (!demoTour || autoPicked.current || slot !== null || slotsByDay.size === 0) return;
    autoPicked.current = true;
    const sorted = [...slotsByDay.keys()].sort();
    const specialDay = sorted.find((d) => (slotsByDay.get(d) ?? []).some((s) => s.targeted));
    const d = specialDay ?? sorted[0]!;
    setDay(d);
    const options = slotsByDay.get(d) ?? [];
    const first = options.find((s) => !s.targeted) ?? options[0];
    if (first) {
      setSlot(first.startsAt);
      setSlotTargeted(first.targeted ?? null);
      setPickedStaffId(first.staffIds[0] ?? null);
      setViewMonth(monthKey(d));
    }
  }, [demoTour, slot, slotsByDay]);
  // The tour's confirmation step forces the confirmation screen (and stepping
  // Back from it restores the wizard). Only ever toggles the DEMO token, so a
  // real booking's confirmation can never be undone by tour navigation.
  useEffect(() => {
    if (!demoTour) return;
    if (tourStepId === "book-confirmation" && confirmedToken === null) {
      setWasRequest(false);
      setConfirmedToken(DEMO.MANAGE_TOKEN);
    } else if (tourStepId !== "book-confirmation" && confirmedToken === DEMO.MANAGE_TOKEN) {
      setConfirmedToken(null);
    }
  }, [demoTour, tourStepId, confirmedToken]);

  // Which staff offer the chosen service, and which services a chosen staff offers.
  const staffForService = useMemo(() => {
    if (!serviceId) return data.staff;
    const ids = new Set(
      data.offerings.filter((o) => o.serviceId === serviceId).map((o) => o.staffId),
    );
    return data.staff.filter((s) => ids.has(s.id));
  }, [serviceId, data]);

  // Services that at least one barber actually offers. A service with zero
  // active-staff offerings (e.g. its only barber was deactivated) can't be
  // booked, and picking it would dead-end the wizard (no provider step, no
  // calendar) — so it never appears in the menu.
  const bookableServices = useMemo(() => {
    const offered = new Set(data.offerings.map((o) => o.serviceId));
    return data.services.filter((s) => offered.has(s.id));
  }, [data.services, data.offerings]);

  // WHO THE CUSTOMER WANTS. A shop with two or more people shows a row of them
  // above the calendar, starting on "Any available": tap one and the page shows
  // only that person's days and times, and the booking is written against them.
  // Left on "Any available", the time goes to whoever has the fewest bookings
  // that day (the API orders each time's people - config/fairChair.ts).
  //
  // 🔴 A one-person shop gets no row and no filter: `peopleToChoose` is empty
  // there, so everything below reads exactly as it did before.
  const peopleToChoose = useMemo(() => {
    const people = pickablePeople(
      data.staff,
      data.offerings,
      new Set(bookableServices.map((s) => s.id)),
    );
    return offersChoice(people) ? people : [];
  }, [data.staff, data.offerings, bookableServices]);
  // "Book with <name>" on the shop's page arrives as ?staff=<id> with no
  // service. It used to be thrown away (the prefill needed a service), so the
  // customer who asked for one person landed on everyone's times. It now opens
  // the page already narrowed to them. Validated like every prefill: someone
  // who has left, or an id from another shop, is simply "Any available".
  const [barberFilter, setBarberFilter] = useState<string | null>(() => {
    if (!prefill?.staffId) return null;
    // A link that also names a bookable service is a rebook: that path loads
    // the one service's calendar for that person (the prefill effect below).
    if (prefill.serviceId && bookableServices.some((s) => s.id === prefill.serviceId)) return null;
    return peopleToChoose.some((p) => p.id === prefill.staffId) ? prefill.staffId : null;
  });
  // The async day loader reads the live choice, not a stale render's.
  const barberFilterRef = useRef(barberFilter);
  const chosenPerson = peopleToChoose.find((p) => p.id === barberFilter) ?? null;
  /** "Does this person do this service?", for narrowing a day to them. */
  function offersFor(personId: string) {
    const theirs = new Set(
      data.offerings.filter((o) => o.staffId === personId).map((o) => o.serviceId),
    );
    return (id: string) => theirs.has(id);
  }
  /** One day as the customer should see it: everyone's, or the chosen person's. */
  function dayAsChosen(day: DayBundlesResult, personId: string | null): DayBundlesResult {
    return personId ? narrowDayToStaff(day, personId, offersFor(personId)) : day;
  }

  // Grouped sections for the service-first menu (Drick: the list should mirror
  // his group taxonomy instead of interleaving everything). Groups in display
  // order with members in their saved in-group order; services without a live
  // group trail under "More services". A shop with no groups renders the same
  // flat list as before (one headerless section).
  const menuSections = useMemo(() => {
    const sections = (data.groups ?? [])
      .map((g) => ({
        id: g.id,
        name: g.name,
        services: bookableServices
          .filter((s) => s.serviceGroupId === g.id)
          .slice()
          .sort((a, b) => a.groupSortOrder - b.groupSortOrder),
      }))
      .filter((g) => g.services.length > 0);
    const grouped = new Set(sections.flatMap((g) => g.services.map((s) => s.id)));
    return {
      sections,
      ungrouped: bookableServices.filter((s) => !grouped.has(s.id)),
    };
  }, [data.groups, bookableServices]);

  // Day-first "bundles" menu (the groups-first shop setting): the customer
  // picks a DATE first, then sees only the bundles (service groups) with real
  // openings that day and the concrete times inside each — bundles with
  // nothing open that day never appear.
  //
  // Layout (every shop): EVERYTHING is on screen from the moment the page
  // opens — the grouped service menu at the top (each group a COLLAPSED
  // dropdown card; one tap opens its services and their times), and the month
  // calendar with the day's time rail right below it. The soonest open day is
  // auto-selected on load, so the menu is ready the moment a card is opened;
  // picking another date just swaps the times inside whatever's open.
  const dayFirst = true;
  const [dayDate, setDayDate] = useState<string | null>(null); // YYYY-MM-DD (shop tz)
  const [dayData, setDayData] = useState<DayBundlesResult | null>(null);
  const [dayLoading, setDayLoading] = useState(false);
  // A failed /day fetch used to leave "Checking the day's openings…" up
  // FOREVER (the transition silently dropped the failure) — one network blip
  // on landing and the whole page looked dead. Real state + a retry button.
  const [dayError, setDayError] = useState(false);
  const [dayMonth, setDayMonth] = useState<string | null>(null); // "YYYY-MM"
  // Which group cards are expanded in the day view. Groups start COLLAPSED
  // (Drick: a wall of every service at once overwhelms — headers first, tap to
  // open) and a customer's opened cards STAY open across day switches so they
  // can compare a service's times between days without re-opening it.
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  /** The "Choose a service" step, so picking a day can scroll down to it. */
  const servicesSectionRef = useRef<HTMLElement | null>(null);
  const toggleDayGroup = (id: string, el?: HTMLElement | null) => {
    const opening = !expandedGroups.has(id);
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    // Opening a card pushes its times below the fold on a phone, especially for
    // the last card in a long menu. Reveal the CARD (not the times) so its own
    // header stays visible as the label for what just appeared. After paint:
    // the rows don't exist yet at the moment of the tap.
    if (opening && el) requestAnimationFrame(() => revealElement(el));
  };

  // Days the calendar offers, first pass: within the booking window, on a
  // weekday anyone works at all (cheap heuristic, available instantly from the
  // shell payload — the REAL availability arrives just behind it, below).
  const dayFirstDays = useMemo(() => {
    if (!dayFirst) return new Set<string>();
    const out = new Set<string>();
    const today = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
    const start = new Date(`${today}T12:00:00Z`);
    for (let i = 0; i <= data.shop.bookingMaxDays; i++) {
      const d = new Date(start);
      d.setUTCDate(start.getUTCDate() + i);
      if (!data.openWeekdays?.includes(d.getUTCDay())) continue;
      const key = d.toISOString().slice(0, 10);
      // One person chosen: only the days THEY keep hours. Everything the
      // calendar does downstream (which days are offered, where the page
      // lands, "Next available") follows from this and openDaySet below.
      if (!worksOn(chosenPerson, key)) continue;
      out.add(key);
    }
    return out;
  }, [dayFirst, tz, data.shop.bookingMaxDays, data.openWeekdays, chosenPerson]);

  // REAL availability (engine-computed, 60s-cached server side): which days
  // actually have an opening, and the single soonest bookable slot. The
  // weekday heuristic alone auto-selected TODAY even when today's slots were
  // gone (every evening visitor landed on an empty day) and never greyed a
  // fully-booked date — "grey out days not open" / "doesn't open in the next
  // day available" (Drick).
  const [openInfo, setOpenInfo] = useState<OpenDaysResult | "unavailable" | null>(null);
  useEffect(() => {
    if (!dayFirst) return;
    let alive = true;
    (async () => {
      // Real availability is the ONLY thing that keeps the page off a dead day
      // (the weekday heuristic below happily offers a today whose times are all
      // gone), and losing it also hides the "Next available" way out. One failed
      // request must therefore not strand the visitor in heuristic mode for the
      // whole session: retry before accepting the degraded answer. The public
      // read limiter is per-minute and per-IP, so a burst - every visitor
      // sharing one proxy egress IP, say - is exactly the transient this
      // recovers from.
      for (let attempt = 0; ; attempt++) {
        // try/catch, not just an ok check: a server action that THROWS (a
        // function-duration cap, a transport failure) would otherwise skip
        // every setOpenInfo below and leave openInfo null forever, which is
        // the same dead end by a different route.
        let res: Awaited<ReturnType<typeof getOpenDaysAction>> | null = null;
        try {
          res = await getOpenDaysAction(data.shop.slug);
        } catch {
          res = null;
        }
        if (!alive) return;
        if (res?.ok && res.data) {
          setOpenInfo(res.data);
          return;
        }
        if (attempt >= 2) break;
        // Back off past a slow cold sweep rather than stacking another one on
        // top of it. The server dedupes concurrent sweeps per shop, so a retry
        // that lands mid-sweep attaches to the run already going instead of
        // starting a second.
        await new Promise((r) => setTimeout(r, 2_000 * (attempt + 1)));
        if (!alive) return;
      }
      // Still nothing: keep the heuristic calendar rather than a dead page. The
      // empty-day self-heal in pickDay is what covers the customer from here.
      setOpenInfo("unavailable");
    })();
    return () => {
      alive = false;
    };
  }, [dayFirst, data.shop.slug]);
  // With one person chosen, a day the SHOP is open but they are off is not an
  // open day for this customer. (A day they work but are fully booked still
  // counts here - the scan is shop-wide - and says so honestly when tapped.)
  const openDaySet = useMemo(
    () =>
      openInfo && openInfo !== "unavailable"
        ? new Set(openInfo.openDays.filter((d) => worksOn(chosenPerson, d)))
        : null,
    [openInfo, chosenPerson],
  );

  // What the calendar actually offers: inside the scanned range the engine's
  // answer replaces the heuristic (fully-booked and closed days grey out);
  // beyond it the heuristic stands (the API didn't look that far). Open days
  // the heuristic missed — a targeted special on an off weekday — are added.
  const calendarDays = useMemo(() => {
    if (!openDaySet || !openInfo || openInfo === "unavailable") return dayFirstDays;
    const today = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
    const edge = new Date(`${today}T12:00:00Z`);
    edge.setUTCDate(edge.getUTCDate() + openInfo.scanDays);
    const lastScanned = edge.toISOString().slice(0, 10);
    const out = new Set<string>();
    for (const d of dayFirstDays) {
      if (d < lastScanned) {
        if (openDaySet.has(d)) out.add(d);
      } else {
        out.add(d);
      }
    }
    for (const d of openDaySet) out.add(d);
    return out;
  }, [dayFirstDays, openDaySet, openInfo, tz]);

  // Working days the engine found NOTHING on (fully booked, or today with all
  // times passed): the weekday heuristic offers them, real availability says
  // no. These stay tappable-but-dimmed so tapping one shows an honest "no
  // available times this day" + the waitlist, instead of a dead cell — the
  // only things that can open them back up are a cancellation or a published
  // squeeze-in (which flips the day into openDays automatically).
  const bookedOutDays = useMemo(() => {
    if (!openDaySet || !openInfo || openInfo === "unavailable")
      return new Set<string>();
    const today = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
    const edge = new Date(`${today}T12:00:00Z`);
    edge.setUTCDate(edge.getUTCDate() + openInfo.scanDays);
    const lastScanned = edge.toISOString().slice(0, 10);
    const out = new Set<string>();
    for (const d of dayFirstDays) {
      if (d < lastScanned && !openDaySet.has(d)) out.add(d);
    }
    return out;
  }, [dayFirstDays, openDaySet, openInfo, tz]);

  // Which day the AUTO-select landed on (null after any manual pick) — only an
  // auto-picked day may be silently re-aimed when real availability arrives.
  const autoPickedDay = useRef<string | null>(null);

  // Days the API has told us are EMPTY this session. The open-days scan can be
  // missing (request failed), stale (60s cache), or simply not back yet, so the
  // day we auto-land on is a guess until its own bundles arrive. Recording the
  // duds lets the auto-hop below skip them and keeps the "Next available"
  // button from pointing at one. A ref so the async hop reads the live set;
  // the version counter is only there to re-render the button.
  //
  // Kept PER CHOICE of person: a day one person has nothing on is not an empty
  // day for the shop, and must not be skipped once the customer goes back to
  // "Any available".
  const emptyDaysRef = useRef<Set<string>>(new Set());
  const [, bumpEmptyDays] = useState(0);
  const emptyKey = (day: string) => `${barberFilterRef.current ?? ""}|${day}`;
  const knownEmpty = (day: string) => emptyDaysRef.current.has(emptyKey(day));
  function markDayEmpty(day: string) {
    if (knownEmpty(day)) return;
    emptyDaysRef.current.add(emptyKey(day));
    bumpEmptyDays((v) => v + 1);
  }

  // The days worth trying, freshest-first-known: real availability when we have
  // it, else the weekday heuristic. Held in a ref because the auto-hop runs
  // inside an async transition and must not read a stale render's closure.
  const candidateDaysRef = useRef<string[]>([]);
  /** Next day after `day` that we have no evidence against. */
  function nextCandidateDay(day: string): string | null {
    return (
      candidateDaysRef.current.find((d) => d > day && !knownEmpty(d)) ?? null
    );
  }
  // How many empty days the page may skip on its own before it stops and shows
  // the honest empty state. Bounded so a shop with nothing open anywhere can
  // never turn this into a walk through all 45 scanned days.
  const MAX_AUTO_HOPS = 10;
  const autoHops = useRef(0);
  useEffect(() => {
    candidateDaysRef.current = openDaySet
      ? [...openDaySet].sort()
      : [...calendarDays].sort();
  }, [openDaySet, calendarDays]);
  // Set when the "Soonest available" chip is tapped: once that day's bundles
  // load, bind this exact service + slot so one tap really books the soonest.
  const pendingSoonest = useRef<{ serviceId: string; startsAt: string } | null>(
    null,
  );

  // Calendar month shown before the customer picks one: the first offered day,
  // else the CURRENT shop-tz month. Never a hardcoded past month - a shop with
  // no availability yet must still show today's calendar (with the empty-state
  // note below it), not a dead page.
  const dayFirstFallbackMonth = useMemo(() => {
    const first = [...calendarDays].sort()[0];
    if (first) return monthKey(first);
    return monthKey(
      new Intl.DateTimeFormat("en-CA", {
        timeZone: tz,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date()),
    );
  }, [calendarDays, tz]);

  // Auto-select the soonest bookable day on open, so the page arrives with a
  // date already highlighted and every service showing that day's times — the
  // customer sees real availability without tapping anything. Runs once
  // (dayDate is only null before the first pick). Uses whatever the calendar
  // currently offers — the heuristic at first paint, so the page is instant.
  useEffect(() => {
    if (dayDate !== null) return;
    const first = [...calendarDays].sort()[0];
    if (first) {
      autoPickedDay.current = first;
      pickDay(first, { auto: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [calendarDays]);

  // When the engine's answer lands: if the auto-pick landed on a day with
  // nothing actually open (the classic: it's 9 PM, today's weekday qualifies
  // but today's slots are gone), quietly re-aim at the first truly open day —
  // "it should open on the next day available". Never touches a manual pick
  // or a chosen time.
  useEffect(() => {
    if (!openDaySet) return;
    if (dayDate === null || autoPickedDay.current !== dayDate) return;
    if (openDaySet.has(dayDate) || slot !== null) return;
    const first = [...openDaySet].sort()[0];
    if (first && first !== dayDate) {
      autoPickedDay.current = first;
      pickDay(first, { auto: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openDaySet, dayDate]);

  // Monotonic fetch id: taps can outrun responses, and a SLOW response landing
  // after a newer pick used to overwrite the newer day's times while the
  // calendar highlight stayed put — chips show time-of-day only, so the
  // customer would book day A believing it was day B, and the server would
  // happily accept the (genuinely valid) day-A slot.
  const daySeq = useRef(0);

  /**
   * `auto`: the PAGE moved the day (the first landing, a re-aim, a hop past a
   * dead day). Only a deliberate pick starts the day-first flow over. An
   * automatic one used to clear the service too, so a rebook link's prefilled
   * service ("Book this look", one-tap rebook) vanished about a second after
   * it appeared, whenever today had nothing left.
   */
  function pickDay(day: string, opts: { auto?: boolean } = {}) {
    setDayDate(day);
    setDayMonth(monthKey(day));
    if (!opts.auto) {
      setServiceId(null);
      // Deliberately NOT resetting expandedGroups: switching days keeps the
      // customer's opened cards open (compare times across days in place).
      setAddOnIds([]);
      clearSlotPick();
    }
    setDayLoading(true);
    setDayData(null);
    setDayError(false);
    const seq = ++daySeq.current;
    startTransition(async () => {
      const res = await getDayBundlesAction(data.shop.slug, day);
      if (seq !== daySeq.current) return; // superseded by a newer pick — drop it

      // AUTO-HOP. The day's own bundles are the authoritative answer, and this
      // is the first point where a landing day can be PROVEN dead. If the page
      // chose this day itself and it came back with nothing, move on to the
      // next candidate instead of parking the customer on an empty day —
      // "should start on the next date available" (Drick). This is deliberately
      // driven by the day payload rather than the open-days scan, so it still
      // works when that scan failed, went stale, or hasn't landed: those are
      // exactly the cases that produced the dead end. A MANUAL pick is never
      // hopped — if someone taps a specific date they get an honest answer for
      // that date.
      if (res.ok && res.data) {
        // Counted in times, not cards: a closed group is on the page but makes
        // nothing bookable, so it must not stop the hop. And counted for the
        // person the customer chose, if they chose one: a day full of someone
        // else's times is still a dead landing for them.
        const empty = !dayHasTimes(dayAsChosen(res.data, barberFilterRef.current));
        if (empty && autoPickedDay.current === day) {
          markDayEmpty(day);
          const next =
            autoHops.current < MAX_AUTO_HOPS ? nextCandidateDay(day) : null;
          if (next) {
            autoHops.current += 1;
            autoPickedDay.current = next;
            pickDay(next, { auto: true }); // owns the loading/day state from here
            return;
          }
        }
      }

      if (res.ok && res.data) setDayData(res.data);
      else setDayError(true);
      setDayLoading(false);
      // Soonest-chip tap: the day is loaded — now bind the exact service+slot
      // it promised, so the tap goes straight to the details step.
      const target = pendingSoonest.current;
      if (target && res.ok && res.data) {
        pendingSoonest.current = null;
        const all = [
          ...res.data.bundles.flatMap((b) => b.services),
          ...res.data.ungrouped,
        ];
        const svc = all.find((s) => s.id === target.serviceId);
        const hit = svc?.slots.find((x) => x.startsAt === target.startsAt);
        if (svc && hit) {
          // Open the service's group card too (groups start collapsed), so
          // backing out of the details step lands on the relevant card open.
          const bundle = res.data.bundles.find((b) =>
            b.services.some((s) => s.id === svc.id),
          );
          if (bundle) {
            setExpandedGroups((prev) => new Set(prev).add(bundle.id));
          }
          pickDaySlot(svc, hit);
        }
        // Sold out in the seconds since? The day's real times are showing —
        // honest fallback, nothing to fake.
      }
    });
  }

  /** "Soonest available" chip: jump to the earliest bookable slot anywhere. */
  function pickSoonestOpen() {
    const s = openInfo && openInfo !== "unavailable" ? openInfo.soonest : null;
    if (!s) return;
    pendingSoonest.current = { serviceId: s.serviceId, startsAt: s.startsAt };
    autoPickedDay.current = null; // deliberate pick — never re-aimed
    pickDay(s.date);
  }

  /** Tap a time in the day view: bind service + slot (+ barber) and go to details. */
  function pickDaySlot(svc: DayService, s: DayService["slots"][number]) {
    setServiceId(svc.id);
    setAddOnIds([]);
    commitSlotPick({
      svcId: svc.id,
      startsAt: s.startsAt,
      staffIds: s.staffIds,
      targeted: s.targeted ?? null,
      room: s.maxExtraMin,
    });
  }

  // The selected day's menu. GROUPS: every group the barber made that has a
  // service clients can book, open or not - one with no times this day is a
  // card saying so, never a missing card (see ./dayMenu). LOOSE services: only
  // those with an opening that day, as before. Each service carries its own
  // bookable time chips, which is where the customer picks a time — there is no
  // separate time rail to reconcile with.
  //
  // `shownDay` is the loaded day as THIS customer sees it: everyone's times, or
  // only the chosen person's. Narrowed here from the one payload already on the
  // page, so switching person is instant and costs no request.
  const shownDay = useMemo(
    () => (dayData ? dayAsChosen(dayData, chosenPerson?.id ?? null) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dayData, chosenPerson, data.offerings],
  );
  const visibleDay = useMemo(() => {
    if (!shownDay) return null;
    return { groups: dayMenuGroups(shownDay), ungrouped: shownDay.ungrouped };
  }, [shownDay]);
  // Which services have their photo + description folded open ("More
  // details"). Rows are compact by default - name, price, length, times - so
  // a long menu doesn't scroll for ever.
  const [openDetails, setOpenDetails] = useState<Set<string>>(new Set());
  const toggleDetails = (id: string) =>
    setOpenDetails((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  // AUTO-EXPAND on a quiet day. Groups collapse by default so a long menu stays
  // scannable, but on a day whose only availability is one or two specials the
  // customer lands on closed cards and sees NO times - which is what a barber
  // reported as "my after-hours slots aren't appearing". See ./autoExpand.
  //
  // Keyed on dayData, so it runs once per loaded day and never fights a manual
  // collapse on the day you are already looking at. Additive (never closes a
  // card the customer opened). Only OPEN groups (`bundles`) are considered: a
  // closed group has no times to reveal, so opening it by itself helps nobody.
  useEffect(() => {
    if (!shownDay) return;
    const open = groupsToAutoExpand(shownDay.bundles, shownDay.ungrouped);
    if (open.length === 0) return;
    setExpandedGroups((cur) => {
      if (open.every((id) => cur.has(id))) return cur; // no-op: don't re-render
      const next = new Set(cur);
      for (const id of open) next.add(id);
      return next;
    });
  }, [shownDay]);
  /**
   * The selected day loaded and has nothing bookable on it. Counted in TIMES:
   * closed group cards still show on such a day, and must not hide the
   * booked-out screen (next available day, waitlist).
   */
  const dayEmpty = shownDay !== null && !dayHasTimes(shownDay);

  /**
   * The customer picks who they want (null = "Any available").
   *
   * Starts the day-first flow over, like picking another day: a time chosen
   * under the old choice may belong to someone else, and a booking must never
   * be written against a person the customer did not see named.
   */
  function choosePerson(id: string | null) {
    if (id === barberFilter) return;
    barberFilterRef.current = id;
    setBarberFilter(id);
    pendingSoonest.current = null;
    setServiceId(null);
    setAddOnIds([]);
    clearSlotPick();
  }

  /**
   * One service's row in the day view: name, that-day price and length, and
   * its time chips. COMPACT: the photo and description fold behind "More
   * details" (a barber: "condense the boxes smaller to just Name Of Service and
   * if they wanna see the details they just press on More details"). A service
   * with no times this day (inside a closed group) says so in place of chips.
   */
  function dayServiceRow(svc: DayService) {
    const stripe = serviceColorHex(svc.color);
    const chips = svc.slots;
    // What this day's times cost - a day of $100 specials reads $100, not the
    // $60 menu price (./dayPrice).
    const rowPrice = dayPriceLabel(svc);
    // One column count for the whole row, so its Morning and Evening line up.
    const twoLine = chips.some(
      (s) => s.targeted || s.price !== undefined || s.durationMin !== undefined,
    );
    const hasDetails = Boolean(svc.imageUrl || svc.description);
    const detailsOpen = openDetails.has(svc.id);
    const detailsId = `svc-details-${svc.id}`;
    return (
      <div
        key={svc.id}
        className="overflow-hidden rounded-xl border"
        style={{
          borderColor: `rgb(var(--cb-fg) / 0.12)`,
          borderLeft: stripe ? `3px solid ${stripe}` : undefined,
        }}
      >
        <div className="px-4 py-3">
          <span className="flex items-baseline justify-between gap-3">
            <span className="text-sm font-medium">{svc.name}</span>
            {rowPrice && (
              <span data-qa="day-row-price" className="shrink-0 text-sm text-muted">
                {rowPrice}
              </span>
            )}
          </span>
          <span className="mt-0.5 flex items-baseline justify-between gap-3">
            <span className="text-xs text-muted">{svc.durationMin} min</span>
            {hasDetails && (
              <button
                type="button"
                onClick={() => toggleDetails(svc.id)}
                aria-expanded={detailsOpen}
                aria-controls={detailsId}
                className="-my-1 shrink-0 rounded py-1 text-xs font-medium text-muted underline-offset-2 transition-colors hover:text-offwhite hover:underline"
              >
                {detailsOpen ? "Hide details" : "More details"}
              </button>
            )}
          </span>
          {/* The photo and blurb the barber wrote in the service editor, folded
              behind "More details" so the default row stays one glance tall.
              whitespace-pre-line preserves the "INCLUDES:" lists barbers type. */}
          {hasDetails && detailsOpen && (
            <div id={detailsId} className="mt-2 flex items-start gap-3">
              {svc.imageUrl && (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={svc.imageUrl}
                  alt=""
                  className="h-14 w-14 shrink-0 rounded-lg object-cover"
                />
              )}
              {svc.description && (
                <p className="min-w-0 whitespace-pre-line text-xs leading-relaxed text-muted">
                  {svc.description}
                </p>
              )}
            </div>
          )}
          {chips.length === 0 && (
            <p className="mt-2 text-xs text-muted">No times this day</p>
          )}
          {/* Times grouped Morning / Afternoon / Evening on the shop's clock,
              in 44px buttons. Three across on a phone (this sits inside a
              card), four from sm - or three throughout when any time carries
              a second line (a special, or a time-of-day price). */}
          {byDayPart(chips, shopHour).map(({ label, slots: part }) => {
            return (
              <div key={label} role="group" aria-label={label} className="mt-3">
                <p aria-hidden className="mb-1.5 text-xs font-semibold text-muted">
                  {label}
                </p>
                <div className={`grid gap-2 ${twoLine ? "grid-cols-3" : "grid-cols-3 sm:grid-cols-4"}`}>
                  {part.map((s) => {
                    // Compound key incl. the targeted id (same as the
                    // service-first grid): a special and a normal slot can
                    // share the same instant on different barbers, and only ONE
                    // of them may light up - they carry different prices.
                    const chosen =
                      slot === s.startsAt &&
                      serviceId === svc.id &&
                      (slotTargeted?.id ?? null) === (s.targeted?.id ?? null);
                    // A time-of-day window's own price/length (the API attaches
                    // these only when they differ from the day-level card), and
                    // every time's price once the row above is a range.
                    const windowNote = !s.targeted
                      ? [
                          timePriceLabel(svc, s),
                          s.durationMin !== undefined ? `${s.durationMin} min` : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")
                      : "";
                    return (
                      <button
                        key={`${s.startsAt}-${s.targeted?.id ?? "grid"}`}
                        type="button"
                        onClick={() => pickDaySlot(svc, s)}
                        aria-pressed={chosen}
                        className={s.targeted ? `${TIME_CHIP} col-span-2` : TIME_CHIP}
                        style={timeChipStyle(Boolean(s.targeted), chosen)}
                      >
                        {s.targeted && (
                          <span aria-hidden className="mr-1">
                            ★
                          </span>
                        )}
                        {timeFmt.format(new Date(s.startsAt))}
                        {s.targeted && (
                          <span className="block text-[11px] font-medium">
                            {s.targeted.label || "Special"} · {formatPrice(s.targeted.price)}
                          </span>
                        )}
                        {windowNote && (
                          <span className="block text-[11px] font-medium opacity-80">
                            {windowNote}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  /**
   * The booked-out screen for a day with no times at all (`dayEmpty`). Shown
   * only once availability is known either way - see the loading branch in
   * the services step. Showing a dead end before the sweep lands is what made
   * this screen look final when it wasn't.
   */
  function renderDayEmpty() {
    return (
      <div className="flex flex-col gap-3">
        {/* Honest booked-out state (Drick: "it should show on a day
            that is booked out completely that there is no available
            times"). Today reads differently from a future date, and
            the two ways forward are right here: the next day with a
            real opening, and the waitlist (a cancellation or a
            squeeze-in the barber publishes reopens the day on its
            own — squeeze-ins count as openings upstream). */}
        <p className="text-sm text-muted" role="status">
          {(() => {
            const shopToday = new Intl.DateTimeFormat("en-CA", {
              timeZone: tz,
              year: "numeric",
              month: "2-digit",
              day: "2-digit",
            }).format(new Date());
            // One person chosen: say it is THEIR day that is empty, so the
            // customer does not read it as the whole shop being shut.
            if (chosenPerson) {
              return dayDate === shopToday
                ? `${chosenPerson.name} has no times left today.`
                : `${chosenPerson.name} has no times this day.`;
            }
            if (dayDate === shopToday)
              return "No available times left today.";
            return bookedOutDays.has(dayDate ?? "")
              ? "This day is fully booked."
              : "Nothing open this day — try another date.";
          })()}
        </p>
        {(() => {
          // Fall back to the heuristic calendar when the open-days
          // scan is missing: losing it used to remove the only way
          // forward from this screen, leaving the waitlist as the
          // sole option on a shop that was open the very next day.
          // Days already proven empty are skipped either way.
          const pool = openDaySet
            ? [...openDaySet].sort()
            : [...calendarDays].sort();
          const nextOpen = pool.find((d) => d > (dayDate ?? "") && !knownEmpty(d));
          if (!nextOpen) return null;
          return (
            <button
              type="button"
              onClick={() => {
                // Stays eligible for the auto-hop: this button is the
                // page's own suggestion, not the customer naming a
                // date, so if it also turns out empty we keep going
                // rather than dead-ending a second time.
                autoPickedDay.current = nextOpen;
                pendingSoonest.current = null;
                pickDay(nextOpen);
              }}
              className="w-full rounded-xl border px-4 py-3 text-left text-sm font-semibold transition-colors"
              style={{ borderColor: accent, color: accentInk }}
            >
              {chosenPerson
                ? `Next day with ${chosenPerson.name}: `
                : "Next available: "}
              {dateFmt.format(new Date(`${nextOpen}T12:00:00Z`))} →
            </button>
          );
        })()}
        {/* Someone else may well be free: the way back to everyone's times is
            one tap, right where the dead end is. */}
        {chosenPerson && (
          <button
            type="button"
            onClick={() => choosePerson(null)}
            className="w-full rounded-xl border px-4 py-3 text-left text-sm font-semibold transition-colors"
            style={{ borderColor: `rgb(var(--cb-fg) / 0.15)` }}
          >
            See any available {vocab.providerNoun} →
          </button>
        )}
        {data.shop.waitlistEnabled &&
          (waitlistMode === "slot" ? (
            <WaitlistForm
              slug={data.shop.slug}
              shopName={data.shop.name}
              accent={accent}
              // Waiting for one person means waiting for THEM: the form sends
              // their id, so an opening with someone else does not text them.
              staffId={chosenPerson?.id}
              serviceLabel={
                chosenPerson ? `your ${vocab.serviceNoun} with ${chosenPerson.name}` : undefined
              }
              onDone={() => setWaitlistMode(null)}
            />
          ) : (
            <button
              type="button"
              onClick={() => setWaitlistMode("slot")}
              className="w-full rounded-xl border py-3 text-center text-sm font-semibold transition-colors"
              style={{ borderColor: accent, color: accentInk }}
            >
              {/* "get notified", not "get texted": customer SMS stays
                  off until 10DLC clears — openings notify by email. */}
              Join the waitlist — get notified if a time opens up
            </button>
          ))}
      </div>
    );
  }

  // Does the CHOSEN service have more than one barber? If so we keep the
  // "Choose your provider" step; a single-barber service skips it and jumps
  // straight to the calendar (loaded for that lone barber in pickService).
  const isMultiBarber = serviceId !== null && staffForService.length > 1;
  // The time step is step 2 when provider is skipped, step 3 otherwise.
  const timeStepNo = isMultiBarber ? 3 : 2;
  // 🔴 ONE CALENDAR, NEVER TWO. Day-first, a service only carries its own
  // barber (staffId) when it came in already chosen: tapped on the shop page,
  // a rebook link, the demo tour. Then the page is just that service's
  // calendar and times, and Back opens the full day + menu. Showing the day
  // calendar AND the service's calendar stacked put two calendars on one
  // screen (a barber's report, 2026-11-17).
  // (Not in the demo tour: its steps spotlight the menu above.)
  const serviceChosenView = dayFirst && !demoTour && serviceId !== null && staffId !== null;
  // Day-first flow is day -> time -> details (step 3), or time -> details
  // (step 2) when the service came in already chosen.
  const detailsStepNo = dayFirst ? (serviceChosenView ? 2 : 3) : isMultiBarber ? 4 : 3;

  const dateFmt = useMemo(
    () =>
      new Intl.DateTimeFormat("en-US", {
        timeZone: tz,
        weekday: "short",
        month: "short",
        day: "numeric",
      }),
    [tz],
  );
  const timeFmt = useMemo(
    () =>
      new Intl.DateTimeFormat("en-US", {
        timeZone: tz,
        hour: "numeric",
        minute: "2-digit",
      }),
    [tz],
  );
  // The hour of a start on the SHOP's clock (0-23), which sorts the time grid
  // into Morning / Afternoon / Evening. Never the viewer's clock: someone
  // booking from another timezone must see the shop's 9:00 under Morning.
  const hourFmt = useMemo(
    () =>
      new Intl.DateTimeFormat("en-US", {
        timeZone: tz,
        hour: "numeric",
        hourCycle: "h23",
      }),
    [tz],
  );
  const shopHour = (iso: string) => Number(hourFmt.format(new Date(iso))) % 24;

  /**
   * One time button's colours, shared by both grids. Gold marks a special
   * whether or not it's picked; when picked it fills, so it still reads as the
   * selection. A plain time fills with the shop's accent when picked.
   */
  function timeChipStyle(special: boolean, picked: boolean): React.CSSProperties {
    if (special) {
      return {
        borderColor: SPECIAL_GOLD,
        backgroundColor: picked ? SPECIAL_GOLD : `${SPECIAL_GOLD}14`,
        color: picked ? readableOn(SPECIAL_GOLD) : SPECIAL_GOLD_INK,
      };
    }
    return {
      borderColor: picked ? accent : `rgb(var(--cb-fg) / 0.12)`,
      backgroundColor: picked ? accent : "transparent",
      color: picked ? onAccent : undefined,
    };
  }
  // A special spans two cells (col-span-2 at the call sites), so its label and
  // price sit on one line under the time instead of stacking in a narrow cell.
  const TIME_CHIP =
    "min-h-[44px] rounded-xl border px-1 py-1.5 text-center text-sm font-semibold leading-tight tabular-nums transition-colors";

  /** Local (shop-tz) YYYY-MM-DD bucket key for an instant. */
  function dayKey(iso: string): string {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(iso));
    return parts; // en-CA yields YYYY-MM-DD
  }

  /**
   * Human-readable label for a calendar day key (for the day cell's accessible
   * name), e.g. "Mon, Aug 3". For an open day we format the first slot's REAL
   * instant (correct in the shop tz); for an empty day we anchor the key at
   * noon UTC so the date can't drift into the previous/next day in the viewer's
   * zone (the same trap the old day-strip's comment warned about).
   */
  function labelForDay(dayStr: string): string {
    const first = slotsByDay.get(dayStr)?.[0]?.startsAt;
    return dateFmt.format(new Date(first ?? `${dayStr}T12:00:00Z`));
  }

  /** Clear the chosen time (and any targeted-slot / picked-barber riding on it). */
  function clearSlotPick() {
    setSlot(null);
    setSlotTargeted(null);
    setPickedStaffId(null);
    // Invalidate any upsell fetch still in flight for the old slot.
    upsellToken.current += 1;
    setSlotRoomMin(null);
    setUpgrades([]);
  }

  /**
   * Commit a chosen time — the ONE place both pick surfaces go through (the day
   * view's service chips and the per-service calendar's time grid), so the
   * upsell can never be wired to one and silently missing from the other.
   *
   * `room` is the slot's own spare minutes, applied immediately so the add-on
   * list narrows the instant the chip is tapped. The upgrade offers need the
   * server and land a moment later.
   */
  function commitSlotPick(args: {
    svcId: string;
    startsAt: string;
    staffIds: string[];
    targeted?: { id: string; price: number; label: string | null } | null;
    room?: number | undefined;
  }) {
    const staffId = args.staffIds[0] ?? null;
    setSlot(args.startsAt);
    setSlotTargeted(args.targeted ?? null);
    setPickedStaffId(staffId);

    const token = (upsellToken.current += 1);
    // A targeted slot is fixed-length, fixed-price inventory: nothing to extend
    // and nothing to upgrade into, so don't offer (or fetch) either.
    if (args.targeted) {
      setAddOnIds([]);
      setSlotRoomMin(null);
      setUpgrades([]);
      return;
    }
    setSlotRoomMin(args.room ?? null);
    pruneAddOnsToRoom(args.room ?? null);
    setUpgrades([]);
    if (!staffId) return;
    startTransition(async () => {
      const res = await getUpgradesAction(data.shop.slug, {
        startsAt: args.startsAt,
        staffId,
        serviceId: args.svcId,
      });
      // A newer pick (or a cleared one) happened while this was in flight.
      if (token !== upsellToken.current) return;
      if (!res) return; // an upsell that can't load is simply not shown
      setUpgrades(res.upgrades);
      // The server's number is authoritative — it re-derived the slot rather
      // than trusting the payload the page was holding, so a stale calendar
      // can't leave an over-long booking selected.
      setSlotRoomMin(res.maxExtraMin);
      pruneAddOnsToRoom(res.maxExtraMin);
    });
  }

  /**
   * Load availability for a service across the given barbers, merged into one
   * calendar. `staffPool` is the lone barber for a single-barber shop, or the
   * one the customer chose for a multi-barber shop.
   */
  function loadSlots(svc: string, staffPool: string[], keepStartsAt?: string) {
    setLoadingSlots(true);
    setError(null);
    setLoadedPool(staffPool); // remember the pool so a slot_taken retry reloads it
    const from = new Date().toISOString();
    const to = new Date(
      Date.now() + data.shop.bookingMaxDays * 24 * 60 * 60 * 1000,
    ).toISOString();
    startTransition(async () => {
      const res = await getMergedSlotsAction(data.shop.slug, staffPool, svc, from, to);
      if (!res.ok || !res.data) {
        setError("Couldn't load times. Please try again.");
        setLoadingSlots(false);
        return;
      }
      bucketSlots(res.data, svc, staffPool, keepStartsAt);
      setLoadingSlots(false);
    });
  }

  function bucketSlots(
    result: MergedSlotsResult,
    svc: string,
    staffPool: string[],
    keepStartsAt?: string,
  ) {
    const map = new Map<string, DaySlot[]>();
    for (const s of result.slots) {
      const key = dayKey(s.startsAt);
      const list = map.get(key) ?? [];
      list.push({
        startsAt: s.startsAt,
        staffIds: s.staffIds,
        maxExtraMin: s.maxExtraMin,
      });
      map.set(key, list);
    }
    // Merge in the barbers' targeted slots for this service (only those from a
    // barber in the loaded pool), badged with their own price. The normal engine
    // never offers these times - it blocks around them - so no duplicates.
    const pool = new Set(staffPool);
    for (const t of data.targetedSlots) {
      if (t.serviceId !== svc || !pool.has(t.staffId)) continue;
      if (new Date(t.startsAt).getTime() <= Date.now()) continue;
      const key = dayKey(t.startsAt);
      const list = map.get(key) ?? [];
      list.push({
        startsAt: t.startsAt,
        staffIds: [t.staffId],
        targeted: { id: t.id, price: t.price, label: t.label },
      });
      list.sort((a, b) => a.startsAt.localeCompare(b.startsAt));
      map.set(key, list);
    }
    setSlotsByDay(map);
    // Reloading UNDER a pick the customer already made (they upgraded to a
    // longer service at the same time): keep their slot and the day it lives
    // on. The upgrade was confirmed against this exact instant by the server,
    // so the new service really does offer it - blanking the pick here would
    // throw away a valid choice and drop them back to an empty calendar.
    if (keepStartsAt) {
      const keepDay = dayKey(keepStartsAt);
      setDay(keepDay);
      setViewMonth(monthKey(keepDay));
      return;
    }
    // Land on the first day with availability, and open its month in the calendar.
    const firstDay = [...map.keys()].sort()[0] ?? null;
    setDay(firstDay);
    setViewMonth(firstDay ? monthKey(firstDay) : monthKey(dayKey(new Date().toISOString())));
    clearSlotPick();
  }

  /**
   * Take an upgrade: same time, same barber, a longer and dearer service.
   *
   * The server already confirmed this exact instant is bookable for the new
   * service (that is the whole point of /upgrades), so the pick survives the
   * swap. Add-ons are dropped because they belong to the OLD service — the new
   * one has its own list, and its own remaining room, both of which arrive from
   * the fresh /upgrades call that commitSlotPick fires.
   *
   * The per-service calendar is reloaded underneath so its chips describe the
   * service the customer now has: leaving the old service's grid on screen
   * would let them tap a time that isn't on the new service's grid, which the
   * booking POST rejects.
   */
  function applyUpgrade(u: UpgradeOffer) {
    if (!slot) return;
    const staffIds = pickedStaffId ? [pickedStaffId] : [];
    setServiceId(u.serviceId);
    setAddOnIds([]);
    commitSlotPick({
      svcId: u.serviceId,
      startsAt: slot,
      staffIds,
      targeted: null,
      room: undefined, // unknown until /upgrades answers for the new service
    });
    // Only the per-service calendar needs rebuilding; the day view's chips are
    // already per-service and complete.
    //
    // Reloaded for the SAME person, not for everyone who does the new service.
    // This calendar belongs to one person (a rebook link, a single-person
    // service); widening it here would let the next time the customer taps be
    // booked with somebody else, without the page ever saying so.
    if (staffId && slotsByDay.size > 0) {
      loadSlots(
        u.serviceId,
        pickedStaffId ? [pickedStaffId] : staffPoolFor(u.serviceId),
        slot,
      );
    }
  }

  /** Barbers who offer a given service (used to decide skip-provider + pool). */
  function staffPoolFor(svc: string): string[] {
    const ids = new Set(
      data.offerings.filter((o) => o.serviceId === svc).map((o) => o.staffId),
    );
    return data.staff.filter((s) => ids.has(s.id)).map((s) => s.id);
  }

  function pickService(id: string) {
    setServiceId(id);
    setStaffId(null);
    setSlotsByDay(new Map());
    setDay(null);
    setViewMonth(null);
    clearSlotPick();
    setAddOnIds([]); // add-ons are per-service; clear on change
    // Single-barber shop: skip the provider step and go straight to the
    // calendar (loaded for that lone barber). Multi-barber shops still choose.
    const pool = staffPoolFor(id);
    if (pool.length === 1) {
      setStaffId(pool[0]!);
      loadSlots(id, pool);
    }
  }

  /**
   * Rebook prefill: land the client on the calendar for the service (and
   * barber) they had last time, so all that is left is picking a time.
   *
   * 🔴 VALIDATED, NEVER TRUSTED. The ids come off a URL that may be months old
   * and forwarded to anyone. A service that has been retired, renamed away, or
   * a barber who has left, must not error and must not silently book something
   * else - it degrades to the ordinary booking page, which is exactly what the
   * client would have seen anyway.
   *
   * 🔴 Deliberately skipped during the demo tour: the tour drives the same
   * controls, and two auto-drivers racing would land somewhere neither meant.
   */
  const prefilled = useRef(false);
  /**
   * The prefill resolved to a calendar: bring "Pick a time" into view. It
   * mounts BELOW the day picker and the whole service menu, so without this a
   * customer who tapped "Book again" landed looking at the menu they meant to
   * skip, with the times somewhere under their thumb. Set in the same effect
   * that picks the service, so the time step mounts already knowing.
   */
  const [prefillLanded, setPrefillLanded] = useState(false);
  useEffect(() => {
    if (demoTour || prefilled.current || !prefill) return;
    if (serviceId || bookableServices.length === 0) return;
    prefilled.current = true;

    const svc = prefill.serviceId
      ? bookableServices.find((s) => s.id === prefill.serviceId)
      : undefined;
    if (!svc) return; // unknown or no-longer-bookable service: ordinary flow

    const pool = staffPoolFor(svc.id);
    // The barber only survives if they still work here AND still do this
    // service; otherwise the client picks, rather than us choosing for them.
    const stf =
      prefill.staffId && pool.includes(prefill.staffId)
        ? data.staff.find((s) => s.id === prefill.staffId)
        : undefined;

    pickService(svc.id);
    // pickService already loads the calendar for a single-barber service; only
    // force it for a multi-barber one, so this costs exactly one fetch either way.
    if (stf && pool.length > 1) {
      setStaffId(stf.id);
      loadSlots(svc.id, [stf.id]);
    }
    // A provider is settled either way here, so the time step will mount.
    if (pool.length === 1 || stf) setPrefillLanded(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefill, demoTour, bookableServices.length]);

  // Add-ons valid for the chosen service - by the rule the API charges by
  // (shop-wide, or scoped to it).
  const addOnsForService = useMemo(() => {
    if (!serviceId) return [];
    return data.addOns.filter((a) => addOnOffersService(a, serviceId));
  }, [serviceId, data.addOns]);

  /**
   * Add-on time already spoken for, and what's left of the slot's room.
   *
   * Add-ons STACK: the engine checks the SUM against the free window, so "each
   * one is shorter than the gap" is the wrong test — two 15-minute extras don't
   * both fit in 25 minutes. Everything below reasons about the remaining room,
   * never about a single add-on in isolation.
   *
   * null = room unknown (no slot picked yet, or a targeted slot). Unknown must
   * mean "no restriction", not "nothing fits", or a shop whose slots predate
   * this field would show an empty add-on list.
   */
  const addOnMinutesChosen = addOnsForService
    .filter((a) => addOnIds.includes(a.id))
    .reduce((sum, a) => sum + a.durationMin, 0);
  const roomLeftMin = slotRoomMin === null ? null : slotRoomMin - addOnMinutesChosen;

  /** Can this add-on still be turned ON? (Turning one OFF is always allowed.) */
  function addOnFits(a: { id: string; durationMin: number }): boolean {
    if (addOnIds.includes(a.id) || roomLeftMin === null) return true;
    return a.durationMin <= roomLeftMin;
  }

  function toggleAddOn(id: string) {
    setAddOnIds((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  }

  /**
   * Keep only the add-ons that still fit once the room changes (picking a
   * different time). Greedy in selection order, so the customer keeps as much
   * of their choice as the new slot allows instead of losing all of it.
   *
   * Without this, choosing extras at a slot with an hour of room and then
   * moving to one with ten minutes sends an over-long booking that the create
   * endpoint rejects with invalid_slot — at the final step, which is the worst
   * place to discover it.
   */
  function pruneAddOnsToRoom(room: number | null) {
    if (room === null) return;
    setAddOnIds((cur) => {
      let used = 0;
      const kept: string[] = [];
      for (const id of cur) {
        const a = data.addOns.find((x) => x.id === id);
        if (!a) continue;
        if (used + a.durationMin > room) continue;
        used += a.durationMin;
        kept.push(id);
      }
      return kept.length === cur.length ? cur : kept;
    });
  }

  function pickStaff(id: string) {
    setStaffId(id);
    clearSlotPick();
    // Multi-barber shop: load just the chosen barber's calendar.
    if (serviceId) loadSlots(serviceId, [id]);
  }

  // ---- Step-back navigation (customer stepping back a stage). Each clears the
  // state that gates the current step, collapsing the wizard to the prior one.
  function backToService() {
    setServiceId(null);
    setStaffId(null);
    setSlotsByDay(new Map());
    setDay(null);
    setViewMonth(null);
    clearSlotPick();
  }
  function backToProvider() {
    setStaffId(null);
    clearSlotPick();
  }
  function backToTime() {
    clearSlotPick();
  }

  function submit() {
    setError(null);
    if (!firstName.trim()) {
      setError("Please add your first name.");
      return;
    }
    // Last name is REQUIRED on the customer flow (it is not on the barber's own
    // walk-in form, where a first name is often all he has). Two "Mike"s in one
    // client list are indistinguishable in search, in the agenda, and in every
    // reminder — the barber ends up guessing which one is in his chair.
    // At least one letter - the API's own floor (lastNameHasLetter), so "." or
    // "-" is caught here instead of bouncing off the server.
    if (!lastNameHasLetter(lastName)) {
      setError("Please add your last name.");
      return;
    }
    setFieldError(null);
    if (!phone.trim() && !email.trim()) {
      setError("Add a phone or email so we can confirm.");
      return;
    }
    // Confirmations go by email, so a phone-only booking would be silent - the
    // customer would never be told it exists. Caught here so they fix it at the
    // field instead of bouncing off the server.
    if (data.shop.emailRequired && !email.trim()) {
      showFieldError("email", "Add your email — that's where your confirmation goes.");
      return;
    }
    // 🔴 FORMAT-CHECKED HERE, WITH THE SERVER'S OWN PREDICATE. `isLikelyEmail`
    // lives in packages/config and is the SAME function the API runs, so this
    // form can never accept an address the server would refuse, nor refuse one
    // the server would take. It checks the SHAPE only - it cannot and does not
    // claim the mailbox exists, and it deliberately accepts the forms real
    // people use that naive regexes reject (plus tags, deep subdomains, long
    // TLDs). Catching it here means no round trip, no lost form state, and no
    // chance of the failure being mistaken for something about the calendar.
    if (email.trim() && !isLikelyEmail(email)) {
      showFieldError("email", INVALID_EMAIL_MESSAGE);
      return;
    }
    // The shop's own questions. Checked HERE as well as on the server, for the
    // same reason the email format is: a required answer the customer can fix
    // in place should never cost them a round trip, or their slot.
    const missing = activeQuestions.find(
      (q) => q.required && !(answers[q.id] ?? "").trim(),
    );
    if (missing) {
      showQuestionError(missing.id, `${missing.label} is required.`);
      return;
    }
    // Confirm is disabled until every line is ticked (or this person already
    // agreed to these words here); this is the backstop.
    if (!policyReady) {
      setError(POLICY_HINT);
      return;
    }
    // Same backstop for the shop's required card agreement.
    if (serviceChargeBlocked) {
      setError(SERVICE_CHARGE_REQUIRED_HINT);
      return;
    }
    // The barber to write against: the one bound to the chosen slot (may differ
    // from `staffId` when the provider step was skipped and several were free).
    const writeStaffId = pickedStaffId ?? staffId;
    if (!serviceId || !writeStaffId || !slot) return;
    // Demo tour: show the REAL confirmation screen with zero writes — the
    // manage link points at the seeded showcase appointment.
    if (demoTour) {
      setWasRequest(false);
      setConfirmedToken(DEMO.MANAGE_TOKEN);
      return;
    }
    // 🔴 OUR OWN FLAG, HELD UNTIL THE ANSWER IS BACK. React 18's transition
    // `pending` ends when this callback RETURNS - the moment the request is
    // sent - so Confirm was live again while the booking was in flight (a
    // double tap sent two), and it read "Booking…" whenever ANY transition ran
    // (loading a day's times, the add-on offers) though nothing was booking.
    if (submitting) return;
    setSubmitting(true);
    startTransition(() => void (async () => {
      const res = await bookAction(data.shop.slug, {
        staffId: writeStaffId,
        serviceId,
        startsAt: slot,
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        phone: phone.trim() || undefined,
        email: email.trim() || undefined,
        smsConsent: consent && Boolean(phone.trim()),
        // Only ever true from their own tick, with an address to go with it.
        emailMarketing: emailMarketingYes(emailMarketing, email),
        // A targeted slot has a fixed length/price - no add-ons.
        addOnIds:
          !slotTargeted && addOnIds.length > 0 ? addOnIds : undefined,
        targetedSlotId: slotTargeted?.id,
        // Only a code checked against this very booking rides along.
        ...(codeQuote ? { offerCode: codeQuote.code } : {}),
        // Only what the shop actually asks, and only what was answered - a
        // blank optional answer is nothing to send.
        intake: activeQuestions.length
          ? activeQuestions
              .map((q) => ({ questionId: q.id, value: (answers[q.id] ?? "").trim() }))
              .filter((a) => a.value !== "")
          : undefined,
        // Sent only when the control was visible for it - the same conditions
        // that hide it. A repeat chosen before an add-on was added is not
        // sent, which matches what the customer can see on the screen.
        recurrence:
          repeatOffered && repeat ? { interval: repeat.interval, count: repeat.count } : undefined,
        // Only ever true because the customer ticked it on this screen. Sent
        // only where a card is actually being kept - a shop that takes no card
        // has nothing for this to authorise.
        serviceChargeConsent:
          data.shop.payment?.collects === "card" && serviceChargeConsent ? true : undefined,
        // The checklist version the customer ticked. Only sent when there was
        // one - the API refuses a stale version rather than record agreement
        // to words the customer never saw.
        policyVersion: bookingPolicy.acceptedVersion,
        // Not asked this time: they agreed to this same version on an earlier
        // booking here. The API still checks the version; this makes the
        // record say they were not re-asked.
        policyAgreedAt: carriedPolicyAt ?? undefined,
        // The refund terms this page showed. Proof of what they saw, never
        // the terms themselves - the server decides those.
        depositNonRefundable: depositKept ? true : undefined,
        // The client's saved card, when this device holds its key and they
        // left it chosen: the booking goes straight through, no card step.
        savedCardToken: payingWithSavedCard && deviceCard ? deviceCard.token : undefined,
        // Only ever true from their own tick: keep this NEW card for next time.
        saveCard: offerSaveCard && saveCard ? true : undefined,
        // Only from the app, and only what the API itself signed.
        ...(customerHandoff ? { customerHandoff } : {}),
      });
      /**
       * Refresh the available times, then say what happened.
       *
       * 🔴 THE ORDER IS LOAD-BEARING, AND GETTING IT WRONG IS SILENT.
       * `loadSlots` clears `error` as its first act (it is also used for an
       * ordinary reload, where a stale message would be wrong). So setting the
       * message BEFORE refreshing wiped it, and the customer lost their slot,
       * watched the list change under them, and was told nothing at all - the
       * exact "the product is broken" reading that the slot-conflict copy
       * exists to prevent. Caught by the render QA, not by any unit test:
       * both calls "worked", they just undid each other.
       */
      const refreshTimesThenSay = (message: string) => {
        if (dayFirst && dayDate) pickDay(dayDate);
        else if (serviceId && loadedPool.length) loadSlots(serviceId, loadedPool);
        clearSlotPick();
        setError(message);
      };

      if (!res.ok) {
        // 🔴 BRANCH ON THE CODE, NEVER ON THE COPY. `res.code` is the stable
        // vocabulary from packages/config/bookingErrors.ts; `res.error` is the
        // legacy string kept only for back-compat. Copy gets reworded and
        // shortened for mobile - every one of those would be a silent change
        // in behaviour if a message were load-bearing.
        //
        // A field problem is reported AT THE FIELD and stops here. It is not a
        // booking failure, the customer's other answers are untouched, and it
        // must never reach the slot branches below - which is exactly the bug
        // that made a mistyped address read as "That time was just taken."
        if (res.code === "INVALID_EMAIL") {
          showFieldError("email", INVALID_EMAIL_MESSAGE);
          return;
        }
        if (res.code === "INVALID_PHONE") {
          showFieldError("phone", "Enter a valid mobile number.");
          return;
        }
        if (res.code === "VALIDATION_ERROR") {
          // A required value that is MISSING, not malformed. Still fixed at the
          // field, so the customer's cursor lands where the answer goes.
          if (res.field === "firstName" || res.field === "lastName") {
            showFieldError(res.field, "Enter your first and last name.");
          } else if (res.field === "email") {
            showFieldError("email", "Add your email — that's where your confirmation goes.");
          } else if (res.field === "phone") {
            showFieldError("phone", "Add a phone or email so we can confirm.");
          } else {
            setError("Check your details and try again.");
          }
          return;
        }
        if (res.code === "INTAKE_INVALID" && res.questionId) {
          // The server names the shop's own field and writes the sentence,
          // because only it knows which rule failed.
          showQuestionError(res.questionId, res.message ?? "Check this answer.");
          return;
        }
        if (res.code === "POLICY_CHANGED" || res.code === "POLICY_NOT_ACCEPTED") {
          // The shop changed (or added) its checklist while this page was
          // open. Show the CURRENT words, clear every tick, and ask again -
          // nothing was booked and the rest of the form is untouched.
          const current = readBookingPolicy(res.policy);
          if (current) bookingPolicy.replace(current);
          setError(current ? POLICY_CHANGED_MESSAGE : POLICY_HINT);
          return;
        }
        if (res.code === "DEPOSIT_TERMS_CHANGED") {
          // The shop made its deposit non-refundable while this page was open.
          // Nothing was booked or charged; show the new terms and ask again.
          const current = readPaymentTerms(res.payment);
          setPaymentTerms((shown) => current ?? (shown ? { ...shown, nonRefundable: true } : shown));
          setError(DEPOSIT_TERMS_CHANGED_MESSAGE);
          return;
        }
        if (res.code === "SERVICE_CHARGE_CONSENT_REQUIRED") {
          // The shop began requiring the card agreement while this page was
          // open. Nothing was booked or held; show the box as required (it is
          // never ticked for them) and ask again.
          const current = readPaymentTerms(res.payment);
          setPaymentTerms(
            (shown) => current ?? (shown ? { ...shown, serviceChargeConsentRequired: true } : shown),
          );
          setError(SERVICE_CHARGE_REQUIRED_MESSAGE);
          return;
        }
        if (res.code === "RATE_LIMITED") {
          setError("Too many attempts just now. Wait a moment and try again.");
          return;
        }
        if (res.code === "SAVED_CARD_UNAVAILABLE") {
          // The saved card on this device is not for the person on the form.
          // Nothing was booked; forget it here and let them add a card.
          forgetDeviceSavedCard(data.shop.slug);
          setDeviceCard(null);
          setError("That saved card can't be used for this booking. Confirm again to add a card.");
          return;
        }
        // The code's last use went (or it changed) after it was checked.
        // Nothing was booked; the total goes back to full.
        if (res.error === "offer_refused") {
          setCodeQuote(null);
          setError(res.message ?? "That code can't be used on this booking.");
          return;
        }
        if (res.code === "CONTACT_SHOP") {
          // The shop takes this person's bookings itself. Nothing was booked,
          // and another time would get the same answer - so no refresh and no
          // "pick another", and never a word about why (bookingErrors.ts).
          setError(`We can't take this booking online. Please contact ${data.shop.name} directly to book.`);
          return;
        }
        if (res.code === "SLOT_UNAVAILABLE" && res.error === "slot_taken") {
          // Refresh availability so the taken slot disappears — day-first
          // refetches the whole day; service-first reloads the SAME pool the
          // calendar was built from (not just one barber), so a merged
          // multi-barber calendar doesn't collapse to a single provider.
          refreshTimesThenSay(SLOT_CONFLICT_MESSAGE);
        } else if (res.error === "no_active_access") {
          setError(
            `Online booking is paused for ${data.shop.name} right now. Please contact the shop directly to book.`,
          );
        } else if (res.error === "invalid_slot" && addOnIds.length > 0) {
          setError(
            "With those add-ons this appointment runs longer than that slot. Try fewer add-ons or a different time.",
          );
        } else if (res.error === "invalid_slot") {
          // The offered time is no longer bookable - almost always because the
          // day moved under them (someone booked, or the barber edited hours)
          // while this page sat open. Say what to DO. This read as
          // "Something went wrong" during the Sep boundary-slot outage, which
          // is why a real customer concluded the product was broken instead of
          // picking another time.
          refreshTimesThenSay("That time isn't available anymore. Pick another slot.");
        } else if (res.error === "day_full") {
          // The API distinguishes "this TIME went" from "this DAY is done" on
          // purpose (a per-service daily cap). Without its own copy this read
          // as "Something went wrong", and the customer retried the same full
          // day until they gave up.
          refreshTimesThenSay("That day is fully booked for this service. Try another day.");
        } else if (res.error === "slot_unavailable_external") {
          // The shop's external calendar (Acuity/Square) refused the mirror, so
          // the booking was rolled back. Their calendar is the authority here.
          refreshTimesThenSay(SLOT_CONFLICT_MESSAGE);
        } else {
          // BOOKING_FAILED and anything unrecognised: a safe generic message.
          // The real cause is in the server log under a sanitized
          // classification - never echoed to the customer.
          setError("Something went wrong. Please try again.");
        }
        return;
      }
      // The server took the booking, so these details are good ones to fill
      // in next time - even when a card screen follows.
      rememberAfterBooking();
      // The saved card this device offered no longer works (removed at the
      // shop, or not this person's): forget it. The booking went ahead with an
      // ordinary card step, which follows below.
      if (res.savedCardRefused) {
        forgetDeviceSavedCard(data.shop.slug);
        setDeviceCard(null);
      }
      // A STANDING APPOINTMENT keeps its series summary across the card step.
      // Set BEFORE the early return below: the confirmation screen reads it
      // after the card clears, and without this a card-on-file series showed a
      // bare "You're booked" with no mention of the other eleven visits.
      setSeriesResult(res.series ?? null);
      setNotInApp(res.inApp?.shown === false);
      // Pay-ahead: the booking is created; collect payment before confirming.
      if (res.paymentClientSecret) {
        // If they leave this screen, this device can pick the booking up again
        // while the hold lasts (unfinishedBooking.ts) - the one way back to a
        // time their own unfinished booking is holding.
        if (res.manageToken && res.paymentExpiresAt && !isDemoShop) {
          rememberUnfinishedBooking(data.shop.slug, {
            token: res.manageToken,
            startsAt: slot,
            expiresAt: res.paymentExpiresAt,
          });
        }
        setManageTokenPending(res.manageToken ?? null);
        setPaymentSecret(res.paymentClientSecret);
        setPayCharge(
          res.paymentAmountCents != null
            ? {
                amountCents: res.paymentAmountCents,
                isDeposit: res.paymentIsDeposit ?? false,
                balanceDueCents: res.paymentBalanceDueCents ?? 0,
                holdMinutes: res.paymentHoldMinutes ?? null,
                expiresAt: res.paymentExpiresAt ?? null,
                kind: res.paymentKind ?? "payment",
                nonRefundable: res.paymentNonRefundable === true,
                optional: res.paymentOptional === true,
              }
            : null,
        );
        return;
      }
      setWasRequest(Boolean(res.pending));
      setConfirmedToken(res.manageToken ?? null);
    })().finally(() => setSubmitting(false)));
  }

  /**
   * The card cleared. Now find out whether ChairBack actually has a booking.
   *
   * Polls the manage endpoint - the one authority that knows, because it reads
   * the appointment row the webhook promotes. Deliberately bounded: after
   * ~25 seconds we stop guessing and tell the customer exactly where things
   * stand, which is far better than either a false confirmation or a spinner
   * with no end.
   */
  async function confirmAfterPayment(token: string) {
    setPayConfirm("checking");

    // 🔴 CARD ON FILE: ASK THE SERVER TO CHECK WITH STRIPE, DON'T WAIT FOR A
    // WEBHOOK. A saved card is promoted by `setup_intent.succeeded`, and if
    // that webhook is slow - or the shop's endpoint was never configured - the
    // hold simply lapses. For a standing appointment that is up to twelve
    // chairs lost at once on a ten-minute fuse.
    //
    // The server does not believe the browser: it retrieves the intent and
    // runs the same path the webhook would. Failure here is not fatal, because
    // the poll below still catches the webhook if it wins the race.
    if (payCharge?.kind === "setup") {
      const verified = await cardSavedAction(token);
      // They asked to keep the card: this browser gets the key to use it
      // next time without typing it (savedCardDevice.ts).
      if (verified.ok && verified.savedCard && !isDemoShop) {
        rememberDeviceSavedCard(data.shop.slug, verified.savedCard);
        setDeviceCard(verified.savedCard);
      }
      // The real number of occurrences that became bookings, counted from the
      // rows after promotion - a chair can be taken while a card is typed, and
      // the screen must not claim it.
      if (verified.ok && verified.series) {
        setSeriesResult((prev) =>
          prev ? { ...prev, booked: verified.series!.booked } : prev,
        );
      }
      // Booked already (an optional card): nothing waited on this card, so
      // there is nothing to poll for. Asking the first visit's status would
      // read "released" for a standing appointment whose first visit was
      // cancelled meanwhile - and tell them none of the rest were booked.
      if (payCharge.optional) {
        setPayConfirm("no");
        setConfirmedToken(token);
        return;
      }
    }

    const deadline = Date.now() + 25_000;
    for (;;) {
      const res = await bookingStatusAction(token);
      if (res.ok && res.status === "BOOKED") {
        forgetUnfinishedBooking(data.shop.slug);
        setUnfinished(null);
        setPayConfirm("no");
        setConfirmedToken(token);
        return;
      }
      // The hold lapsed and the sweep took it (the payment is refunded in
      // full by the same path). Saying so is the only honest option - the
      // alternative is a confirmation for an appointment that does not exist.
      if (res.ok && (res.status === "CANCELED" || res.status === "NO_SHOW")) {
        forgetUnfinishedBooking(data.shop.slug);
        setUnfinished(null);
        setPayConfirm("gone");
        return;
      }
      if (Date.now() >= deadline) {
        setPayConfirm("slow");
        return;
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
  }

  /**
   * "Finish booking": reopen the card step of the booking this device left
   * unfinished. The server decides what is true - the same intent while the
   * hold lasts, BOOKED if the card landed after all, CANCELED once it ran out.
   */
  async function finishUnfinished() {
    if (!unfinished || resuming) return;
    setResuming(true);
    setResumeNote(null);
    const res = await resumeCheckoutAction(unfinished.token);
    setResuming(false);
    if (res.ok && res.status === "BOOKED") {
      forgetUnfinishedBooking(data.shop.slug);
      setUnfinished(null);
      setResumedStartsAt(unfinished.startsAt);
      setConfirmedToken(unfinished.token);
      return;
    }
    if (res.ok && res.finish) {
      setResumedStartsAt(unfinished.startsAt);
      setManageTokenPending(unfinished.token);
      // The same words the first card screen said: they agreed to this there.
      setServiceChargeConsent(res.finish.serviceChargeConsent);
      setPayCharge({
        amountCents: res.finish.amountCents,
        isDeposit: res.finish.isDeposit,
        balanceDueCents: res.finish.balanceDueCents,
        holdMinutes: null,
        expiresAt: res.finish.expiresAt,
        kind: res.finish.kind,
        nonRefundable: res.finish.nonRefundable === true,
      });
      setPaymentSecret(res.finish.clientSecret);
      return;
    }
    if (res.ok) {
      // A definite answer that there is nothing to finish: the hold ran out.
      forgetUnfinishedBooking(data.shop.slug);
      setUnfinished(null);
      setResumeNote("That hold ran out and the time went back on sale. Pick a time below.");
      return;
    }
    // No answer at all (offline): keep the offer - it may still be live.
    setResumeNote("Couldn't reopen it just now. Try again in a moment.");
  }

  // When the repeat control may be shown - and, identically, when a chosen
  // repeat is sent. One expression for both, so they cannot drift.
  const repeatOffered =
    data.shop.recurringAvailable === true && !slotTargeted && addOnIds.length === 0;
  // A saved card covers ONE booking at a time (a standing appointment keeps
  // its own card, as before).
  const standingChosen = repeatOffered && repeat !== null;
  const collectsCard = data.shop.payment?.collects === "card";
  const payingWithSavedCard = collectsCard && deviceCard !== null && useSavedCard && !standingChosen;
  // The unticked box to keep a NEW card for next time - only where a card is
  // being taken now.
  const offerSaveCard = collectsCard && !payingWithSavedCard && !standingChosen && !isDemoShop;
  const repeatMax = Math.max(2, Math.min(52, data.shop.recurringMaxCount ?? 12));

  // Sorted day keys (YYYY-MM-DD; lexicographic == chronological). Everything
  // downstream — the calendar month fallback, the soonest slot, availableDays —
  // derives from this one memo instead of re-sorting the map repeatedly.
  const days = useMemo(() => [...slotsByDay.keys()].sort(), [slotsByDay]);
  const daySlots = day ? (slotsByDay.get(day) ?? []) : [];

  // Set of days (YYYY-MM-DD) that actually have open times — the calendar makes
  // exactly these tappable and dims the rest.
  const availableDays = useMemo(() => new Set(days), [days]);

  // The earliest open time across all loaded days (for the "soonest" button).
  // Slots within a day are already time-sorted; the first day is the earliest.
  const soonest = useMemo(() => {
    const firstDay = days[0];
    if (!firstDay) return null;
    const first = (slotsByDay.get(firstDay) ?? [])[0];
    return first ? { day: firstDay, slot: first } : null;
  }, [days, slotsByDay]);

  /** Jump straight to the earliest open time (day + slot in one tap). */
  function pickSoonest() {
    if (!soonest) return;
    setDay(soonest.day);
    setViewMonth(monthKey(soonest.day));
    setSlot(soonest.slot.startsAt);
    setSlotTargeted(soonest.slot.targeted ?? null);
    setPickedStaffId(soonest.slot.staffIds[0] ?? null);
    if (soonest.slot.targeted) setAddOnIds([]);
  }

  const selectedService = data.services.find((s) => s.id === serviceId) ?? null;

  /**
   * The questions THIS service asks - shop-wide ones plus any scoped to it.
   *
   * 🔴 THE SAME FILTER THE SERVER RUNS before it validates (see
   * engines/bookingIntake.ts). A question the customer was never shown must
   * never be able to refuse their booking, and a mobile job's address field
   * has no business on the one done in the shop's own bay.
   */
  const activeQuestions = useMemo(
    () =>
      data.questions.filter(
        (q) => q.serviceIds.length === 0 || (serviceId !== null && q.serviceIds.includes(serviceId)),
      ),
    [data.questions, serviceId],
  );
  // The barber the booking will actually be written against — named in the
  // upgrade offer so "keeps your time" is a concrete promise, not a vague one.
  const pickedStaffName = pickedStaffId
    ? (data.staff.find((s) => s.id === pickedStaffId)?.name ?? null)
    : null;

  /**
   * The effective price for a service at a chosen SLOT instant.
   *
   * 🔴 THE SERVER'S OWN RESOLVER (config/servicePricing.ts), never a copy of
   * its layer order: holiday date > time-of-day window > weekday > base, in the
   * shop's timezone. The page used to carry its own copy, which skipped the
   * holiday layer - a $45 cut with $75 on Christmas Eve was shown at $45 and
   * booked at $75. Whatever this returns is what priceAtBooking will say.
   */
  function priceForSlot(svc: BookShopData["services"][number], iso: string): number | null {
    return effectivePriceAt(svc.price, {
      at: new Date(iso),
      timezone: tz,
      weekdayOverrides: svc.priceOverrides,
      timeWindows: svc.timeOverrides,
      // Optional only for an API older than this field: it then prices as
      // before rather than failing.
      dateOverrides: svc.dateOverrides ?? null,
    });
  }

  /** Menu label: "$45", "from $45", or "$45-$55" depending on the range. */
  function priceLabel(svc: { priceRange: { min: number; max: number } | null }): string | null {
    if (!svc.priceRange) return null;
    const { min, max } = svc.priceRange;
    if (min === max) return formatPrice(min);
    return `${formatPrice(min)}-${formatPrice(max)}`;
  }

  // The exact price for the slot the customer has chosen (so no surprise). A
  // targeted slot carries its own price - that's its whole point.
  const selectedPrice = slotTargeted
    ? slotTargeted.price
    : selectedService && slot
      ? priceForSlot(selectedService, slot)
      : null;
  // Chosen add-ons' extra price + the combined total shown before booking.
  const addOnsTotal = addOnsForService
    .filter((a) => addOnIds.includes(a.id))
    .reduce((sum, a) => sum + (a.price ?? 0), 0);
  const grandTotal = selectedPrice === null ? null : selectedPrice + addOnsTotal;
  /**
   * What Confirm CHARGES, in cents, for a shop that takes a payment at booking
   * - by the create route's own rule (config/shopPolicy chargeAtBookingCents):
   * a deposit capped at the price, the whole price when paying ahead, and
   * nothing at all for an unpriced visit (it is then paid at the shop). The
   * price it is taken from is the server's too: the slot's price plus add-ons,
   * the add-ons counting even when the service itself has no price.
   */
  const chargeAtConfirmCents =
    paymentTerms?.collects === "payment" && slot !== null
      ? chargeAtBookingCents({
          paymentsMode: paymentTerms.mode,
          depositAmountCents: paymentTerms.depositAmountCents,
          priceCents:
            selectedPrice === null && addOnsTotal === 0
              ? null
              : Math.round(((selectedPrice ?? 0) + addOnsTotal) * 100),
        })
      : null;
  /**
   * One short line telling the customer whether the price they are looking at
   * already has a tip in it.
   *
   * null when the barber has not chosen (and when an older API omits the
   * field entirely) - the page then says nothing at all. Saying "tip not
   * included" for a shop that never said so would invent a policy on their
   * behalf, and saying "included" wrongly would cost their staff money.
   */
  const tipNote =
    data.shop.tipPolicy === "included"
      ? "Tip included"
      : data.shop.tipPolicy === "not_included"
        ? "Tip not included"
        : null;
  const primaryBtn =
    "w-full rounded-xl py-3 text-center text-sm font-semibold transition-transform duration-200 ease-out hover:scale-[1.01] disabled:opacity-50";
  // No focus:outline-none — the global :focus-visible ring must stay visible
  // for keyboard users (WCAG 2.4.7); the border tint alone is too weak.
  const input =
    "w-full rounded-lg border border-offwhite/15 bg-offwhite/5 px-4 py-2.5 text-sm text-offwhite placeholder:text-muted focus:border-offwhite/40";

  async function checkCode() {
    const forStaff = pickedStaffId ?? staffId;
    if (!codeText.trim() || !serviceId || !forStaff || !slot || checkingCode) return;
    setCheckingCode(true);
    setCodeNote(null);
    try {
      const q = await checkCodeAction(data.shop.slug, {
        code: codeText,
        serviceId,
        staffId: forStaff,
        startsAt: slot,
        ...(addOnIds.length > 0 ? { addOnIds } : {}),
      });
      if (q.ok) setCodeQuote(q);
      else setCodeNote(q.message);
    } catch {
      setCodeNote("No answer. Check your connection and try again.");
    } finally {
      setCheckingCode(false);
    }
  }
  // The invalid state is a RED BORDER PLUS A SENTENCE, never colour alone -
  // colour is not information for a customer who cannot see it, and the
  // message below is what actually says how to fix it.
  const invalidInput = "border-danger-soft/70 bg-danger-soft/5";
  /** Join class names, dropping the false branches. */
  const cx = (...parts: (string | false | null | undefined)[]) =>
    parts.filter(Boolean).join(" ");

  /**
   * The message under one field.
   *
   * `role="alert"` on a node that renders only when there IS an error makes
   * every screen reader announce it the moment it appears - a persistent
   * container that merely changes text is announced unreliably. The id pairs
   * with the input's aria-describedby, so the message is also read when the
   * customer tabs back to the field to fix it.
   */
  /** Mark one of the SHOP's questions and put the cursor in it. */
  function showQuestionError(questionId: string, message: string) {
    setError(null);
    setQuestionError({ questionId, message });
    const el = questionRefs.current[questionId];
    el?.scrollIntoView({ block: "center", behavior: "smooth" });
    el?.focus();
  }

  const FieldError = ({ field }: { field: BookingErrorField }) =>
    fieldError?.field === field ? (
      <p id={`book-error-${field}`} role="alert" className="-mt-1 text-xs text-danger-soft">
        {fieldError.message}
      </p>
    ) : null;

  // The time being booked: the one picked on this page, or - when a booking
  // left unfinished was reopened - the one it was holding.
  const shownSlot = slot ?? resumedStartsAt;

  // ---- Payment screen (pay-ahead: booking created, collect card/Apple Pay) ----
  if (paymentSecret !== null && confirmedToken === null) {
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-5 py-10 text-offwhite">
        <div className="rounded-2xl border border-offwhite/10 bg-offwhite/5 p-6">
          {/* 🔴 SAID FIRST, BEFORE ANYTHING ELSE. Customers read "Your time is
              held" as "booked", left this screen, and the hold ran out ten
              minutes later with the time back on sale. */}
          {/* ...unless they ARE booked: a card shop that books without a card
              confirmed them at Confirm, and this card is optional. Saying "Not
              booked yet" there would be the opposite lie. */}
          {payCharge?.optional ? (
            <p className="text-xs font-semibold uppercase tracking-wide text-gold" data-qa="booked-card-optional">
              You&rsquo;re booked
            </p>
          ) : (
            <p className="text-xs font-semibold uppercase tracking-wide text-gold" data-qa="not-booked-yet">
              Not booked yet
            </p>
          )}
          <h1 ref={paymentHeadingRef} tabIndex={-1} className="font-display text-2xl outline-none">
            {payCharge?.kind === "setup"
              ? payCharge.optional
                ? "Add a card to keep on file"
                : "Save a card to confirm"
              : payCharge?.isDeposit
                ? "Deposit to confirm"
                : "Pay to confirm"}
          </h1>
          {shownSlot !== null && (
            <p className="mt-1 text-sm font-medium text-offwhite" data-qa="payment-slot">
              {dateFmt.format(new Date(shownSlot))} · {timeFmt.format(new Date(shownSlot))}
            </p>
          )}
          <p className="mt-1 mb-4 text-sm text-muted">
            {payCharge?.kind === "setup" ? (
              <>
                {payCharge.optional
                  ? `Your appointment is booked. ${data.shop.name} asks for a card to keep on file - you can skip this. You are `
                  : `Your time is held. ${data.shop.name} keeps a card on file — you are `}
                <strong className="text-offwhite">not charged today</strong>
                , and you pay at your visit.
                {/* 🔴 NEVER CONTRADICT THE BOX THEY JUST TICKED. A customer who
                    agreed to a service charge must not then be told the card
                    is "charged only" for a no-show - that is the one sentence
                    on this page that would make the consent look like a trick. */}
                {serviceChargeConsent ? (
                  <>
                    {" "}As you agreed, the shop can also charge it for your service once
                    your appointment is finished
                    {data.shop.payment?.sentence.includes("charged only")
                      ? <>, and for a no-show or a cancellation inside the shop&rsquo;s cancellation window{cardFeeClause}.</>
                      : "."}
                  </>
                ) : data.shop.payment?.sentence.includes("charged only") ? (
                  <> It is charged only for a no-show or a cancellation inside the shop&rsquo;s cancellation window{cardFeeClause}.</>
                ) : (
                  <> It is not charged unless the shop turns on no-show fees.</>
                )}
              </>
            ) : payCharge?.isDeposit ? (
              <>
                Your time is held. Pay a{" "}
                <strong className="text-offwhite">
                  {formatCents(payCharge.amountCents)} deposit
                </strong>{" "}
                to lock it in
                {payCharge.balanceDueCents > 0 ? (
                  <>
                    {" "}
                    — the remaining{" "}
                    <strong className="text-offwhite">
                      {formatCents(payCharge.balanceDueCents)}
                    </strong>{" "}
                    is due at {data.shop.name}.
                  </>
                ) : (
                  <> with {data.shop.name}.</>
                )}
                {payCharge.nonRefundable && <> {DEPOSIT_KEPT_LINE}</>}
              </>
            ) : (
              <>
                Your time is held. Enter payment to lock in your appointment
                with {data.shop.name}.
                {payCharge?.nonRefundable && <> {DEPOSIT_KEPT_LINE}</>}
              </>
            )}
          </p>
          {/*
            The hold is a real deadline now - the appointment does not exist
            until this payment lands, and the chair goes back on sale when the
            window closes. Saying so is the difference between a customer who
            finishes and one who wanders off assuming they are booked.
          */}
          {payCharge?.expiresAt ? (
            <HoldCountdown expiresAt={payCharge.expiresAt} />
          ) : payCharge?.holdMinutes ? (
            <p className="mb-4 text-xs text-muted">
              We&rsquo;ll hold this time for {payCharge.holdMinutes} minutes.
              Your appointment isn&rsquo;t confirmed until this payment goes
              through.
            </p>
          ) : null}
          {/*
            The tip question lands hardest HERE - a card is out and a number is
            on the button. On a DEPOSIT the wording has to be different: the
            deposit is not the whole ticket, so “tip not included” would read
            as though the tip were the only thing left to pay.
          */}
          {tipNote !== null ? (
            <p className="mb-4 text-xs text-muted">
              {payCharge?.isDeposit
                ? data.shop.tipPolicy === "included"
                  ? "Tip is included in your total."
                  : "Tip is not included in your total."
                : data.shop.tipPolicy === "included"
                  ? "Tip is included — nothing more to pay at the shop."
                  : "Tip is not included — you can tip at the shop."}
            </p>
          ) : null}
          {payConfirm === "checking" ? (
            <p role="status" className="py-6 text-center text-sm text-muted">
              {payCharge?.optional
                ? "Card received. Putting it on file…"
                : "Payment received. Confirming your booking…"}
            </p>
          ) : payConfirm === "slow" ? (
            <div role="status" className="rounded-xl border border-offwhite/10 bg-offwhite/5 p-4 text-sm">
              <p className="font-medium">
                {payCharge?.optional ? "You're booked, and your card went through." : "Your payment went through."}
              </p>
              <p className="mt-1 text-muted">
                {payCharge?.optional
                  ? `${data.shop.name} is still putting the card on file - this usually takes a few seconds. You can check this link any time.`
                  : `We're still confirming with ${data.shop.name} — this usually takes a few seconds. Your confirmation will arrive by email, and you can check this link any time.`}
              </p>
              {manageTokenPending && (
                <Link
                  href={`/book/manage/${manageTokenPending}`}
                  className="mt-3 inline-block underline underline-offset-4"
                >
                  Check my appointment
                </Link>
              )}
            </div>
          ) : payConfirm === "gone" ? (
            <div role="alert" className="rounded-xl border border-warning-soft/30 bg-warning-soft/10 p-4 text-sm text-warning-soft">
              <p className="font-medium">
                {seriesResult
                  ? "None of those dates could be held long enough to finish."
                  : "That time was released before the payment landed."}
              </p>
              <p className="mt-1 text-warning-soft/80">
                You have not been charged — anything taken is refunded in full, and
                the card you entered has been let go.
                {seriesResult
                  ? " No visits were booked. Please start again, or call "
                  : " Please pick another time, or call "}
                {data.shop.name}.
              </p>
              {/* A full reload is the reset: it clears the payment secret, the
                  charge, the held slot and the series in one step, and the
                  unfinished-booking memory was already forgotten above. The
                  copy told them to pick another time with nothing to tap. */}
              <button
                type="button"
                onClick={reloadPage}
                className="mt-3 rounded-xl border border-warning-soft/40 px-4 py-2 text-sm font-medium text-amber-100"
              >
                {seriesResult ? "Start again" : "Pick another time"}
              </button>
            </div>
          ) : (
            <PaymentStep
              clientSecret={paymentSecret}
              // The SERVER's figure for this charge, or no figure at all ("Pay &
              // confirm"). It used to fall back to the service price, which is
              // not what a deposit, an add-on or a holiday price charges.
              amountLabel={
                payCharge?.kind === "setup"
                  ? null
                  : payCharge
                    ? formatCents(payCharge.amountCents)
                    : null
              }
              intent={payCharge?.kind === "setup" ? "setup" : "payment"}
              accent={accent}
              // Where a redirect-based method returns to. The manage page is
              // the honest destination: it survives losing every scrap of
              // component state and shows the appointment itself.
              returnUrl={
                manageTokenPending && typeof window !== "undefined"
                  ? `${window.location.origin}/book/manage/${manageTokenPending}`
                  : typeof window !== "undefined"
                    ? window.location.href
                    : ""
              }
              onPaid={() => {
                if (manageTokenPending) void confirmAfterPayment(manageTokenPending);
                else setPayConfirm("slow");
              }}
              // Booked already (an optional card): Skip goes straight to the
              // confirmation they already have. No server call - nothing waits
              // on the card.
              onSkip={
                payCharge?.optional && manageTokenPending
                  ? () => setConfirmedToken(manageTokenPending)
                  : undefined
              }
            />
          )}
          {payConfirm === "no" && (
            <p className="mt-3 text-center text-[11px] text-muted">
              Powered by Stripe. Your card details never touch {data.shop.name}.
            </p>
          )}
        </div>
      </main>
    );
  }

  // ---- Confirmation screen ----
  if (confirmedToken !== null) {
    // The client half (they agreed, and gave a phone) AND the shop half.
    const textsReminder = consent && phone.trim() !== "" && data.shop.textReminders === true;
    // Who the visit is with - the person it is written against. Null for
    // "anyone", and after a payment redirect, which keeps only the time.
    const bookedWithName = data.staff.find((s) => s.id === (pickedStaffId ?? staffId))?.name ?? null;
    return (
      <main className="mx-auto min-h-screen max-w-md px-5 pb-10 pt-3 text-offwhite">
        {data.shop.slug === DEMO.SHOP_SLUG && <DemoTour route="book" />}
        {/* Done, top right (the Studio "Booked" board): back to wherever the
            customer started - in the app WebView the confirmation was a dead
            end with no browser chrome. CustomerBack renders only when there is
            somewhere to go, so the row keeps its height either way. */}
        <div className="flex min-h-[44px] justify-end">
          <CustomerBack
            label="Done"
            className="flex min-h-[44px] items-center px-2 text-[15px] font-semibold text-offwhite"
          />
        </div>
        {/* data-tour: keep in sync with packages/config/src/demoTour.ts */}
        <div data-tour="confirmation" className="mt-1">
          {/* Booked is green, everywhere a booking is booked. A request is not
              booked yet, so it keeps the shop's colour. */}
          <div
            aria-hidden="true"
            className={`mb-4 flex h-[52px] w-[52px] items-center justify-center rounded-full ${
              wasRequest ? "" : "bg-emerald-soft/15 text-emerald-soft"
            }`}
            style={wasRequest ? { backgroundColor: `${accent}22`, color: accentInk } : undefined}
          >
            <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round">
              <path d="M20 6 9 17l-5-5" />
            </svg>
          </div>
          <h1
            ref={confirmHeadingRef}
            tabIndex={-1}
            className="font-display text-[30px] leading-9 outline-none"
          >
            {wasRequest ? "Request sent" : "You're booked!"}
          </h1>
          <p className="mt-1.5 text-[15px] text-muted">
            {/* Confirmations go by EMAIL now (SMS confirmation is off for
                cost - see appointmentNotify.ts); the reminder TEXT stays. The
                promises below must track the channels that actually fire. */}
            {wasRequest ? (
              <>
                {data.shop.name} will review your request and confirm your time.
                {email.trim()
                  ? " We'll email you as soon as it's approved."
                  : " Save this page to check the status."}
              </>
            ) : (
              <>
                {data.shop.name} has your appointment.
                {email.trim() ? " We'll email your confirmation." : ""}
                {/* Only when a text can really go: texting is a platform
                    switch (off for weeks at a time) and a Premium feature. */}
                {textsReminder ? " We'll text you a reminder before your visit." : ""}
                {!email.trim() && !textsReminder
                  ? " Save this page to manage your appointment."
                  : ""}
              </>
            )}
          </p>
          {/* Spell out WHEN — "You're booked!" with no date/time forced the
              customer into the manage page just to see what they booked. A
              date tile with an ink band, then the day and time on the shop's
              clock, the service and who it is with, and the shop. */}
          {shownSlot !== null && (
            <div className="mt-5 flex gap-3.5 rounded-2xl border border-subtle bg-charcoal-800 p-4 shadow-ambient">
              <span className="w-14 shrink-0 self-start overflow-hidden rounded-xl border border-subtle text-center">
                <span className="block bg-primary text-[11px] font-semibold uppercase leading-[18px] tracking-[0.04em] text-on-primary">
                  {new Intl.DateTimeFormat("en-US", { timeZone: tz, month: "short" }).format(
                    new Date(shownSlot),
                  )}
                </span>
                <span className="block font-display text-2xl leading-[34px] tabular-nums">
                  {new Intl.DateTimeFormat("en-US", { timeZone: tz, day: "numeric" }).format(
                    new Date(shownSlot),
                  )}
                </span>
              </span>
              <span className="min-w-0">
                <span className="block font-semibold tabular-nums">
                  {new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "long" }).format(
                    new Date(shownSlot),
                  )}
                  , {timeFmt.format(new Date(shownSlot))}
                </span>
                {selectedService ? (
                  <span className="block text-sm text-muted">
                    {selectedService.name}
                    {bookedWithName ? ` with ${bookedWithName}` : ""}
                  </span>
                ) : null}
                <span className="block text-sm text-muted">{data.shop.name}</span>
              </span>
            </div>
          )}
          {/* A standing appointment: what actually landed, and WHICH dates did
              not. A customer who asked for twelve and got ten must hear it
              here, not from a missing reminder in March. */}
          {seriesResult && (
            <p className="mt-2 text-sm">
              <span className="font-semibold">
                {seriesResult.booked} of {seriesResult.total} visits booked
              </span>
              {seriesResult.skipped.length > 0 && (
                <span className="block text-xs text-muted">
                  Already taken, so not booked:{" "}
                  {seriesResult.skipped.map((d) => dateFmt.format(new Date(d))).join(", ")}.
                  Book those separately if you still want them.
                </span>
              )}
              {/* Dates lost BETWEEN booking and the card clearing. The count
                  above comes from the rows after the series settled, so it is
                  already right; this names the shortfall the list above cannot
                  account for, rather than letting the two silently disagree. */}
              {seriesResult.booked + seriesResult.skipped.length < seriesResult.total && (
                <span className="block text-xs text-muted">
                  {seriesResult.total - seriesResult.booked - seriesResult.skipped.length} more
                  {" "}
                  {seriesResult.total - seriesResult.booked - seriesResult.skipped.length === 1
                    ? "date was"
                    : "dates were"}{" "}
                  taken while you were paying. Call {data.shop.name} to find replacements.
                </span>
              )}
            </p>
          )}
          {/* Booked from the ChairBack app as themselves, but onto a record
              that also carries a phone or email the account has not
              confirmed: the booking is real, but the app cannot list it (it
              shows only what the account proves is theirs). A booking typed
              for someone else never gets this line - the API sends no inApp.
              Say so here, with the fix, rather than let "Nothing is booked"
              in the app be how they find out. */}
          {notInApp && (
            <p className="mt-2 text-sm text-muted" data-testid="not-in-app">
              To see this in the ChairBack app, add the phone number or email you booked with in
              the app under Profile.
            </p>
          )}
          {/* 🔴 NOT FOR A REQUEST. `wasRequest` means the barber has not said
              yes yet — a Wallet pass sitting in someone's phone saying they
              have an appointment they do NOT yet have is worse than no pass.
              The confirmation email applies the same rule; it waits for the
              approval. */}
          {!wasRequest && (
            <div className="mt-4">
              <AddToWallet
                href={`/book/manage/${confirmedToken}/wallet-pass`}
                available={data.walletPass?.appointment ?? false}
                label="Add this appointment to Apple Wallet"
                // Enables the in-app native path; ignored in Safari.
                manageToken={confirmedToken}
              />
            </div>
          )}
          {/* The owner's note ("Please arrive 10 minutes early"). Not on a
              request: nothing is booked yet, and its approval email carries it. */}
          {!wasRequest && <ClientNoteBlock shopName={data.shop.name} note={data.shop.clientNote} />}
          <ShopLocationBooked location={data.shop.location} />
          {/* The one moment a customer is certain to be pleased with us, and
              the one page they are most likely to come back to - so it is where
              "Open in ChairBack" belongs. openPath is the MANAGE page rather
              than the booking page: what they will want next is this booking,
              not another one. Renders nothing off iOS, and nothing at all
              inside the app (they already have it). */}
          <div className="mt-6">
            <GetTheApp
              surface="confirmation"
              serviceNoun={vocab.serviceNoun}
              openPath={`/book/manage/${confirmedToken}`}
            />
          </div>
          {data.shop.payDirect && (
            <PayDirectInfo
              payDirect={data.shop.payDirect}
              shopName={data.shop.name}
              accent={accent}
            />
          )}
          {/* The manage page closes the screen as a quiet link (the Studio
              "Booked" board), not a button shouting over the confirmation.
              🔴 No promise that they CAN move or cancel: a shop may switch
              that off, or the visit may already be inside its cutoff - the
              manage page says which. */}
          <div className="mt-8 border-t border-subtle pt-4 text-center text-sm text-muted">
            {wasRequest ? "Want to check on it?" : "Need to change something?"}
            <Link
              href={`/book/manage/${confirmedToken}`}
              className="flex min-h-[44px] items-center justify-center text-[15px] font-semibold"
              style={{ color: accentInk }}
            >
              {wasRequest ? "View my request" : "Manage booking"}
            </Link>
          </div>
        </div>
      </main>
    );
  }

  // ---- Booking paused (lapsed shop) - honest notice instead of a flow that
  // would dead-end with a 403 at the final submit. ----
  if (data.shop.bookingPaused) {
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-5 py-10 text-offwhite">
        <div className="rounded-2xl border border-offwhite/10 bg-offwhite/5 p-6 text-center">
          {data.shop.logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={data.shop.logoUrl}
              alt={data.shop.name}
              className="mx-auto mb-3 h-14 w-14 rounded-full object-cover"
            />
          ) : null}
          <h1 className="font-display text-2xl">Online booking is paused</h1>
          <p className="mt-2 text-sm text-muted">
            {data.shop.name} isn&apos;t taking online bookings right now. Please
            contact the shop directly to book your next appointment.
          </p>
          {data.shop.waitlistEnabled && (
            <div className="mt-5 text-left">
              <WaitlistForm
                slug={data.shop.slug}
                shopName={data.shop.name}
                accent={accent}
              />
            </div>
          )}
        </div>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-md px-5 py-8 text-offwhite">
      {/* Swipe down at the top to reload. Open times are the one thing on this
          page that goes stale while you look at it - somebody else books the
          4:30 - and a customer on a phone (or inside the iOS shell, which has
          no browser chrome at all) has no refresh button to reach for.

          Deliberately mounted HERE, in the menu/calendar flow, and not in the
          payment or confirmation screens above: those return early, so the
          gesture simply does not exist on them. A reload after
          `paymentSecret` is issued would throw away the Stripe client secret
          while the slot is already held, and one on the confirmation screen
          would wipe the booking's manage link off the screen. Refreshing must
          never be able to cost a customer the thing they just did. */}
      <PullToRefresh />
      {/*
        WHY THE LOST-SLOT MESSAGE LIVES AT THE TOP.

        🔴 It used to render at the very BOTTOM of this page, after the whole
        calendar and every service. When a slot is taken out from under a
        customer, the page refreshes the times and drops them back on the time
        step - scrolled to the top - so the one sentence explaining what just
        happened sat several screens below where they were looking. Render QA
        caught it: the dead chip really had disappeared and the copy really was
        in the DOM, and a real customer would still have watched a list quietly
        rearrange itself for no stated reason. That is exactly the "the product
        is broken" reading the conflict copy exists to prevent.

        Focused as well as shown, so a screen reader announces it and a phone
        brings it into view.
      */}
      {error && !slot && (
        <p
          ref={conflictRef}
          role="alert"
          tabIndex={-1}
          className="mb-4 rounded-xl border border-warning-soft/30 bg-warning-soft/10 px-3 py-2.5 text-center text-sm text-warning-soft outline-none"
        >
          {error}
        </p>
      )}
      {/* Guided client-experience tour — demo tenant only. Step anchors are the
          data-tour attributes below (keep in sync with
          packages/config/src/demoTour.ts). */}
      {data.shop.slug === DEMO.SHOP_SLUG && <DemoTour route="book" />}
      {/* Barber-only "back to dashboard" (only when opened from the dashboard). */}
      <BackToDashboard
        fallbackHref="/dashboard/booking"
        className="mb-4 inline-flex items-center rounded-md border border-offwhite/15 bg-offwhite/5 px-3.5 py-2 text-xs font-medium text-muted transition-colors hover:text-offwhite"
      />

      <header className="mb-6 text-center">
        {data.shop.logoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={data.shop.logoUrl}
            alt={data.shop.name}
            className="mx-auto mb-3 h-16 w-16 rounded-full border border-offwhite/10 bg-offwhite/5 object-cover"
          />
        ) : null}
        <h1 className="font-display text-2xl tracking-tight">Book at {data.shop.name}</h1>
        {/* The handle, under the name — this page is what gets pasted into an
            Instagram bio, so the trip back to the shop's feed should be one tap.
            Stored without the "@"; we render it. */}
        {data.shop.instagramHandle && (
          <a
            href={`https://instagram.com/${data.shop.instagramHandle}`}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-2 inline-block text-sm font-medium text-muted transition-colors hover:text-offwhite"
          >
            @{data.shop.instagramHandle}
          </a>
        )}
        {/* Where they are going, before they book - not first in the email. */}
        <ShopLocationLine location={data.shop.location} />
      </header>

      {/* A booking this device started and left at its card step. Its time is
          held BY that booking, so without this the customer who comes back
          finds their own time taken - and believes they were booked. */}
      {unfinished && (
        <div
          role="status"
          className="mb-6 rounded-xl border border-gold/40 bg-gold/10 p-4 text-sm"
          data-qa="unfinished-booking"
        >
          <p className="text-xs font-semibold uppercase tracking-wide text-gold">Not booked yet</p>
          <p className="mt-1 text-offwhite">
            You didn&rsquo;t finish booking {dateFmt.format(new Date(unfinished.startsAt))} at{" "}
            {timeFmt.format(new Date(unfinished.startsAt))}. It&rsquo;s held for you until{" "}
            {timeFmt.format(new Date(unfinished.expiresAt))}.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void finishUnfinished()}
              disabled={resuming}
              aria-busy={resuming}
              className="rounded-md px-4 py-2 text-xs font-semibold disabled:opacity-60"
              style={{ backgroundColor: accent, color: onAccent }}
            >
              {resuming ? "Opening…" : "Finish booking"}
            </button>
            <button
              type="button"
              onClick={() => {
                forgetUnfinishedBooking(data.shop.slug);
                setUnfinished(null);
              }}
              className="rounded-md border border-subtle px-4 py-2 text-xs font-medium text-muted transition-colors hover:text-offwhite"
            >
              Not now
            </button>
          </div>
        </div>
      )}
      {resumeNote && (
        <p role="alert" className="mb-6 text-center text-xs text-muted" data-qa="resume-note">
          {resumeNote}
        </p>
      )}

      {/* Standing waitlist entry: available regardless of slot availability. */}
      {data.shop.waitlistEnabled && (
        <div className="mb-6" data-tour="waitlist">
          {waitlistMode === "standing" ? (
            <WaitlistForm
              slug={data.shop.slug}
              shopName={data.shop.name}
              accent={accent}
              // A person chosen in the row below carries into the waitlist.
              staffId={chosenPerson?.id}
              serviceLabel={
                chosenPerson ? `your ${vocab.serviceNoun} with ${chosenPerson.name}` : undefined
              }
              onDone={() => setWaitlistMode(null)}
            />
          ) : (
            <button
              type="button"
              onClick={() => setWaitlistMode("standing")}
              className="w-full rounded-xl border border-offwhite/15 py-2.5 text-center text-xs font-medium text-muted transition-colors hover:text-offwhite"
            >
              Can’t find a time? Join the waitlist →
            </button>
          )}
        </div>
      )}

      {/* The calendar, on top — dates only. The day's actual times live on the
          service cards below (each service shows its own bookable chips), so a
          separate time rail here would just duplicate them. */}
      {dayFirst && !serviceChosenView && (
        <Section
          title="1 · Pick a day"
          back={
            <CustomerBack
              label={`← Back to ${data.shop.name}`}
              fallbackHref={`/s/${data.shop.slug}`}
              className="text-xs text-muted transition-colors hover:text-offwhite"
            />
          }
        >
          {/* WHO WITH. Only a shop with two or more people shows this; a
              one-person shop has nobody to choose between. Starts on "Any
              available" (the time goes to whoever is least booked that day);
              tapping a person narrows the calendar and the times to them.
              A sideways-scrolling strip so a big team never pushes the
              calendar down the page. */}
          {peopleToChoose.length > 0 && (
            <div className="mb-4 min-w-0" data-testid="person-row">
              <p className="mb-2 text-xs font-semibold text-muted" id="person-row-label">
                Choose your {vocab.providerNoun}
              </p>
              <div
                role="group"
                aria-labelledby="person-row-label"
                className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1"
              >
                <button
                  type="button"
                  onClick={() => choosePerson(null)}
                  aria-pressed={chosenPerson === null}
                  className="flex h-11 shrink-0 items-center rounded-full border px-4 text-sm font-medium transition-colors"
                  style={{
                    borderColor: chosenPerson === null ? accent : `rgb(var(--cb-fg) / 0.15)`,
                    backgroundColor: chosenPerson === null ? `${accent}14` : "transparent",
                  }}
                >
                  Any available
                </button>
                {peopleToChoose.map((p) => {
                  const on = chosenPerson?.id === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => choosePerson(p.id)}
                      aria-pressed={on}
                      className="flex h-11 shrink-0 items-center gap-2 rounded-full border py-1 pl-1.5 pr-4 text-sm font-medium transition-colors"
                      style={{
                        borderColor: on ? accent : `rgb(var(--cb-fg) / 0.15)`,
                        backgroundColor: on ? `${accent}14` : "transparent",
                      }}
                    >
                      {p.imageUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={p.imageUrl} alt="" className="h-8 w-8 rounded-full object-cover" />
                      ) : (
                        <span
                          aria-hidden
                          className="flex h-8 w-8 items-center justify-center rounded-full text-xs font-semibold"
                          style={{ backgroundColor: `${accent}22`, color: accentInk }}
                        >
                          {p.name.charAt(0)}
                        </span>
                      )}
                      <span className="max-w-[9rem] truncate">{p.name}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          {/* Soonest-available shortcut: one tap to the earliest open time
              across every service (the day loads and the exact slot binds).
              Hidden once a person is chosen: the scan is shop-wide, so its
              soonest time may belong to somebody else. */}
          {!chosenPerson && openInfo && openInfo !== "unavailable" && openInfo.soonest && (
            <button
              type="button"
              onClick={pickSoonestOpen}
              className="mb-3 flex w-full items-center justify-between rounded-xl border px-4 py-3 text-left transition-colors"
              style={{
                borderColor:
                  slot === openInfo.soonest.startsAt
                    ? accent
                    : `rgb(var(--cb-fg) / 0.15)`,
              }}
            >
              <span className="text-sm font-semibold" style={{ color: accentInk }}>
                Soonest available
              </span>
              <span className="text-sm text-muted">
                {dateFmt.format(new Date(openInfo.soonest.startsAt))} ·{" "}
                {timeFmt.format(new Date(openInfo.soonest.startsAt))}
              </span>
            </button>
          )}
          <MonthCalendar
            viewMonth={dayMonth ?? dayFirstFallbackMonth}
            availableDays={calendarDays}
            bookedOutDays={bookedOutDays}
            selectedDay={dayDate}
            accent={accent}
            onAccent={onAccent}
            labelForDay={(d) => dateFmt.format(new Date(`${d}T12:00:00Z`))}
            onPrevMonth={() => setDayMonth((m) => addMonths(m ?? dayFirstFallbackMonth, -1))}
            onNextMonth={() => setDayMonth((m) => addMonths(m ?? dayFirstFallbackMonth, 1))}
            onPickDay={(d) => {
              // A real tap: clear the auto-pick marker (this day is the
              // customer's choice now) and any pending soonest-chip binding.
              autoPickedDay.current = null;
              pendingSoonest.current = null;
              pickDay(d);
              // Scroll to the services, which is where the answer to the tap
              // appears. Deliberately HERE and not inside pickDay: the page
              // auto-picks the soonest open day on load, and scrolling the
              // customer down the page before they've touched anything would
              // be worse than the problem this fixes.
              requestAnimationFrame(() => revealElement(servicesSectionRef.current));
            }}
          />
          {dayDate !== null && data.shop.holidayNames?.[dayDate] && (
            <p className="mt-2 text-center text-sm font-semibold" data-testid="holiday-name">
              {data.shop.holidayNames[dayDate]}
            </p>
          )}
        </Section>
      )}

      {/* THE MENU — the grouped service cards, right below the calendar. Each
          group is a COLLAPSED dropdown card — one tap opens its services with
          the selected day's open times inside; ungrouped services follow. Fed
          by the selected day's bundle fetch — the soonest open day is
          auto-selected on load, so an opened card shows real times instantly.
          Tapping a service's time chip books it. */}
      {dayFirst && !serviceChosenView && (
        <Section title="2 · Choose a service" tour="services" innerRef={servicesSectionRef}>
          {/* ABOVE THE SERVICES, not under the whole flow: a parent booking three
              sons never scrolled that far and booked them one at a time (a
              barber's report, 2026-11-08).

              🔴 A PLAIN <a>, NOT next/link, for the same reason as the chat door
              in page.tsx: tapped while the openings load, a client-router
              navigation can wait behind that request and never happen, and this
              is now on screen during exactly that load.

              Hidden when the shop collects at booking, because the API refuses
              a group outright for those shops; offering the link would walk
              someone into a refusal. */}
          {!data.shop.payment?.collects && (
            <a
              href={`/book/${data.shop.slug}/group`}
              className="mb-3 inline-block text-sm text-offwhite underline transition-colors hover:text-gold"
            >
              Booking for 2 or 3 people?
            </a>
          )}
          {(dayLoading ||
            (!dayData && !dayError && calendarDays.size > 0) ||
            // Availability still in flight. /day answers in ~1s while the
            // open-days sweep takes several, so an empty landing day would
            // otherwise flash the full "nothing left today" dead end — with no
            // Next-available button, because that needs the sweep — on every
            // single page load before quietly re-aiming. Read as loading until
            // we actually know.
            (openInfo === null && dayEmpty)) && (
            <p className="text-sm text-muted">Checking the day&apos;s openings…</p>
          )}
          {!dayLoading && dayError && (
            <div className="flex flex-wrap items-center gap-3" role="alert">
              <p className="text-sm text-muted">
                Couldn&apos;t load this day&apos;s times.
              </p>
              <button
                type="button"
                onClick={() => dayDate && pickDay(dayDate)}
                className="rounded-md border border-offwhite/15 px-4 py-1.5 text-xs font-medium transition-colors hover:bg-white/[0.06]"
              >
                Try again
              </button>
            </div>
          )}
          {!dayLoading && !dayError && calendarDays.size === 0 && !chosenPerson && (
            <p className="text-sm text-muted">
              No open days right now — check back soon.
            </p>
          )}
          {!dayLoading && !dayError && calendarDays.size === 0 && chosenPerson && (
            <div className="flex flex-col gap-3">
              <p className="text-sm text-muted" role="status">
                {chosenPerson.name} has no open days right now.
              </p>
              <button
                type="button"
                onClick={() => choosePerson(null)}
                className="w-full rounded-xl border px-4 py-3 text-left text-sm font-semibold transition-colors"
                style={{ borderColor: accent, color: accentInk }}
              >
                See any available {vocab.providerNoun} →
              </button>
            </div>
          )}
          {!dayLoading && dayData && visibleDay && (
            <div className="flex flex-col gap-5">
              {/* The booked-out screen leads on a day with no times at all -
                  the group cards below it (all closed) are context, the next
                  open day and the waitlist are the way forward. */}
              {dayEmpty && openInfo !== null && renderDayEmpty()}

              {/* Services, grouped into the barber's collapsible group cards.
                  EVERY group shows, open or not: a group with no times this
                  day says so rather than vanishing. Held back while the
                  "Checking…" line is up on an empty day, so a day still being
                  read never looks like a finished answer. */}
              {!(dayEmpty && openInfo === null) &&
                visibleDay.groups.map((b) => {
                const open = expandedGroups.has(b.id);
                return (
                  <div
                    key={b.id}
                    data-testid="day-group"
                    className="overflow-hidden rounded-xl border border-offwhite/12"
                  >
                    <button
                      type="button"
                      onClick={(e) =>
                        toggleDayGroup(b.id, e.currentTarget.parentElement)
                      }
                      aria-expanded={open}
                      className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-white/[0.03]"
                    >
                      <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                        <span className="text-sm font-semibold">{b.name}</span>
                        <span className="text-xs text-muted">
                          {b.closed
                            ? "No times this day"
                            : `${b.services.length} ${b.services.length === 1 ? "service" : "services"}`}
                        </span>
                      </span>
                      <span
                        aria-hidden
                        className="shrink-0 text-muted transition-transform"
                        style={{ transform: open ? "rotate(180deg)" : "none" }}
                      >
                        ▾
                      </span>
                    </button>
                    {open && (
                      <div className="flex flex-col gap-3 border-t border-offwhite/8 p-3">
                        {b.services.map((svc) => dayServiceRow(svc))}
                      </div>
                    )}
                  </div>
                );
              })}
              {visibleDay.ungrouped.length > 0 && (
                <div>
                  {visibleDay.groups.length > 0 && (
                    <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">
                      More services
                    </h3>
                  )}
                  <div className="flex flex-col gap-3">
                    {visibleDay.ungrouped.map((svc) => dayServiceRow(svc))}
                  </div>
                </div>
              )}
            </div>
          )}
        </Section>
      )}

      {/* Step 1: service (service-first shops; retained but unreachable while
          the combined groups+calendar layout is forced for every shop). */}
      {!dayFirst && (
      <Section
        title="1 · Choose a service"
        tour="services"
        back={
          // Pops real history when there is any (in the app: back to the
          // rewards home or shop page the customer came from), else falls
          // back to the shop page — never a dead end.
          <CustomerBack
            label={`← Back to ${data.shop.name}`}
            fallbackHref={`/s/${data.shop.slug}`}
            className="text-xs text-muted transition-colors hover:text-offwhite"
          />
        }
      >
        <div className="flex flex-col gap-5">
          {/* Only services a barber actually offers (bookableServices) — an
              unbookable service would dead-end the wizard. Rich card layout
              (photo + description + calendar-color rail) is from #114. When the
              shop has service groups, the menu mirrors that taxonomy: one
              uppercase header per group (members in their saved order), then
              everything ungrouped under "More services" — the same presentation
              as the day view's bundles. No groups = the untouched flat list. */}
          {[
            ...menuSections.sections.map((sec) => ({
              key: sec.id,
              name: sec.name,
              services: sec.services,
            })),
            ...(menuSections.ungrouped.length > 0
              ? [
                  {
                    key: "__ungrouped__",
                    // Headerless when there are no group sections at all.
                    name: menuSections.sections.length > 0 ? "More services" : null,
                    services: menuSections.ungrouped,
                  },
                ]
              : []),
          ].map((sec) => (
            <div key={sec.key}>
              {sec.name && (
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">
                  {sec.name}
                </h3>
              )}
              <div className="flex flex-col gap-2">
                {sec.services.map((s) => {
                  const selected = serviceId === s.id;
                  // The barber's calendar color, echoed as a left-edge accent stripe
                  // so the customer sees the same coding. null = no stripe.
                  const stripe = serviceColorHex(s.color);
                  const durationLabel =
                    s.durationRange.min === s.durationRange.max
                      ? `${s.durationMin} min`
                      : `${s.durationRange.min}-${s.durationRange.max} min`;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => pickService(s.id)}
                      aria-pressed={selected}
                      className="overflow-hidden rounded-xl border text-left transition-colors"
                      style={{
                        borderColor: selected ? accent : `rgb(var(--cb-fg) / 0.12)`,
                        backgroundColor: selected ? `${accent}14` : "transparent",
                        // A 3px color rail on the leading edge when the service has one.
                        borderLeft: stripe ? `3px solid ${stripe}` : undefined,
                      }}
                    >
                      <div className="flex items-start gap-3 px-4 py-3">
                        {s.imageUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={s.imageUrl}
                            alt=""
                            className="h-14 w-14 shrink-0 rounded-lg border border-offwhite/10 object-cover"
                          />
                        ) : null}
                        <span className="min-w-0 flex-1">
                          <span className="flex items-baseline justify-between gap-3">
                            <span className="block text-sm font-medium">{s.name}</span>
                            {priceLabel(s) && (
                              <span className="shrink-0 text-sm text-muted">{priceLabel(s)}</span>
                            )}
                          </span>
                          <span className="mt-0.5 block text-xs text-muted">{durationLabel}</span>
                          {/* Barber's description. whitespace-pre-line keeps the line
                              breaks so an "INCLUDES:" list renders as a list. */}
                          {s.description && (
                            <span className="mt-1.5 block whitespace-pre-line text-xs leading-relaxed text-muted/90">
                              {s.description}
                            </span>
                          )}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
          {bookableServices.length === 0 && (
            <p className="text-sm text-muted">No services available yet.</p>
          )}
        </div>
      </Section>
      )}

      {/* Step 2: provider — only for services offered by more than one barber.
          A single-barber service skips this and lands on the calendar. */}
      {!dayFirst && serviceId && isMultiBarber && (
        <Section
          title={`2 · Choose your ${vocab.providerNoun}`}
          back={<BackStep onClick={backToService} />}
          focusOnMount={!demoTour}
        >
          <div className="flex flex-col gap-2">
            {staffForService.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => pickStaff(s.id)}
                aria-pressed={staffId === s.id}
                className="flex items-center gap-3 rounded-xl border px-4 py-3 text-left transition-colors"
                style={{
                  borderColor: staffId === s.id ? accent : `rgb(var(--cb-fg) / 0.12)`,
                  backgroundColor: staffId === s.id ? `${accent}14` : "transparent",
                }}
              >
                {s.imageUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={s.imageUrl} alt={s.name} className="h-9 w-9 rounded-full object-cover" />
                ) : (
                  <span
                    className="flex h-9 w-9 items-center justify-center rounded-full text-sm font-semibold"
                    style={{ backgroundColor: `${accent}22`, color: accentInk }}
                  >
                    {s.name.charAt(0)}
                  </span>
                )}
                <span className="text-sm font-medium">{s.name}</span>
              </button>
            ))}
          </div>
        </Section>
      )}

      {/* Time step: calendar + slot. Numbered 3 for multi-barber shops (after
          provider) or 2 when the provider step was skipped. Back goes to the
          provider step if there was one, else back to the service list. */}
      {serviceId && staffId && (
        <Section
          // Day-first, this calendar only appears for a service that came in
          // already chosen, and it is then the page's only calendar (step 1).
          title={
            dayFirst
              ? `1 · Pick a time for ${bookableServices.find((s) => s.id === serviceId)?.name ?? "your service"}`
              : `${timeStepNo} · Pick a time`
          }
          tour="slots"
          back={
            <BackStep onClick={isMultiBarber ? backToProvider : backToService} />
          }
          focusOnMount={!demoTour}
          // "Book again" lands HERE, not on the menu above it (see prefillLanded).
          revealOnMount={!demoTour && prefillLanded}
        >
          {loadingSlots ? (
            <p role="status" className="text-sm text-muted">
              Loading available times…
            </p>
          ) : days.length === 0 ? (
            <div className="flex flex-col gap-3">
              <p className="text-sm text-muted">
                No open times in the next {data.shop.bookingMaxDays} days.
                {/* Only multi-barber shops have another provider to try; a solo
                    shop's provider step is skipped, so don't send them looking
                    for one that isn't there. */}
                {isMultiBarber ? " Try another provider" : ""}
                {data.shop.waitlistEnabled
                  ? isMultiBarber
                    ? " — or join the waitlist"
                    : " Join the waitlist below"
                  : ""}
                .
              </p>
              {data.shop.waitlistEnabled &&
                (waitlistMode === "slot" ? (
                  <WaitlistForm
                    slug={data.shop.slug}
                    shopName={data.shop.name}
                    accent={accent}
                    serviceId={serviceId ?? undefined}
                    staffId={staffId ?? undefined}
                    serviceLabel={selectedService?.name}
                    onDone={() => setWaitlistMode(null)}
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => setWaitlistMode("slot")}
                    className="w-full rounded-xl border py-3 text-center text-sm font-semibold transition-colors"
                    style={{ borderColor: accent, color: accentInk }}
                  >
                    Join the waitlist
                  </button>
                ))}
            </div>
          ) : (
            <>
              {/* Soonest-available shortcut: one tap to the earliest open time. */}
              {soonest && (
                <button
                  type="button"
                  onClick={pickSoonest}
                  className="mb-3 flex w-full items-center justify-between rounded-xl border px-4 py-3 text-left transition-colors"
                  style={{
                    // Match the time-grid's compound key so this can't light up
                    // alongside a different slot that merely shares the instant.
                    borderColor:
                      slot === soonest.slot.startsAt &&
                      (slotTargeted?.id ?? null) === (soonest.slot.targeted?.id ?? null)
                        ? accent
                        : `${accent}66`,
                    backgroundColor: `${accent}14`,
                  }}
                >
                  <span className="flex items-center gap-2">
                    <span aria-hidden="true" style={{ color: accentInk }}>
                      ⚡
                    </span>
                    <span>
                      <span className="block text-xs uppercase tracking-wide text-muted">
                        Soonest available
                      </span>
                      <span className="block text-sm font-semibold">
                        {dateFmt.format(new Date(soonest.slot.startsAt))} ·{" "}
                        {timeFmt.format(new Date(soonest.slot.startsAt))}
                      </span>
                    </span>
                  </span>
                  <span
                    className="text-xs font-semibold"
                    style={{ color: accentInk }}
                  >
                    Book it →
                  </span>
                </button>
              )}

              {/* Monthly calendar: only days with open times are tappable. */}
              <MonthCalendar
                viewMonth={viewMonth ?? monthKey(days[0]!)}
                availableDays={availableDays}
                selectedDay={day}
                accent={accent}
                onAccent={onAccent}
                labelForDay={labelForDay}
                onPrevMonth={() => setViewMonth((m) => addMonths(m ?? monthKey(days[0]!), -1))}
                onNextMonth={() => setViewMonth((m) => addMonths(m ?? monthKey(days[0]!), 1))}
                onPickDay={(d) => {
                  setDay(d);
                  clearSlotPick();
                }}
              />

              {/* Times for the selected day, grouped by part of the day on the
                  shop's clock. Four across, or three when a special carries a
                  second line (its label and price). */}
              {daySlots.length === 0 && (
                <p className="mt-4 text-sm text-muted">
                  Pick a highlighted day to see open times.
                </p>
              )}
              {byDayPart(daySlots, shopHour).map(({ label, slots: part }) => {
                return (
                  <div key={label} role="group" aria-label={label} className="mt-4">
                    <p aria-hidden className="mb-2 text-[13px] font-semibold text-muted">
                      {label}
                    </p>
                    <div
                      className={`grid gap-2 ${part.some((s) => s.targeted) ? "grid-cols-3" : "grid-cols-4"}`}
                    >
                {part.map((s) => {
                  const picked =
                    slot === s.startsAt &&
                    (slotTargeted?.id ?? null) === (s.targeted?.id ?? null);
                  return (
                    <button
                      key={s.targeted?.id ?? s.startsAt}
                      type="button"
                      onClick={() => {
                        // Binds the barber who will actually take this booking
                        // (several may be free at this instant on a merged
                        // fetch), and kicks off the "room for more" offers.
                        if (!serviceId) return;
                        commitSlotPick({
                          svcId: serviceId,
                          startsAt: s.startsAt,
                          staffIds: s.staffIds,
                          targeted: s.targeted ?? null,
                          room: s.maxExtraMin,
                        });
                      }}
                      aria-pressed={picked}
                      className={s.targeted ? `${TIME_CHIP} col-span-2` : TIME_CHIP}
                      style={timeChipStyle(Boolean(s.targeted), picked)}
                    >
                      {s.targeted && (
                        <span aria-hidden className="mr-1">
                          ★
                        </span>
                      )}
                      {timeFmt.format(new Date(s.startsAt))}
                      {s.targeted && (
                        <span className="block text-[11px] font-medium">
                          {s.targeted.label || "Special"} · {formatPrice(s.targeted.price)}
                        </span>
                      )}
                    </button>
                  );
                })}
                    </div>
                  </div>
                );
              })}
            </>
          )}
        </Section>
      )}

      {/* "You have time for more." Sits between the time the customer just
          picked and the details form, because that is the moment the spare time
          becomes a real, specific fact ("25 minutes, after YOUR 4:00, with
          Drick") rather than a general suggestion.

          Every offer here was confirmed by the booking engine for this exact
          instant, barber and service - never inferred from the size of the gap.
          A longer service walks its own slot grid and carries its own hours and
          group caps, so a gap that LOOKS big enough can still be a time the
          create endpoint refuses. See getUpgradesAction. */}
      {slot && !slotTargeted && upgrades.length > 0 && (
        <div
          className="mb-4 rounded-xl border p-4"
          style={{ borderColor: `${accent}55`, backgroundColor: `${accent}0f` }}
        >
          <p className="text-sm font-semibold" style={{ color: accentInk }}>
            You have time for more
          </p>
          <p className="mt-0.5 text-xs text-muted">
            {slotRoomMin !== null && slotRoomMin > 0
              ? `Your ${timeFmt.format(new Date(slot))} has ${slotRoomMin} spare min after ${selectedService?.name ?? "your service"}.`
              : `These also fit at ${timeFmt.format(new Date(slot))}.`}
          </p>
          <div className="mt-3 flex flex-col gap-2">
            {/* Two at most: this is a nudge, not a second menu. They arrive
                cheapest-first, so the gentlest step up leads. */}
            {upgrades.slice(0, 2).map((u) => (
              <button
                key={u.serviceId}
                type="button"
                onClick={() => applyUpgrade(u)}
                className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors hover:bg-offwhite/5"
                style={{ borderColor: `rgb(var(--cb-fg) / 0.15)` }}
              >
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">{u.name}</span>
                  <span className="block text-xs text-muted">
                    {u.durationMin} min · {u.extraMin} min longer
                  </span>
                </span>
                <span
                  className="shrink-0 rounded-md px-3 py-1 text-xs font-semibold"
                  style={{ backgroundColor: accent, color: onAccent }}
                >
                  +{formatPrice(u.priceDelta)}
                </span>
              </button>
            ))}
          </div>
          <p className="mt-2 text-[11px] text-muted">
            Keeps your {timeFmt.format(new Date(slot))} time
            {pickedStaffName ? ` with ${pickedStaffName}` : ""}.
          </p>
        </div>
      )}

      {/* Details step: contact + consent. Numbered after the time step. */}
      {slot && (
        <Section
          title={`${detailsStepNo} · Your details`}
          back={<BackStep onClick={backToTime} />}
          focusOnMount={!demoTour}
          // The step that mounts furthest down the page: without this, tapping
          // a time looked like nothing happened at all. Not left to the focus
          // move alone - that scrolls only to "nearest", which parks the
          // heading on the bottom edge with the form still off-screen.
          revealOnMount={!demoTour}
        >
          {/* WHO THE BOOKING IS WITH, said before anything is filled in. On
              "Any available" the page chose the person, so this is the first
              time the customer sees a name - it used to be the confirmation
              screen, after the booking was already made. Only where there is
              more than one person: a one-person shop has nothing to tell. */}
          {data.staff.length > 1 && pickedStaffName && (
            <p className="mb-3 text-sm" data-testid="booking-with" role="status">
              <span className="text-muted">With </span>
              <span className="font-semibold">{pickedStaffName}</span>
            </p>
          )}
          {/* Optional add-ons for the chosen service (a targeted slot's
              length/price are fixed, so add-ons don't apply there). */}
          {!slotTargeted && addOnsForService.length > 0 && (
            <div className="mb-3 rounded-xl border border-offwhite/10 p-3" data-tour="addons">
              <p className="mb-2 flex items-baseline justify-between gap-2 text-xs font-medium uppercase tracking-wide opacity-60">
                <span>Add-ons</span>
                {/* The budget, stated once. Without it a greyed-out row reads as
                    broken rather than as "that one is too long for this slot".
                    "0 min left" read as a bug to the shop that reported it -
                    nothing says what the zero is about. */}
                {roomLeftMin !== null && (
                  <span className="normal-case tracking-normal">
                    {roomLeftMin > 0 ? `${roomLeftMin} min left` : "No extra time"}
                  </span>
                )}
              </p>
              <div className="flex flex-col gap-1.5">
                {addOnsForService.map((a) => {
                  const on = addOnIds.includes(a.id);
                  // Add-ons STACK, so this is about the room REMAINING, not the
                  // slot's total. Shown disabled rather than hidden: a customer
                  // who can't find the beard trim they had last time assumes the
                  // page is broken, where "won't fit at 4:00" tells them to try
                  // another time.
                  const fits = addOnFits(a);
                  return (
                    <button
                      key={a.id}
                      type="button"
                      onClick={() => toggleAddOn(a.id)}
                      aria-pressed={on}
                      disabled={!fits}
                      title={fits ? undefined : "Not enough time left at this slot"}
                      className="flex items-center justify-between rounded-lg border px-3 py-2 text-left text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-40"
                      style={{
                        borderColor: on ? accent : `rgb(var(--cb-fg) / 0.1)`,
                        backgroundColor: on ? `${accent}14` : "transparent",
                      }}
                    >
                      <span className="flex items-center gap-2">
                        <span
                          aria-hidden="true"
                          className="flex h-4 w-4 items-center justify-center rounded border text-[10px]"
                          style={{ borderColor: on ? accent : `rgb(var(--cb-fg) / 0.3)`, color: accentInk }}
                        >
                          {on ? "✓" : ""}
                        </span>
                        <span>
                          {a.name}
                          {a.durationMin > 0 && (
                            <span className="opacity-50"> · +{a.durationMin} min</span>
                          )}
                        </span>
                      </span>
                      {a.price != null && a.price > 0 && (
                        <span className="opacity-80">+{formatPrice(a.price)}</span>
                      )}
                    </button>
                  );
                })}
              </div>
              {/* 🔴 SAY WHY A ROW IS GREYED OUT. The only explanation used to be
                  the button's `title` - a hover tooltip, which a phone never
                  shows - so a customer who couldn't tick the trim assumed the
                  page was broken, and so did the shop: the room after the
                  chosen time was simply taken (in that case by the customer's
                  own next booking). One line, under the list, that says what
                  to do about it. */}
              {slot && addOnsForService.some((a) => !addOnFits(a)) && (
                <p className="mt-2 text-xs opacity-70">
                  Greyed-out add-ons need more time than is free after your{" "}
                  {timeFmt.format(new Date(slot))}. Pick another time to add them.
                </p>
              )}
            </div>
          )}

          {(slot !== null || grandTotal !== null) && (
            <div
              className="mb-3 flex flex-col gap-1 rounded-xl px-4 py-3 text-sm"
              style={{ backgroundColor: `${accent}14`, color: accentInk }}
            >
              {/* The one recap of WHEN before committing — time chips show
                  time-of-day only and the highlighted calendar cell is
                  scrolled far above on a phone, so without this line the
                  customer confirms a booking whose date they never see
                  spelled out. */}
              {slot !== null && (
                <div className="flex items-center justify-between font-semibold">
                  <span>{dateFmt.format(new Date(slot))}</span>
                  <span>{timeFmt.format(new Date(slot))}</span>
                </div>
              )}
              {grandTotal !== null && (
                <div className="flex items-center justify-between">
                  <span>
                    {selectedService?.name}
                    {addOnIds.length > 0 && ` + ${addOnIds.length} add-on${addOnIds.length > 1 ? "s" : ""}`}
                  </span>
                  <span className={codeQuote ? "line-through opacity-70" : "font-semibold"} data-qa="booking-total">
                    {formatPrice(grandTotal)}
                  </span>
                </div>
              )}
              {data.shop.offersEnabled && slot !== null && !slotTargeted && (
                <CodeLine
                  open={codeOpen}
                  onOpen={() => setCodeOpen(true)}
                  text={codeText}
                  onText={(v) => {
                    setCodeText(v);
                    setCodeQuote(null);
                    setCodeNote(null);
                  }}
                  checking={checkingCode}
                  quote={codeQuote}
                  note={codeNote}
                  onApply={() => void checkCode()}
                  onRemove={() => {
                    setCodeQuote(null);
                    setCodeText("");
                  }}
                />
              )}
              {/*
                Whether that number already has a tip in it. Sits under the
                total rather than beside every service line: it is one fact
                about the shop, and repeating it on each row turns an answer
                into noise. Renders nothing when the barber has not said.
              */}
              {tipNote !== null && grandTotal !== null && (
                <p className="text-xs text-muted">{tipNote}</p>
              )}
              {/* What Confirm does with money. Until this line existed the first
                  mention of a deposit or a saved card was the card screen that
                  appeared AFTER the booking had been written. Same sentence the
                  receptionist speaks, so no surface contradicts another. */}
              {paymentTerms?.collects && (
                <p className="text-xs text-muted" data-qa="payment-terms">
                  {paymentTerms.collects === "card"
                    ? paymentTerms.cardOptional
                      ? "You'll be asked for a card to keep on file - no charge today. You're booked either way."
                      : "You'll save a card to confirm — no charge today."
                    : // The figure the create route CHARGES, never the raw
                      // setting: a $20 deposit on a $15 cut takes $15, and an
                      // unpriced visit takes nothing and is paid at the shop.
                      chargeAtConfirmCents === null
                      ? slot === null
                        ? "Payment is taken when you book."
                        : "Nothing is taken when you book - you pay at the shop."
                      : paymentTerms.mode === "deposit"
                        ? `A ${formatCents(chargeAtConfirmCents)} deposit is taken when you book.`
                        : "Payment is taken when you book."}
                  {/* Said BEFORE the time is held, not first on the card step.
                      Only about money that is actually taken. */}
                  {paymentTerms.collects === "payment" && depositKept && chargeAtConfirmCents !== null && (
                    <> {DEPOSIT_KEPT_LINE}</>
                  )}
                </p>
              )}
            </div>
          )}
          <div className="flex flex-col gap-3" data-tour="checkout">
            {/* A returning client: filled in from this device, with the way
                out right beside it for anyone who isn't them. */}
            {remembered && (
              <div
                className="flex min-w-0 items-center justify-between gap-2 text-xs text-muted"
                data-qa="remembered-booker"
              >
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  Welcome back, {remembered.contact.firstName}. Your details are filled in from
                  last time.
                </span>
                <button
                  type="button"
                  onClick={notMe}
                  className="min-h-11 shrink-0 font-medium text-offwhite underline"
                >
                  Not you?
                </button>
              </div>
            )}
            <div className="flex gap-2">
              <input
                ref={firstNameRef}
                className={cx(input, fieldError?.field === "firstName" && invalidInput)}
                placeholder="First name"
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
                aria-label="First name"
                aria-invalid={fieldError?.field === "firstName" || undefined}
              />
              <input
                ref={lastNameRef}
                className={cx(input, fieldError?.field === "lastName" && invalidInput)}
                placeholder="Last name"
                value={lastName}
                onChange={(e) => setLastName(e.target.value)}
                aria-label="Last name"
                aria-invalid={fieldError?.field === "lastName" || undefined}
              />
            </div>
            <FieldError field="firstName" />
            <FieldError field="lastName" />
            <input
              ref={phoneRef}
              className={cx(input, fieldError?.field === "phone" && invalidInput)}
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              placeholder="Mobile number"
              value={phone}
              onChange={(e) => {
                setPhone(e.target.value);
                if (fieldError?.field === "phone") setFieldError(null);
              }}
              aria-label="Mobile number"
              aria-invalid={fieldError?.field === "phone" || undefined}
              aria-describedby={fieldError?.field === "phone" ? "book-error-phone" : undefined}
            />
            <FieldError field="phone" />
            <input
              ref={emailRef}
              className={cx(input, fieldError?.field === "email" && invalidInput)}
              type="email"
              autoComplete="email"
              required={data.shop.emailRequired}
              placeholder={data.shop.emailRequired ? "Email" : "Email (optional)"}
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                // Clear as they type: leaving a red field under a value they
                // have already corrected is its own small lie.
                if (fieldError?.field === "email") setFieldError(null);
              }}
              aria-label="Email"
              aria-invalid={fieldError?.field === "email" || undefined}
              aria-describedby={fieldError?.field === "email" ? "book-error-email" : undefined}
            />
            <FieldError field="email" />
            {!isDemoShop && (
              <label className="flex items-start gap-2 text-xs text-muted">
                <input
                  type="checkbox"
                  checked={rememberMe}
                  onChange={(e) => setRememberMe(e.target.checked)}
                  className="mt-0.5"
                  data-qa="remember-me"
                />
                <span>Remember my details on this device for next time</span>
              </label>
            )}

            {/* THE SHOP'S OWN QUESTIONS - what it has to know before it can do
                the job (a mobile mechanic's address, the vehicle he is quoting
                parts for). Rendered where the rest of the customer's details
                are, because that is what they are; a separate step would be one
                more screen between someone and their booking.

                Nothing renders at all for the shops that ask nothing, which is
                most of them. */}
            {activeQuestions.map((q) => {
              const value = answers[q.id] ?? "";
              const invalid = questionError?.questionId === q.id;
              const errorId = `book-question-${q.id}`;
              const describedBy = invalid ? errorId : q.helpText ? `${errorId}-help` : undefined;
              const set = (v: string) => {
                setAnswers((prev) => ({ ...prev, [q.id]: v }));
                // Clear as they type: a red field over an answer they have
                // already fixed is its own small lie.
                if (invalid) setQuestionError(null);
              };
              return (
                <div key={q.id} className="flex flex-col gap-1">
                  <label htmlFor={`q-${q.id}`} className="text-xs text-muted">
                    {q.label}
                    {/* Said in words, not with an asterisk nobody has explained. */}
                    {!q.required && <span className="text-muted/70"> (optional)</span>}
                  </label>
                  {q.helpText && (
                    <p id={`${errorId}-help`} className="text-xs text-muted/80">
                      {q.helpText}
                    </p>
                  )}
                  {q.kind === "select" ? (
                    <select
                      id={`q-${q.id}`}
                      ref={(el) => {
                        questionRefs.current[q.id] = el;
                      }}
                      className={cx(input, invalid && invalidInput)}
                      value={value}
                      onChange={(e) => set(e.target.value)}
                      aria-invalid={invalid || undefined}
                      aria-describedby={describedBy}
                    >
                      <option value="">Choose…</option>
                      {q.options.map((o) => (
                        <option key={o} value={o}>
                          {o}
                        </option>
                      ))}
                    </select>
                  ) : q.kind === "textarea" || q.kind === "address" ? (
                    <textarea
                      id={`q-${q.id}`}
                      ref={(el) => {
                        questionRefs.current[q.id] = el;
                      }}
                      className={cx(input, "min-h-[72px] resize-y", invalid && invalidInput)}
                      rows={q.kind === "address" ? 2 : 3}
                      // An address is a real autofill target; a free-text
                      // question is not, and offering the browser's guesses
                      // there is noise.
                      autoComplete={q.kind === "address" ? "street-address" : "off"}
                      value={value}
                      onChange={(e) => set(e.target.value)}
                      aria-invalid={invalid || undefined}
                      aria-describedby={describedBy}
                    />
                  ) : (
                    <input
                      id={`q-${q.id}`}
                      ref={(el) => {
                        questionRefs.current[q.id] = el;
                      }}
                      className={cx(input, invalid && invalidInput)}
                      type={q.kind === "number" ? "text" : q.kind === "phone" ? "tel" : q.kind}
                      // `number` as a TEXT input with a numeric keypad: a real
                      // <input type="number"> brings spinners, silently drops
                      // what it cannot parse, and turns a mistyped year into an
                      // empty field the customer never sees go.
                      inputMode={q.kind === "number" ? "numeric" : undefined}
                      autoComplete={q.kind === "phone" ? "tel" : q.kind === "email" ? "email" : "off"}
                      value={value}
                      onChange={(e) => set(e.target.value)}
                      aria-invalid={invalid || undefined}
                      aria-describedby={describedBy}
                    />
                  )}
                  {invalid && (
                    <p id={errorId} role="alert" className="text-xs text-danger-soft">
                      {questionError.message}
                    </p>
                  )}
                </div>
              );
            })}

            {/* A standing appointment. Two decisions, kept to two controls:
                how often, and for how many visits. Hidden entirely when the
                shop takes payment at booking or runs approval (the API decides
                that, and would refuse the write), and while a special or an
                add-on is selected (neither can repeat). */}
            {repeatOffered && (
              <div className="flex flex-col gap-2 rounded-xl border border-offwhite/10 px-3 py-3">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="repeat-every" className="text-xs text-muted">
                    Make it a standing appointment?
                  </label>
                  <select
                    id="repeat-every"
                    className="rounded-lg bg-offwhite/10 px-2 py-1.5 text-base text-offwhite"
                    value={repeat?.interval ?? 0}
                    onChange={(e) => {
                      const interval = Number(e.target.value);
                      setRepeat(interval === 0 ? null : { interval, count: repeat?.count ?? 6 });
                    }}
                  >
                    <option value={0}>Just this once</option>
                    <option value={1}>Every week</option>
                    <option value={2}>Every 2 weeks</option>
                    <option value={3}>Every 3 weeks</option>
                    <option value={4}>Every 4 weeks</option>
                  </select>
                </div>
                {repeat && (
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="repeat-count" className="text-xs text-muted">
                      For how many visits?
                    </label>
                    <select
                      id="repeat-count"
                      className="rounded-lg bg-offwhite/10 px-2 py-1.5 text-base text-offwhite"
                      value={repeat.count}
                      onChange={(e) =>
                        setRepeat({ interval: repeat.interval, count: Number(e.target.value) })
                      }
                    >
                      {Array.from({ length: repeatMax - 1 }, (_, i) => i + 2).map((n) => (
                        <option key={n} value={n}>
                          {n} visits
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                {repeat && slot !== null && (
                  <p className="text-xs text-muted">
                    Same time, {timeFmt.format(new Date(slot))}, every{" "}
                    {repeat.interval === 1 ? "week" : `${repeat.interval} weeks`} — each visit gets
                    its own reminder and can be moved or cancelled on its own. If a date is
                    already taken we&apos;ll book the rest and tell you which one.
                  </p>
                )}
              </div>
            )}
            <label className="flex items-start gap-2 text-xs text-muted">
              <input
                type="checkbox"
                checked={consent}
                onChange={(e) => setConsent(e.target.checked)}
                className="mt-0.5"
              />
              {/* A2P 10DLC CTA: this label must stay IDENTICAL to the facsimile
                  on /sms-consent and to the text registered in the campaign
                  (brand + shop named, frequency, rates, HELP/STOP, not-a-
                  condition, linked SMS Terms + Privacy). Carriers verify all
                  three match - see the 30909 rejection that taught us this. */}
              <span>
                Text me appointment confirmations, reminders, and rewards
                updates from {data.shop.name} via ChairBack (a few messages per
                visit). Msg &amp; data rates may apply. Reply HELP for help,
                STOP to opt out. Consent is not a condition of purchase. See
                our{" "}
                <Link
                  href="/sms"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline"
                >
                  SMS Terms
                </Link>{" "}
                and{" "}
                <Link
                  href="/privacy"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline"
                >
                  Privacy Policy
                </Link>
                .
              </span>
            </label>

            <EmailMarketingChoice
              email={email}
              shopName={data.shop.name}
              checked={emailMarketing}
              onChange={setEmailMarketing}
            />

            {/* THE CLIENT'S SAVED CARD. With this device's key, it is chosen and
                the booking goes straight through (no card step); "Use a
                different card" is always there. Without one, a new phone can
                unlock it with a code texted to the number on file. */}
            {collectsCard && !standingChosen && deviceCard && (
              <fieldset className="flex flex-col gap-1.5 rounded-lg border border-offwhite/10 p-2.5 text-xs" data-qa="saved-card-choice">
                <legend className="px-1 text-muted">Your card</legend>
                <label className="flex items-center gap-2 text-offwhite">
                  <input
                    type="radio"
                    name="saved-card-choice"
                    checked={useSavedCard}
                    onChange={() => setUseSavedCard(true)}
                  />
                  <span>
                    Pay with <strong>{savedCardLabel(deviceCard)}</strong>
                    <span className="text-muted"> - saved at {data.shop.name}</span>
                  </span>
                </label>
                <label className="flex items-center gap-2 text-muted">
                  <input
                    type="radio"
                    name="saved-card-choice"
                    checked={!useSavedCard}
                    onChange={() => setUseSavedCard(false)}
                  />
                  Use a different card
                </label>
              </fieldset>
            )}
            {collectsCard && !standingChosen && !deviceCard && !isDemoShop && (
              <SavedCardUnlock
                slug={data.shop.slug}
                phone={phone}
                onUnlocked={(card) => {
                  rememberDeviceSavedCard(data.shop.slug, card);
                  setDeviceCard(card);
                  setUseSavedCard(true);
                }}
              />
            )}
            {/* 🔴 KEEPING THE CARD FOR NEXT TIME IS ITS OWN PROMISE, in its own
                words (config SAVED_CARD_CONSENT, versioned on the card), and
                never ticked for them. Unticked, the card is let go after this
                visit exactly as it always was. */}
            {offerSaveCard && (
              <label className="flex items-start gap-2 rounded-lg border border-offwhite/10 p-2.5 text-xs text-muted">
                <input
                  type="checkbox"
                  checked={saveCard}
                  onChange={(e) => setSaveCard(e.target.checked)}
                  className="mt-0.5"
                  data-qa="save-card-consent"
                />
                <span>
                  <strong className="text-offwhite">{SAVED_CARD_CONSENT.label}</strong>
                  <br />
                  {SAVED_CARD_CONSENT.body}
                </span>
              </label>
            )}

            {/* 🔴 A SEPARATE PROMISE FROM THE ONE ABOVE, AND FROM THE CARD
                ITSELF. Keeping a card on file covers no-shows and late
                cancellations; it does not make it fair to charge someone for
                the haircut. So this is its own box, worded by the API and the
                page from ONE file (packages/config/checkoutConsent.ts) with a
                version stamped against the card.

                Optional unless the SHOP requires it to book online: then the
                box says so, and Confirm waits for it. Either way nothing else
                in the product can set it - it is never pre-ticked, and a
                barber cannot tick it later on the customer's behalf. */}
            {data.shop.payment?.collects === "card" && (
              <label
                className={`flex items-start gap-2 rounded-lg border p-2.5 text-xs text-muted ${serviceChargeBlocked ? "border-gold/60" : "border-offwhite/10"}`}
              >
                <input
                  type="checkbox"
                  checked={serviceChargeConsent}
                  onChange={(e) => setServiceChargeConsent(e.target.checked)}
                  className="mt-0.5"
                  data-qa="service-charge-consent"
                  aria-required={serviceChargeRequired || undefined}
                />
                <span>
                  <strong className="text-offwhite">
                    {repeatOffered && repeat
                      ? `${SERVICE_CHARGE_CONSENT.label}, and for every appointment in this standing series`
                      : SERVICE_CHARGE_CONSENT.label}
                  </strong>
                  <br />
                  {SERVICE_CHARGE_CONSENT.body}
                  {repeatOffered && repeat ? ` ${SERVICE_CHARGE_CONSENT_SERIES.body}` : ""}
                  {serviceChargeRequired && (
                    <>
                      <br />
                      <strong className="text-offwhite" data-qa="service-charge-required">
                        {serviceChargeRequiredNote(data.shop.name)}
                      </strong>
                    </>
                  )}
                </span>
              </label>
            )}

            {/* BEFORE YOU BOOK: the shop's own policies, its money terms, and
                the lines to tick. Right above Confirm, because this is the
                moment it matters. Nothing renders for a shop that wrote none. */}
            {bookingPolicy.policy &&
              (carriedPolicyAt ? (
                // Agreed to these exact words here before - the shop's rule is
                // "agree on the first booking", so they are not asked again.
                <BookingPolicyAgreed
                  policy={bookingPolicy.policy}
                  agreedAt={carriedPolicyAt}
                  moneyLines={moneyTermsLines(paymentTerms)}
                />
              ) : (
                <BookingPolicyPanel
                  policy={bookingPolicy.policy}
                  ticked={bookingPolicy.ticked}
                  onToggle={bookingPolicy.toggle}
                  moneyLines={moneyTermsLines(paymentTerms)}
                  accent={accent}
                />
              ))}

            {error && (
              <p role="alert" className="text-xs text-danger-soft">
                {error}
              </p>
            )}
            <button
              type="button"
              onClick={submit}
              disabled={submitting || !policyReady || serviceChargeBlocked}
              aria-busy={submitting}
              aria-describedby={
                !policyReady
                  ? "booking-policy-hint"
                  : serviceChargeBlocked
                    ? "service-charge-hint"
                    : undefined
              }
              className={primaryBtn}
              style={{ backgroundColor: accent, color: onAccent }}
            >
              {submitting
                ? "Booking…"
                : repeatOffered && repeat
                  ? `Confirm ${repeat.count} visits`
                  : "Confirm booking"}
            </button>
            {/* Why Confirm is grey - a disabled button with no reason reads
                as a broken page. */}
            {!policyReady && (
              <p id="booking-policy-hint" className="text-center text-xs text-muted">
                {POLICY_HINT}
              </p>
            )}
            {policyReady && serviceChargeBlocked && (
              <p id="service-charge-hint" className="text-center text-xs text-muted">
                {SERVICE_CHARGE_REQUIRED_HINT}
              </p>
            )}
            {/* Guest booking needs no account, so no checkbox: the passive
                notice, right under the button it describes. */}
            <p className="text-center text-xs text-muted" data-qa="booking-terms-notice">
              By booking, you agree to the{" "}
              <Link href="/terms" target="_blank" rel="noopener noreferrer" className="underline">
                Terms of Service
              </Link>{" "}
              and{" "}
              <Link href="/privacy" target="_blank" rel="noopener noreferrer" className="underline">
                Privacy Policy
              </Link>
              .
            </p>
          </div>
        </Section>
      )}

    </main>
  );
}

function Section({
  title,
  children,
  back,
  tour,
  focusOnMount,
  revealOnMount,
  innerRef,
}: {
  title: string;
  children: React.ReactNode;
  /** Optional back affordance rendered on the title row (a button or link). */
  back?: React.ReactNode;
  /** Optional demo-tour anchor (a data-tour attribute on the section). */
  tour?: string;
  /**
   * Steps 2-4 mount mid-flow as the customer progresses; without a focus move
   * the new step is invisible to keyboard/screen-reader users (WCAG 2.4.3).
   */
  focusOnMount?: boolean;
  /**
   * Scroll this step into view when it mounts.
   *
   * Related to focusOnMount but not the same thing, and neither replaces the
   * other: `.focus()` happens to scroll, but only far enough to make the
   * element visible ("nearest"), which on a step that mounts just below the
   * fold leaves its heading pinned to the very bottom edge with the content
   * still off-screen. This puts the top of the step at the top of the viewport,
   * and honours reduced-motion the way the demo tour does.
   */
  revealOnMount?: boolean;
  /** Lets a caller reveal this section later, when its CONTENT changes. */
  innerRef?: MutableRefObject<HTMLElement | null>;
}) {
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const sectionRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (focusOnMount) headingRef.current?.focus();
    if (revealOnMount) revealElement(sectionRef.current);
    // Mount-only: refocusing on re-render would steal focus from the form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <section
      ref={(el) => {
        sectionRef.current = el;
        if (innerRef) innerRef.current = el;
      }}
      className="mb-5"
      data-tour={tour}
    >
      <div className="mb-2 flex items-center justify-between gap-3">
        <h2
          ref={headingRef}
          tabIndex={focusOnMount ? -1 : undefined}
          className="font-display text-[17px] leading-6 text-offwhite outline-none"
        >
          {title}
        </h2>
        {back}
      </div>
      {children}
    </section>
  );
}


/** A small "← Back" affordance for stepping back a stage in the booking wizard. */
function BackStep({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="-mr-2 inline-flex min-h-[44px] items-center px-2 text-sm text-muted transition-colors hover:text-offwhite"
    >
      ← Back
    </button>
  );
}

/**
 * Monthly availability calendar. Renders a Sun-first month grid; only days in
 * `availableDays` are tappable (they have open times), every other cell is
 * dimmed and inert. The customer pages between months with the arrows, which
 * are floored/ceilinged at the first/last month that has any availability so
 * they can't wander into all-empty months.
 *
 * All dates are shop-local "YYYY-MM-DD" strings and the grid is built in UTC
 * (see monthGrid) so the highlighted day never drifts by the viewer's timezone.
 * Month paging compares the "YYYY-MM" strings directly. `labelForDay` gives each
 * cell a human-readable accessible name (the visible cell shows only the number).
 */
function MonthCalendar({
  viewMonth,
  availableDays,
  bookedOutDays,
  selectedDay,
  accent,
  onAccent,
  labelForDay,
  onPrevMonth,
  onNextMonth,
  onPickDay,
}: {
  viewMonth: string; // "YYYY-MM"
  availableDays: Set<string>; // "YYYY-MM-DD" keys with open times
  // Working days the engine found NO openings on (fully booked / times passed).
  // Rendered dimmed but still TAPPABLE, so the customer lands on an honest
  // "no available times this day" state (with the waitlist) instead of a dead
  // cell that looks like the shop is closed. Days in neither set stay inert.
  bookedOutDays?: Set<string>;
  selectedDay: string | null;
  accent: string;
  onAccent: string;
  labelForDay: (day: string) => string;
  onPrevMonth: () => void;
  onNextMonth: () => void;
  onPickDay: (day: string) => void;
}) {
  const cells = monthGrid(viewMonth);
  // Bound paging to the span of months that actually hold availability: never
  // let the customer page before the first available month or past the last.
  const sortedDays = [...availableDays].sort();
  const firstAvailableMonth = sortedDays[0]?.slice(0, 7) ?? viewMonth;
  const lastAvailableMonth = sortedDays[sortedDays.length - 1]?.slice(0, 7) ?? viewMonth;
  const atFloor = viewMonth <= firstAvailableMonth;
  const atCeiling = viewMonth >= lastAvailableMonth;

  return (
    <div className="rounded-xl border border-offwhite/10 p-3">
      <div className="mb-2 flex items-center justify-between">
        <button
          type="button"
          onClick={onPrevMonth}
          disabled={atFloor}
          aria-label="Previous month"
          className="flex h-11 w-11 items-center justify-center rounded-xl text-muted transition-colors hover:text-offwhite disabled:opacity-30"
        >
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="m15 18-6-6 6-6" />
          </svg>
        </button>
        <span className="font-display text-[17px]">{monthLabel(viewMonth)}</span>
        <button
          type="button"
          onClick={onNextMonth}
          disabled={atCeiling}
          aria-label="Next month"
          className="flex h-11 w-11 items-center justify-center rounded-xl text-muted transition-colors hover:text-offwhite disabled:opacity-30"
        >
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="m9 18 6-6-6-6" />
          </svg>
        </button>
      </div>
      <div className="grid grid-cols-7 gap-1 text-center">
        {WEEKDAY_LABELS.map((w, i) => (
          <span
            key={i}
            aria-hidden="true"
            className="py-1 text-[10px] font-semibold uppercase text-muted"
          >
            {w}
          </span>
        ))}
        {cells.map(({ day, inMonth }) => {
          const dayNum = Number(day.slice(8, 10));
          const open = availableDays.has(day);
          const bookedOut = !open && (bookedOutDays?.has(day) ?? false);
          const tappable = open || bookedOut;
          const selected = selectedDay === day;
          if (!inMonth) {
            // Spill-over cell from an adjacent month: keep the grid aligned but
            // render nothing tappable.
            return <span key={day} aria-hidden="true" />;
          }
          return (
            <button
              key={day}
              type="button"
              disabled={!tappable}
              onClick={() => onPickDay(day)}
              // aria-pressed only on selectable days; a disabled cell
              // announcing a toggle state is meaningless noise to assistive tech.
              aria-pressed={tappable ? selected : undefined}
              aria-label={`${labelForDay(day)}${
                open ? "" : bookedOut ? " (fully booked)" : " (no openings)"
              }`}
              className="flex aspect-square items-center justify-center rounded-lg border text-sm transition-colors disabled:cursor-default"
              style={{
                borderColor: selected
                  ? accent
                  : open
                    ? `${accent}55`
                    : "transparent",
                backgroundColor: selected
                  ? accent
                  : open
                    ? `${accent}14`
                    : bookedOut
                      ? `rgb(var(--cb-fg) / 0.04)`
                      : "transparent",
                color: selected
                  ? onAccent
                  : open
                    ? undefined
                    : bookedOut
                      ? `rgb(var(--cb-fg) / 0.45)`
                      : `rgb(var(--cb-fg) / 0.25)`,
                // A booked-out day reads as "was offerable, none left" — the
                // strike distinguishes it from a closed day at a glance.
                textDecoration: bookedOut && !selected ? "line-through" : undefined,
              }}
            >
              {dayNum}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Fee-free "pay the barber directly" block on the confirmation screen. Lists the
 * shop's Zelle/Venmo/Cash App handles (tap to copy). Display-only — the shop
 * confirms payment themselves; we never claim ChairBack processed it.
 */
function PayDirectInfo({
  payDirect,
  shopName,
  accent,
}: {
  payDirect: NonNullable<BookShopData["shop"]["payDirect"]>;
  shopName: string;
  accent: string;
}) {
  // The accent as text, readable on light and dark (see BookingClient).
  const accentInk = `color-mix(in srgb, ${accent} 68%, rgb(var(--cb-fg)))`;
  const [copied, setCopied] = useState<string | null>(null);
  const rows = [
    payDirect.zelle ? { label: "Zelle", value: payDirect.zelle } : null,
    payDirect.venmo ? { label: "Venmo", value: `@${payDirect.venmo}` } : null,
    payDirect.cashApp ? { label: "Cash App", value: `$${payDirect.cashApp}` } : null,
  ].filter((r): r is { label: string; value: string } => r !== null);

  if (rows.length === 0 && !payDirect.note) return null;

  function copy(value: string) {
    navigator.clipboard?.writeText(value).then(
      () => {
        setCopied(value);
        setTimeout(() => setCopied(null), 1500);
      },
      () => {},
    );
  }

  return (
    <div className="mt-5 rounded-xl border border-offwhite/10 bg-offwhite/5 p-4 text-left">
      <p className="text-sm font-semibold">Pay {shopName} directly — no fees</p>
      {rows.map((r) => (
        <button
          key={r.label}
          type="button"
          onClick={() => copy(r.value)}
          className="mt-2 flex w-full items-center justify-between rounded-lg border border-offwhite/10 px-3 py-2 text-sm transition-colors hover:bg-offwhite/5"
        >
          <span className="text-muted">{r.label}</span>
          <span className="flex items-center gap-2 font-medium" style={{ color: accentInk }}>
            {r.value}
            <span role="status" className="text-[11px] text-muted">
              {copied === r.value ? "copied!" : "tap to copy"}
            </span>
          </span>
        </button>
      ))}
      {payDirect.note && (
        <p className="mt-2 text-xs text-muted">{payDirect.note}</p>
      )}
    </div>
  );
}

/**
 * The chair is held on a real deadline. Count it DOWN.
 *
 * 🔴 A minute count is only true at the instant it renders. The old copy said
 * "we'll hold this time for 10 minutes" and then never moved, so a customer who
 * switched apps to fetch their card came back to a sentence that had been
 * lying to them for however long they were gone — and the first thing they
 * learned about the deadline was that their appointment had vanished.
 *
 * At zero this says so plainly rather than sitting at 0:00: the payment can
 * still succeed and will simply be refunded, and a customer who knows that
 * calls the shop instead of assuming they are booked.
 */
/**
 * "Saved a card here before?" on a phone that doesn't hold the key: a code
 * goes to the number on the client's record at this shop (never simply the
 * number typed here - that is only how the record is found), and the right
 * code gives THIS device its own key. The answer is the same whether or not a
 * saved card exists, so the page can't be used to learn who has one.
 */
function SavedCardUnlock({
  slug,
  phone,
  onUnlocked,
}: {
  slug: string;
  /** The number on the booking form - the one to look the record up by. */
  phone: string;
  onUnlocked: (card: DeviceSavedCard) => void;
}) {
  const [open, setOpen] = useState(false);
  const [stage, setStage] = useState<"ask" | "code">("ask");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="self-start text-xs text-muted underline underline-offset-4 hover:text-offwhite"
        data-qa="saved-card-unlock"
      >
        Saved a card here before? Use it
      </button>
    );
  }

  async function sendCode() {
    if (!phone.trim()) {
      setNote("Enter your mobile number above first.");
      return;
    }
    setBusy(true);
    setNote(null);
    const res = await requestSavedCardCodeAction(slug, phone);
    setBusy(false);
    if (!res.ok) {
      setNote(res.unavailable ? "Codes can't be sent right now - add your card below instead." : "Couldn't send a code. Try again in a minute.");
      return;
    }
    setStage("code");
    setNote("If you have a card saved here, we just texted a code to the number we have for you.");
  }

  async function checkCode() {
    setBusy(true);
    const res = await verifySavedCardCodeAction(slug, phone, code.trim());
    setBusy(false);
    if (res.ok && res.savedCard) {
      onUnlocked(res.savedCard);
      return;
    }
    setNote("That code didn't work. Check it, or send a new one.");
  }

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-offwhite/10 p-2.5 text-xs text-muted" data-qa="saved-card-unlock-panel">
      <p className="text-offwhite">Use the card you saved here</p>
      {stage === "ask" ? (
        <button
          type="button"
          onClick={() => void sendCode()}
          disabled={busy}
          className="self-start rounded-xl border border-subtle px-3 py-1.5 text-offwhite disabled:opacity-60"
        >
          {busy ? "Sending…" : "Text me a code"}
        </button>
      ) : (
        <div className="flex items-center gap-2">
          <input
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
            aria-label="Code from the text"
            className="w-28 rounded-lg border border-offwhite/15 bg-transparent px-2 py-1.5 tracking-widest text-offwhite"
          />
          <button
            type="button"
            onClick={() => void checkCode()}
            disabled={busy || code.trim().length !== 6}
            className="rounded-xl border border-subtle px-3 py-1.5 text-offwhite disabled:opacity-60"
          >
            {busy ? "Checking…" : "Use my card"}
          </button>
        </div>
      )}
      {stage === "code" && (
        <button
          type="button"
          onClick={() => {
            setCode("");
            void sendCode();
          }}
          disabled={busy}
          className="self-start text-xs text-muted underline underline-offset-4 hover:text-offwhite disabled:opacity-60"
        >
          Send a new code
        </button>
      )}
      {note && <p role="status">{note}</p>}
    </div>
  );
}

function HoldCountdown({ expiresAt }: { expiresAt: string }) {
  const target = new Date(expiresAt).getTime();
  const [msLeft, setMsLeft] = useState(() => Math.max(0, target - Date.now()));
  useEffect(() => {
    const id = window.setInterval(
      () => setMsLeft(Math.max(0, target - Date.now())),
      1000,
    );
    return () => window.clearInterval(id);
  }, [target]);

  if (!Number.isFinite(target)) return null;
  if (msLeft <= 0) {
    return (
      <p role="alert" className="mb-4 text-xs text-warning-soft">
        This hold has expired and the time is back on sale. You can still try to
        pay — if the time has gone, you will not be charged.
      </p>
    );
  }
  const totalSeconds = Math.ceil(msLeft / 1000);
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return (
    <p className="mb-4 text-xs text-muted">
      {/* aria-live on the WRAPPER, not the number: a per-second announcement
          would make a screen reader unusable. "off" here, and the deadline is
          stated in the sentence itself. */}
      We&rsquo;ll hold this time for{" "}
      <span className="font-medium tabular-nums text-offwhite" aria-live="off">
        {mins}:{secs.toString().padStart(2, "0")}
      </span>
      . Your appointment isn&rsquo;t confirmed until this payment goes through.
    </p>
  );
}

/**
 * "Have a code?" in the booking recap. Collapsed until asked for; once a code
 * is applied it shows what it took off and what they pay, worked out by the
 * shop's API for this exact booking.
 */
function CodeLine({
  open,
  onOpen,
  text,
  onText,
  checking,
  quote,
  note,
  onApply,
  onRemove,
}: {
  open: boolean;
  onOpen: () => void;
  text: string;
  onText: (v: string) => void;
  checking: boolean;
  quote: Extract<CodeCheck, { ok: true }> | null;
  note: string | null;
  onApply: () => void;
  onRemove: () => void;
}) {
  if (quote) {
    return (
      <div className="flex flex-col gap-0.5" data-testid="code-applied">
        <div className="flex items-center justify-between gap-3">
          <span className="min-w-0 [overflow-wrap:anywhere]">
            Code {quote.code} · {quote.words}
          </span>
          <span className="shrink-0">-{formatPrice(quote.discountCents / 100)}</span>
        </div>
        <div className="flex items-center justify-between font-semibold">
          <span>You pay</span>
          <span>{formatPrice(quote.totalCents / 100)}</span>
        </div>
        <button type="button" onClick={onRemove} className="self-start text-xs underline underline-offset-2 opacity-80">
          Remove code
        </button>
      </div>
    );
  }
  if (!open) {
    return (
      <button type="button" onClick={onOpen} className="self-start text-xs underline underline-offset-2 opacity-80">
        Have a code?
      </button>
    );
  }
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex min-w-0 gap-2">
        <input
          aria-label="Code"
          className="min-w-0 flex-1 rounded-lg border border-offwhite/15 bg-offwhite/5 px-3 py-2 text-sm uppercase text-offwhite placeholder:text-muted focus:border-offwhite/40"
          placeholder="Code"
          autoCapitalize="characters"
          value={text}
          onChange={(e) => onText(e.target.value)}
        />
        <button
          type="button"
          onClick={onApply}
          disabled={!text.trim() || checking}
          className="shrink-0 rounded-lg border border-offwhite/15 px-3 text-sm text-offwhite disabled:opacity-50"
        >
          {checking ? "Checking…" : "Apply"}
        </button>
      </div>
      {note && (
        <p role="alert" className="text-xs text-danger-soft">
          {note}
        </p>
      )}
    </div>
  );
}
