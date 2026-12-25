/**
 * WHAT'S NEW - the shop's changelog, shown in the dashboard's bell.
 *
 * Eric, 2026-09-30: "when we do new features or new fixes... there should also
 * be a little notification bell on all new features and fixes coming out so
 * they know what's happening." Barbers were finding changes by accident, or
 * not at all - a fix they asked for could ship and they'd keep working around
 * the old behaviour.
 *
 * 🔑 ADD THE ENTRY IN THE SAME PR AS THE CHANGE, at the TOP of the list. One
 * entry per change a barber would notice; nothing for internal work. Written
 * for the barber: what is different for them, in a sentence or two - no
 * internals, no PR numbers, no other shop's name.
 *
 * 🔴 AN ID IS FOREVER. It is the read marker (User.whatsNewSeenId): the bell
 * counts the entries above the one a barber last saw. Editing a shipped id
 * would make everything read as new again; edit the words instead. Ids start
 * with the entry's date so a marker that no longer matches still sorts.
 * whatsNew.test.ts holds the list to all of this.
 */

export type WhatsNewKind = "feature" | "fix";

export interface WhatsNewEntry {
  /** "YYYY-MM-DD-short-slug". Unique, and never changed once shipped. */
  id: string;
  /** YYYY-MM-DD: the day it went live. */
  date: string;
  kind: WhatsNewKind;
  /** One line, at most 60 characters. */
  title: string;
  /** What changed for the barber, at most 280 characters. */
  body: string;
}

/** Newest first. New entries go at the TOP. */
export const WHATS_NEW: readonly WhatsNewEntry[] = [
  {
    id: "2026-12-24-client-emails-your-words",
    date: "2026-12-24",
    kind: "feature",
    title: "Client emails: the price, and your own words",
    body:
      "Confirmation and reminder emails now show the price a client booked at and anything they've paid. Write your " +
      "own subject and message too: Booking, Settings, Emails to clients. Bookings made in Acuity or Square get your " +
      "reminder message, without the price.",
  },
  {
    id: "2026-12-24-day-price-matches-times",
    date: "2026-12-24",
    kind: "fix",
    title: "A special day's price shows on the service too",
    body:
      "On your booking page, a service now shows what that day's times cost. Make a day special at $100 and the " +
      "service reads $100, not your usual $60. With both kinds of times on one day it shows the range, like $60-$100.",
  },
  {
    id: "2026-12-24-shop-short-link",
    date: "2026-12-24",
    kind: "feature",
    title: "Your booking link now starts with your name",
    body:
      "Your link is now yourshop.getchairback.com, with your own handle first. It opens the same page, and every old " +
      "link and printed QR code keeps working. Share link on your dashboard copies the new one. If you connected your " +
      "own domain, that one is still used.",
  },
  {
    id: "2026-12-15-mentoring",
    date: "2026-12-15",
    kind: "feature",
    title: "Mentoring: help a student run their shop",
    body:
      "Mentors can now help students inside their own shops. In More, Student mentoring: accept the terms, send a " +
      "student a one-time link. They see exactly what you can do before accepting, and can remove you any time. " +
      "Money, billing and people stay theirs. Free for both.",
  },
  {
    id: "2026-12-14-own-domain-step-by-step",
    date: "2026-12-14",
    kind: "feature",
    title: "Your own domain, step by step",
    body:
      "Connecting your own domain is now four numbered steps on one card: find a domain, connect it, add three " +
      "records (tap where you bought it and they are written that company's way, each with a Copy button), and " +
      "the card checks every 30 seconds by itself until it says Connected.",
  },
  {
    id: "2026-12-09-own-domain-typo-lands-on-page",
    date: "2026-12-09",
    kind: "fix",
    title: "Your own domain never shows a dead page",
    body:
      "If a client opens your own domain with anything extra after the .com (a typo, an old link, your name added " +
      "on the end), they now land on your page instead of a \"That page doesn't exist\" screen. " +
      "Bookings and links that already worked are unchanged.",
  },
  {
    id: "2026-12-08-holiday-price-per-service",
    date: "2026-12-08",
    kind: "fix",
    title: "Holiday pricing: Edit works, and a price per service",
    body:
      "Edit on a holiday opens it with every service's own price, and saves even when the services cost different " +
      "amounts. Tap a service to add it and type its price, or use one price for all of them. " +
      "Find it under Services, Special dates, Holiday pricing.",
  },
  {
    id: "2026-12-02-tours-finish",
    date: "2026-12-02",
    kind: "fix",
    title: "The guided tours go all the way to the end again",
    body:
      "The dashboard tour was getting stuck on Booking and never reached Clients, Rewards or the pages after. " +
      "The client demo was looping at checkout. Both now walk every step, and the tour bubble is readable on " +
      "every page. Replay the dashboard tour from Overview.",
  },
  {
    id: "2026-11-29-hide-message-services",
    date: "2026-11-29",
    kind: "feature",
    title: "Messages: hide services you never message about",
    body:
      "In Message, By service now has Edit list. Untick the services you don't want to see there, or hide them " +
      "all and tick back the few you use, then Save. Only that list changes: your menu, booking page and client " +
      "history stay the same, and you can bring one back any time.",
  },
  {
    id: "2026-11-29-insights-bar-headline",
    date: "2026-11-29",
    kind: "fix",
    title: "Insights: tap a bar and the big number switches",
    body:
      "On Insights, tapping a bar now changes the big number at the top of that box to that day, week or month, " +
      "with its date right under it. No more squinting at a tiny number at the bottom. Tap the gold bar to come " +
      "back to today, this week or this month.",
  },
  {
    id: "2026-11-28-tablet-appointment-check-in",
    date: "2026-11-28",
    kind: "feature",
    title: "Booked clients can check in on your shop tablet",
    body:
      "Your walk-in tablet now has I have an appointment: a client types their first name and the last 4 digits " +
      "of their phone, and the booking shows as arrived. No text code, so it works with texting off. " +
      "Walk-ins asking for whoever is next now alert every barber working today.",
  },
  {
    id: "2026-11-28-own-domain-links",
    date: "2026-11-28",
    kind: "feature",
    title: "Your own domain is now your booking link",
    body: "Connected your own domain? Your booking link, the Share button and your QR code now use it (yourdomain.com/book) instead of getchairback.com. A QR code you already printed still works. Texts and emails we send keep the getchairback.com link.",
  },
  {
    id: "2026-11-28-messages-page",
    date: "2026-11-28",
    kind: "feature",
    title: "Message your clients from the top of Clients",
    body:
      "Tap Message at the top of Clients. You write the message first, and By service shows a short list you can " +
      "search. The Sent tab shows each message's words, when it went out and how many got it. Tap one to read it, " +
      "send it again or remove it.",
  },
  {
    id: "2026-11-28-no-show-choose-fee",
    date: "2026-11-28",
    kind: "feature",
    title: "Mark a no-show without charging the fee",
    body:
      "When a no-show fee is due, Mark no-show now asks: charge the fee, or mark it with no fee. " +
      "No fee lets the client's saved card go and nothing is charged. The booking shows the fee as waived.",
  },
  {
    id: "2026-11-28-tips-in-day-total-undo-no-show-ask",
    date: "2026-11-28",
    kind: "fix",
    title: "Tips in your day's total, and a longer Undo",
    body:
      "Your calendar and Today now show the day's tips beside the total. Undo stays on a cancelled booking " +
      "for about 10 minutes, even if you cancelled from Full details. Before a booking starts, its card says when " +
      "No-show opens. And on a phone, Ask at the top opens the Assistant.",
  },
  {
    id: "2026-11-20-team-setup-and-per-barber-numbers",
    date: "2026-11-20",
    kind: "feature",
    title: "Set up your team faster, and see each barber's numbers",
    body:
      "Add your team at setup with an email beside each name and their invitations go out. A barber who " +
      "accepts gets their own place on your booking page. Copy one person's hours to the next. Insights " +
      "splits revenue, tips and visits by barber, and each barber sees their own.",
  },
  {
    id: "2026-11-20-team-member-own-calendar",
    date: "2026-11-20",
    kind: "feature",
    title: "Your team can run their own calendar",
    body:
      "Someone on your team with their own login can now look at any day, set their weekly hours, take time " +
      "off, and book, move or cancel their own clients. They still never see shop revenue, billing or anyone " +
      "else's clients.",
  },
  {
    id: "2026-11-20-calendar-shows-who-each-booking-is-with",
    date: "2026-11-20",
    kind: "feature",
    title: "See who each booking is with on your calendar",
    body:
      "With more than one person at your shop, each booking on your calendar and your Today list now names who " +
      "it is with. Tap a name above the calendar to see just that person's day, week or month. Tap Everyone to " +
      "go back.",
  },
  {
    id: "2026-11-20-owner-marks-own-spot-on-the-team",
    date: "2026-11-20",
    kind: "feature",
    title: "Owners can mark which spot on the team is theirs",
    body:
      "Take clients yourself? On Team, pick which person on your booking page is you. Your own bookings then " +
      "count as yours, so you get one alert for them and your quick walk-ins land with you. What you can see " +
      "and do stays the same.",
  },
  {
    id: "2026-11-20-owner-hears-about-every-booking",
    date: "2026-11-20",
    kind: "feature",
    title: "Owners hear about every booking in the shop",
    body:
      "When someone on your team had their own login, their bookings alerted only them. You now get a copy when " +
      "a client books, moves or cancels with anyone, and requests always reach you. To stop the copies, open " +
      "Account, then Notifications.",
  },
  {
    id: "2026-11-19-clients-pick-who-they-book-with",
    date: "2026-11-19",
    kind: "feature",
    title: "Clients can pick who they book with",
    body:
      "If more than one person works at your shop, your booking page now shows a row of them. Clients can pick " +
      "one and see only that person's times, or stay on Any available, which goes to whoever has the fewest " +
      "bookings that day. They see who it is before they confirm.",
  },
  {
    id: "2026-11-19-stripe-needs-in-plain-words",
    date: "2026-11-19",
    kind: "feature",
    title: "See what Stripe needs from you, and where your money is",
    body:
      "Payments now lists what Stripe still wants, like a photo of your ID, with its deadline and a Finish in " +
      "Stripe button. A banner tells you if Stripe holds payouts or pauses payments, and a booking's Payment " +
      "card says when its money is in your Stripe balance.",
  },
  {
    id: "2026-11-18-wallet-pass-true-time",
    date: "2026-11-18",
    kind: "fix",
    title: "Apple Wallet shows the real appointment time",
    body:
      "On the lock screen, a client's Apple Wallet pass showed the time starting an hour early, like 2:00-3:30 PM " +
      "for a 3:00 cut. It now shows the real start and end. Passes already in clients' Wallets update by themselves.",
  },
  {
    id: "2026-11-17-one-calendar-for-a-tapped-service",
    date: "2026-11-17",
    kind: "fix",
    title: "One calendar when a client taps a service",
    body:
      "When a client taps a service on your page, booking now shows just that service's calendar and times, " +
      "not a second calendar under the first. Back opens your full menu.",
  },
  {
    id: "2026-11-17-page-original-look",
    date: "2026-11-17",
    kind: "feature",
    title: "Bring back your page's original look",
    body:
      "Liked your page the way it was? In your page editor, under Sections, set Page look to Original: your " +
      "name, a big Book button, then your sections. New stays the default, and you can switch back any time.",
  },
  {
    id: "2026-11-17-directions-off-until-on",
    date: "2026-11-17",
    kind: "fix",
    title: "Directions on your page is now off until you turn it on",
    body:
      "Your page's Directions button now starts off. To show it, turn on Directions button on my page, next to " +
      "your address in the page editor. It needs a street address, opens it in your client's maps app, and no " +
      "longer guesses a spot from your shop's name.",
  },
  {
    id: "2026-11-17-hide-services-on-page",
    date: "2026-11-17",
    kind: "feature",
    title: "Hide your services list on your page",
    body:
      "Prefer a simpler page? In your page editor, under Sections, switch Services to Hidden. Your page then " +
      "shows a big Book button under your name instead of the list. Clients still choose their service when " +
      "they book.",
  },
  {
    id: "2026-11-17-declined-payment-two-days",
    date: "2026-11-17",
    kind: "fix",
    title: "A declined plan payment gives you 2 days",
    body:
      "If your plan payment is declined, your dashboard now says so, with the deadline: you have 2 days to " +
      "update your card before bookings switch off. Upgrades now go through only once the charge is paid; a " +
      "declined card leaves your plan exactly as it was.",
  },
  {
    id: "2026-11-16-clients-stay-on-your-domain",
    date: "2026-11-16",
    kind: "feature",
    title: "Clients stay on your own domain",
    body:
      "If you connected your own domain, clients now stay on it: booking, Manage booking and their rewards " +
      "keep your domain in the address bar instead of switching to getchairback.com. Returning clients may " +
      "be asked for their details once there.",
  },
  {
    id: "2026-11-16-calendar-opens-on-week",
    date: "2026-11-16",
    kind: "feature",
    title: "The calendar opens on the week on a computer",
    body:
      "On a computer, the calendar now opens on the Week view. Month and Day are one click away, and the one " +
      "you pick is remembered. On a phone, scroll down a day's appointments in Month view and that day's week " +
      "now stays at the top, so you can see the day and tap the next one.",
  },
  {
    id: "2026-11-16-studio-page-for-everyone",
    date: "2026-11-16",
    kind: "feature",
    title: "Every page now has the new look",
    body:
      "Your page now uses the new layout: your menu (each service books), your team and recent work, with Book " +
      "pinned at the bottom. Your colours, fonts, logo and photos still apply, so there is no layout to pick " +
      "anymore. The screen clients see once they book is cleaner too.",
  },
  {
    id: "2026-11-16-calendar-week-view",
    date: "2026-11-16",
    kind: "feature",
    title: "A Week view on the calendar",
    body:
      "On a computer, the calendar now has a Week view: seven days side by side, with each appointment at its " +
      "time and its edge showing whether it is booked, requested or paid. Click one to see its details, or " +
      "click a day to open it.",
  },
  {
    id: "2026-11-16-appointment-sheet-and-checkout-look",
    date: "2026-11-16",
    kind: "feature",
    title: "A cleaner appointment sheet and checkout",
    body:
      "Open an appointment and the client's name sits beside their initials, with the visit's details as one " +
      "list: when, service, price and tip. Contact, Reschedule and More are larger tiles. At checkout the " +
      "amount due is the headline and the ways to pay are one list.",
  },
  {
    id: "2026-11-16-studio-page-and-rewards-pass",
    date: "2026-11-16",
    kind: "feature",
    title: "A new Studio page design, and a punch card like a pass",
    body:
      "Pick Studio under Page design: your services as one list, your team, recent work, and Book pinned to the " +
      "bottom with your lowest price. Your clients' punch card now looks like a pass, with their punches, " +
      "tier and visits on it.",
  },
  {
    id: "2026-11-16-app-tab-bar-home-indicator",
    date: "2026-11-16",
    kind: "fix",
    title: "The app's bottom tabs clear the iPhone home bar",
    body:
      "In the iPhone app, the line at the bottom of the screen sat over the Today, Calendar, Clients and " +
      "Insights labels. The tabs, the More menu, pop-up sheets and messages now sit above it on every " +
      "iPhone, and each label stays on one line.",
  },
  {
    id: "2026-11-16-booking-times-by-part-of-day",
    date: "2026-11-16",
    kind: "feature",
    title: "Open times sorted into morning, afternoon, evening",
    body:
      "On your booking page, each service's open times now sit under Morning, Afternoon and Evening, in " +
      "bigger buttons that are easier to tap. After booking, your client sees the visit as a card with its " +
      "date, time and service.",
  },
  {
    id: "2026-11-16-clients-redesign",
    date: "2026-11-16",
    kind: "feature",
    title: "A cleaner client list and profile",
    body:
      "Filters are one row of pills that fill in while they narrow the list. Each client is one line: how " +
      "often and when they were last in. A profile opens with Call, Text and Email, and its settings now " +
      "sit below the history.",
  },
  {
    id: "2026-11-16-calendar-density",
    date: "2026-11-16",
    kind: "feature",
    title: "A busy day fits on the screen",
    body:
      "Each appointment on the calendar's day view is now two lines: who, status, time and service. A full " +
      "day shows about twice as much per screen. On Today, a busy morning folds into one Earlier today row, " +
      "so the list opens on what is next.",
  },
  {
    id: "2026-11-16-today-page",
    date: "2026-11-16",
    kind: "feature",
    title: "Home is now Today",
    body:
      "Your first page now opens on the day: what it is worth, who is up next, any request waiting on you, " +
      "and open gaps you could still fill. Tap anyone to open their booking. Share link and Book appointment " +
      "sit at the top.",
  },
  {
    id: "2026-11-16-search-or-ask",
    date: "2026-11-16",
    kind: "feature",
    title: "Search or ask, at the top of every page",
    body:
      "The chat button that covered the corner of each page is gone. Tap the magnifier at the top to find any setting " +
      "or ask a question, and the answer opens right there. On a computer you now get a sidebar. " +
      "Sign out has moved to the bottom of More.",
  },
  {
    id: "2026-11-16-a-cleaner-look",
    date: "2026-11-16",
    kind: "feature",
    title: "A cleaner, calmer look",
    body:
      "ChairBack has a new look: calmer pages, clear solid buttons, simpler cards and bigger, easier fields. " +
      "Gold now marks what matters, like rewards and today. Nothing moved and everything works the same. " +
      "More screens get redesigned over the next updates.",
  },
  {
    id: "2026-11-14-working-fast-no-too-many-requests",
    date: "2026-11-14",
    kind: "fix",
    title: "Working fast no longer hits “Too many requests”",
    body:
      "Saving several things quickly, like flipping a few switches or checking in a line of clients, " +
      "could lock every page behind “Too many requests at once” for up to a minute. The limit is now " +
      "five times higher, so normal use should not reach it.",
  },
  {
    id: "2026-11-14-waitlist-claims-agree-to-policies",
    date: "2026-11-14",
    kind: "feature",
    title: "Waitlist clients agree to your policies too",
    body:
      "When a spot opens and a waitlist client takes it from their email, they now see your policies " +
      "and tick each line before it books, the same as on your booking page. What they agreed to shows " +
      "on the appointment. Edit them under Booking, Your policies.",
  },
  {
    id: "2026-11-13-booking-settings-grouped",
    date: "2026-11-13",
    kind: "feature",
    title: "Booking settings, sorted into groups",
    body:
      "Booking, Settings now sorts everything into a few groups: when clients can book, changes and " +
      "cancellations, what goes out, and your booking page. Each on-or-off setting is one switch that " +
      "saves as you flip it, and your booking link has a Copy button at the top.",
  },
  {
    id: "2026-11-13-booking-page-address",
    date: "2026-11-13",
    kind: "feature",
    title: "Your address shows while clients book",
    body:
      "Your booking page now shows your address under your name, with a tap for directions, and again " +
      "once they're booked. If your address is set to private, clients see your town until they book. " +
      "Add or change it under Your page.",
  },
  {
    id: "2026-11-13-changed-hours-on-calendar",
    date: "2026-11-13",
    kind: "feature",
    title: "Changed hours show on your calendar",
    body:
      "A day where a service has its own hours now carries a gold bar on the calendar, and the month " +
      "marks it. Tap the bar to give the change a name only you see, change it, do the same for " +
      "another service, or undo it.",
  },
  {
    id: "2026-11-13-special-dates-one-list",
    date: "2026-11-13",
    kind: "feature",
    title: "All your special dates in one list",
    body:
      "Special dates now opens on one list of every day that runs differently: holiday prices, special " +
      "days, a service's own hours and one-time openings. Tap a date to change it, or tap Add a date. " +
      "Holiday pricing, Special day and Targeted slots are rows under the list.",
  },
  {
    id: "2026-11-13-service-page-rows",
    date: "2026-11-13",
    kind: "feature",
    title: "Each service has its own page",
    body:
      "Tap a service to open its page. Every setting is a row that shows what it is set to; tap one to " +
      "change it. Hide, Duplicate, Remove and Special dates moved off the menu onto that page, as " +
      "full-size buttons.",
  },
  {
    id: "2026-11-13-services-menu-sections",
    date: "2026-11-13",
    kind: "feature",
    title: "Services is now a clean menu",
    body:
      "Services opens on your menu alone, listed by group the way clients see it. Holiday pricing, special " +
      "days and special slots moved to Special dates; add-ons, upgrade prompts and groups moved to Extras. " +
      "Add service now opens its own form.",
  },
  {
    id: "2026-11-12-clients-by-service",
    date: "2026-11-12",
    kind: "feature",
    title: "See every client who booked a service",
    body:
      "On Clients, pick a service or a whole group in the new filter, then how far back: 30 days, 90 days, a " +
      "year or any time. The list shows only the clients who booked it.",
  },
  {
    id: "2026-11-12-service-hours-on-dates",
    date: "2026-11-12",
    kind: "feature",
    title: "Give a service its own hours on the days you pick",
    body:
      "On Services, tap Dates on a service to set its hours for chosen days: open earlier for a holiday week, " +
      "split them around a break, or close it. Everything else you offer keeps its usual hours and nobody " +
      "already booked is moved. You see what changes before you save.",
  },
  {
    id: "2026-11-12-month-tap-glides",
    date: "2026-11-12",
    kind: "fix",
    title: "Tapping a day in the calendar takes you to it",
    body:
      "On your phone, tapping a day in the month calendar now glides down to that day's appointments, so you " +
      "don't have to scroll to find them.",
  },
  {
    id: "2026-11-11-charge-fee-only-card",
    date: "2026-11-11",
    kind: "feature",
    title: "Charge a card saved for no-show fees, after asking",
    body:
      "A card a client saved only for no-show fees now shows at checkout too, marked ask first. Ask them, tick " +
      "that they said yes, and charge it. They get an email receipt as usual.",
  },
  {
    id: "2026-11-11-require-pay-by-card",
    date: "2026-11-11",
    kind: "feature",
    title: "Require clients to agree to pay with their saved card",
    body:
      "In Payments, under Card on file, you can now require a saved card to book and also require clients to " +
      "agree that you can charge it for the service. Every online booking then has a card you can charge at " +
      "checkout. It's off unless you turn it on.",
  },
  {
    id: "2026-11-11-checkout-ways-to-pay",
    date: "2026-11-11",
    kind: "feature",
    title: "Checkout lists every way to pay, card on file first",
    body:
      "Start checkout now lists how they're paying: a card the client left on file (if they agreed at booking), " +
      "cash, Zelle/Venmo/Cash App, your own card reader, or Other. It takes the full amount due, so for a " +
      "discount, change the price on the appointment first.",
  },
  {
    id: "2026-11-11-page-live-switch",
    date: "2026-11-11",
    kind: "fix",
    title: "Your page's Live switch saves right away",
    body:
      "The Live switch on Your page now saves the moment you flip it, and asks first before hiding your page, " +
      "since hiding stops online booking too. Save page stays on screen while you have changes, and your " +
      "home page tells you if your page is hidden.",
  },
  {
    id: "2026-11-10-insights-load-error",
    date: "2026-11-10",
    kind: "fix",
    title: "Insights says why it didn't load, with Try again",
    body:
      "If Insights can't load, it now says why: it took too long, something went wrong on our side, or your plan " +
      "has ended. When trying again can help, there's a Try again button, so you don't have to leave the page.",
  },
  {
    id: "2026-11-09-no-text-claims",
    date: "2026-11-09",
    kind: "fix",
    title: "Clearer wording on how reminders go out",
    body:
      "The dashboard tour, trial emails, and the Promotions, Nudges and Win-back pages no longer mention texts. " +
      "Reminders go out as app notifications, and promotions by email or app notification. Texting is still off.",
  },
  {
    id: "2026-11-08-two-plans",
    date: "2026-11-08",
    kind: "feature",
    title: "Two plans now: Starter and Premium",
    body:
      "Premium AI and the AI receptionist add-on are no longer offered to new customers. If you already have one, nothing changes. " +
      "Texting stays off, so Premium's rebooking and win-back reminders go out as app notifications.",
  },
  {
    id: "2026-11-08-back-to-back-stepper",
    date: "2026-11-08",
    kind: "feature",
    title: "Book several back to back with one tap",
    body:
      "New appointment now has a - 1 + under the service. Set how many, pick the start, and they all book end to " +
      "end, with one confirmation and one reminder. Your time is blocked until the last one ends plus your buffer, " +
      "and later times stay open.",
  },
  {
    id: "2026-11-08-buffer-is-not-double-booked",
    date: "2026-11-08",
    kind: "fix",
    title: "Running into your buffer isn't a double-booking",
    body:
      "Booking right up against your buffer still asks first, but it now says that's all it is, and the " +
      "appointment is no longer marked Double-booked. And an hour you tap that isn't an open time now books with " +
      "just Schedule.",
  },
  {
    id: "2026-11-08-affiliate-short-code",
    date: "2026-11-08",
    kind: "feature",
    title: "A short affiliate code you can say out loud",
    body:
      "Your affiliate code is now short, and it's on your Affiliates page. A new owner types it when they set up " +
      "their business, and the signup counts as yours. Your old link and QR code still work.",
  },
  {
    id: "2026-11-08-find-my-rewards-by-email",
    date: "2026-11-08",
    kind: "fix",
    title: "Clients can find their rewards by email",
    body:
      "A client who lost their rewards link enters their number and gets a code by email, then picks your shop. " +
      "The code goes to the email on their profile, so a client with no email on file will need you to add one.",
  },
  {
    id: "2026-11-08-service-hours-targeted-slot-warning",
    date: "2026-11-08",
    kind: "fix",
    title: "See when a targeted slot hides a service's time",
    body:
      "A targeted slot holds its time against every service. So when you edit a service, it now tells you if one " +
      "of your targeted slots is keeping a time you set off your booking page, and how to open it back up.",
  },
  {
    id: "2026-11-08-group-booking-link-higher",
    date: "2026-11-08",
    kind: "fix",
    title: "Booking for 2 or 3 people is easier to find",
    body:
      "The “Booking for 2 or 3 people?” link on your booking page moved from the very bottom to right above your " +
      "services, so someone booking for their kids sees it before they start booking one at a time.",
  },
  {
    id: "2026-11-07-publish-slot-while-loading",
    date: "2026-11-07",
    kind: "fix",
    title: "Publish a targeted slot without waiting",
    body:
      "The Publish button on Targeted slots no longer waits for your slot list to load, so you can add a new slot " +
      "right away. And if the list ever takes too long, it now says it couldn't load and gives you Try again, " +
      "instead of saying Loading forever.",
  },
  {
    id: "2026-11-02-affiliates-get-paid",
    date: "2026-11-02",
    kind: "feature",
    title: "Affiliates: get paid $10 + $5 a month",
    body:
      "Get paid through the ChairBack affiliate program: $10 when a business you bring on pays its first month, " +
      "then $5 for every month it keeps paying. Every affiliate earns this now, and the amounts show in the app " +
      "too. For now it's paid as credit on your own ChairBack bill.",
  },
  {
    id: "2026-11-01-manage-plan-signed-in",
    date: "2026-11-01",
    kind: "fix",
    title: "Manage plan opens already signed in",
    body:
      "Tapping Manage plan on getchairback.com in the app now opens Safari already signed in to your account, in " +
      "the shop you were looking at, so you go straight to your plan. You no longer have to sign in again, which " +
      "wasn't possible if you use Sign in with Apple.",
  },
  {
    id: "2026-11-01-manage-plan-from-the-app",
    date: "2026-11-01",
    kind: "fix",
    title: "Get to your plan straight from the app",
    body:
      "When your trial or plan has ended, the notice at the top of the app now has a Manage plan on getchairback.com " +
      "button. It opens your plan in Safari, where you can start it and turn your shop back on. The same button is in " +
      "More → Plan & billing.",
  },
  {
    id: "2026-10-31-connect-own-stripe-in-app",
    date: "2026-10-31",
    kind: "fix",
    title: "Connecting your own Stripe account works in the app",
    body:
      "In the iPhone app, Payments → connect your existing Stripe account could stop on a blank page saying " +
      "\"Invalid redirect URI\". That's fixed: you sign in to Stripe, pick your account, and come straight back.",
  },
  {
    id: "2026-10-30-approve-late-cancel-fee",
    date: "2026-10-30",
    kind: "feature",
    title: "Approve a client's late-cancel fee before it's charged",
    body:
      "Payments now has Ask me before charging a late cancellation. With it on, a client who cancels inside your " +
      "cutoff isn't charged: you get an alert, and the appointment shows Charge and Waive. Decide within 7 days, " +
      "or the card is let go uncharged.",
  },
  {
    id: "2026-10-30-late-cancel-fee-on-payment-card",
    date: "2026-10-30",
    kind: "feature",
    title: "Charge late-cancel fee, right on the Payment card",
    body:
      "When a late-cancel fee is due, the appointment's Payment card has a Charge late-cancel fee button. Tap it, " +
      "confirm the client cancelled, and the fee goes on the card they saved. The card then shows it was charged.",
  },
  {
    id: "2026-10-30-insights-tips-include-cash",
    date: "2026-10-30",
    kind: "feature",
    title: "Insights tips now include the cash tips you add",
    body:
      "The Tips card in Insights Stats now adds the cash and other-app tips you put on an appointment's Tip line " +
      "to the tips clients left online. Tips still never count as revenue.",
  },
  {
    id: "2026-10-30-charge-late-cancel-fee",
    date: "2026-10-30",
    kind: "feature",
    title: "Charge the late-cancel fee when a client cancels by text",
    body:
      "Client texted to cancel inside your window? Tap Cancel on the appointment, then Client cancelled: the fee " +
      "goes on the card they saved. The Payment card shows the fee, the card and whether it went through. If no " +
      "fee can be charged, Cancel says why.",
  },
  {
    id: "2026-10-30-affiliate-account-credit",
    date: "2026-10-30",
    kind: "feature",
    title: "Affiliates: earn account credit on your own plan",
    // No amounts here: this list shows inside the iOS app (Guideline 3.1.1).
    body:
      "Affiliates now earn ChairBack account credit: a sign-up credit when a business you brought on pays " +
      "its first month, then more for every month it keeps paying. Rather have a month off per business? " +
      "Choose it on your Affiliates page. It's credit, never cash.",
  },
  {
    id: "2026-10-30-manage-plan-from-app",
    date: "2026-10-30",
    kind: "feature",
    title: "Change your plan from the app",
    body:
      "In the iPhone app, Manage plan on getchairback.com opens your billing page in Safari, where you can start or " +
      "change your plan. You'll need the latest version of the app.",
  },
  {
    id: "2026-10-30-insights-stats-first",
    date: "2026-10-30",
    kind: "feature",
    title: "Insights opens with your numbers, by day, week or month",
    body:
      "Insights now starts with Stats: bookings, revenue, avg ticket, hours booked, new clients and no-shows, with a " +
      "small bar for each recent day, week or month - tap one for its number. Under it, a suggested goal from your " +
      "own recent average that you can use in one tap.",
  },
  {
    id: "2026-10-30-what-other-shops-use",
    date: "2026-10-30",
    kind: "feature",
    title: "See which features other shops use",
    body:
      "Insights now shows what share of active ChairBack shops use each feature - online booking, rewards, " +
      "deposits, the waitlist and more - next to whether you use it, with a link to turn it on. Totals only, " +
      "rounded to 5%: no shop is ever named.",
  },
  {
    id: "2026-10-30-appointment-tip-row",
    date: "2026-10-30",
    kind: "feature",
    title: "A Tip line on every appointment",
    body:
      "Open an appointment and you'll see a Tip line under the price, with every tip from that visit. Tap Add to " +
      "record a tip you were handed in cash or sent in another app - nothing is charged to a card. Tips never " +
      "count as sales.",
  },
  {
    id: "2026-10-29-service-groups-always-show",
    date: "2026-10-29",
    kind: "fix",
    title: "Service groups always show on your booking page",
    body:
      "Your service groups now show on your booking page every day, even when none of their services has times - " +
      "the group says No times this day. Services list just the name, price and times; clients tap More details " +
      "for the photo and description.",
  },
  {
    id: "2026-10-28-plan-ended-wording",
    date: "2026-10-28",
    kind: "fix",
    title: "Clearer notice when your plan ends",
    body:
      "If your plan ends, the note at the top now says exactly what ended - a free trial, complimentary access or a " +
      "paid plan - instead of always calling it a trial. Your plan details now show the client emails included each month.",
  },
  {
    id: "2026-10-28-affiliates-get-paid",
    date: "2026-10-28",
    kind: "feature",
    title: "Affiliates: bring a business onto ChairBack, get paid",
    body: "The Affiliates page now says it plainly: bring a business onto ChairBack, get paid. For every one that pays for 2 months, you get a month off your plan. No cap.",
  },
  {
    id: "2026-10-27-no-show-24-hours",
    date: "2026-10-27",
    kind: "fix",
    title: "Mark a no-show up to 24 hours after the appointment",
    body: "You can now mark a no-show for up to a day after the appointment ends - and the saved card is charged, if your no-show fee was on for that booking. Tapping Done still finishes a visit right away.",
  },
  {
    id: "2026-10-27-terms-agreement",
    date: "2026-10-27",
    kind: "feature",
    title: "We've updated our Terms",
    body: "We've updated our Terms. You'll be asked to agree once.",
  },
  {
    id: "2026-10-27-book-again-same-service",
    date: "2026-10-27",
    kind: "feature",
    title: "Book again opens the same service, at the times",
    body:
      "When a client taps Book again, booking now opens on the service they had last time, with the same person if " +
      "they still offer it, and goes straight to the times. Works from the appointment page now, and in the ChairBack " +
      "app from its next update.",
  },
  {
    id: "2026-10-27-fill-cancellations",
    date: "2026-10-27",
    kind: "feature",
    title: "Fill cancellations automatically",
    body:
      "When someone cancels, your Gold members get a 15-minute head start, then everyone with your app gets a notification. " +
      "First to book gets it. Turn it on in Booking, Settings.",
  },
  {
    id: "2026-10-27-status-notices",
    date: "2026-10-27",
    kind: "feature",
    title: "We'll tell you here when something's being fixed",
    body:
      "If something isn't working right, or we're doing planned work behind the scenes, a note now shows at the top of your " +
      "dashboard and in this bell, and it says Fixed once it's sorted. Close it with the X once you've read it.",
  },
  {
    id: "2026-10-27-insights-expenses",
    date: "2026-10-27",
    kind: "feature",
    title: "Track your expenses and see your take-home",
    body:
      "Insights now has an Expenses card. Add the rent you pay, product, supplies or anything else, one time or " +
      "repeating weekly or monthly. Insights then shows what you spent in the range you picked and an estimate of what " +
      "you took home.",
  },
  {
    id: "2026-10-27-booking-rules-in-plain-units",
    date: "2026-10-27",
    kind: "feature",
    title: "Booking rules now say minutes, hours or days",
    body:
      "Each booking rule is now a choice that says its unit, like 15 minutes, 2 hours or 1 week, with a line explaining it. " +
      "Your last-minute limit can now be as short as 15 minutes. Your current settings are unchanged.",
  },
  {
    id: "2026-10-27-clients-told-when-moved",
    date: "2026-10-27",
    kind: "fix",
    title: "Clients are told when you move their appointment",
    body:
      "Move a booking to a new time or to someone else and your client's phone now gets an \"Appointment moved\" notification " +
      "with the new time, if they have the app. The email they get now says it moved instead of \"Booking confirmed\".",
  },
  {
    id: "2026-10-26-reload-not-blank",
    date: "2026-10-26",
    kind: "fix",
    title: "A Reload button instead of a blank page",
    body:
      "If a page ever fails to load, you now get a Reload button instead of a blank screen, and Try again actually fetches again. " +
      "Your dashboard also starts a little faster.",
  },
  {
    id: "2026-10-25-holiday-price-preview",
    date: "2026-10-25",
    kind: "fix",
    title: "Holiday live view: clearer, and opens a blocked-off day",
    body:
      "The live view now says plainly what your day is: a day you blocked off reads Blocked off all day, and Fill the day " +
      "sums up what it skipped in one line. Blocked a holiday off? Tap Open special times anyway to sell openings at your " +
      "holiday price. Your bookings stay.",
  },
  {
    id: "2026-10-25-bell-refresh",
    date: "2026-10-25",
    kind: "feature",
    title: "Refresh your notifications without reloading",
    body:
      "Open the bell and tap Refresh to bring in anything new since you opened the page. " +
      "And when you're approved for the affiliate program, the bell and your phone now tell you, with a tap to your referral link.",
  },
  {
    id: "2026-10-25-affiliate-earnings-progress",
    date: "2026-10-25",
    kind: "feature",
    title: "Affiliates: see what you earn and how close you are",
    body:
      "The Affiliates tab now leads with what you get for every business you bring in: a month off your ChairBack plan, no cap. " +
      "A bar shows how close your next month off is, and a tally shows the months you've made, used and still waiting on.",
  },
  {
    id: "2026-10-25-cleaner-day-ahead-summary",
    date: "2026-10-25",
    kind: "fix",
    title: "A shorter, clearer summary of tomorrow",
    body:
      "Your evening notification now reads like \"Tomorrow: 2 confirmed appointments\" with your hours and who's first up. " +
      "Booking requests waiting for your OK are counted too, so you know to accept or decline them.",
  },
  {
    id: "2026-10-23-clients-see-every-tier",
    date: "2026-10-23",
    kind: "feature",
    title: "Clients can see every tier and what it gets them",
    body:
      "Your clients' rewards page now shows Your status: each tier, what it takes and the perk you set under Rewards, " +
      "with their tier marked and the next one flagged. In the ChairBack app it's on the Rewards tab after the next app update.",
  },
  {
    id: "2026-10-22-no-show-card-says-what-happened",
    date: "2026-10-22",
    kind: "fix",
    title: "Mark no-show now tells you what the card did",
    body:
      "After you mark a no-show, the booking says whether the card was charged, declined (and why, like an expired card), " +
      "or not charged and why. A problem on ChairBack's side is no longer called a decline, and the card stays saved.",
  },
  {
    id: "2026-10-22-reschedule-into-after-hours",
    date: "2026-10-22",
    kind: "fix",
    title: "Reschedule a client into an after-hours slot",
    body:
      "Tap Reschedule on a booking and your open specials that day now show under Start. Tap one to move the client in: " +
      "it comes off your website, nothing is double-booked, and the slot they left goes back on sale.",
  },
  {
    id: "2026-10-22-turn-on-booking-banner",
    date: "2026-10-22",
    kind: "fix",
    title: "Turning on booking is one tap from the note",
    body:
      "If clients can't book you yet, the note at the top of Booking now names the exact switch, " +
      "ChairBack Booking on the Settings tab, with a button that takes you there.",
  },
  {
    id: "2026-10-22-booking-matches-your-page",
    date: "2026-10-22",
    kind: "fix",
    title: "Your booking page matches your page again",
    body:
      "Clients book in your page's colours: a black page gets a black booking page, a light page a light one. " +
      "Change the look anytime under More → Public shop page → Theme.",
  },
  {
    id: "2026-10-22-leave-a-review-at-top",
    date: "2026-10-22",
    kind: "feature",
    title: "“Leave a review” is at the top",
    body:
      "On your page, the review form now sits above your reviews, so a client you send there finds it right away. " +
      "It opens up once they tap a star.",
  },
  {
    id: "2026-10-17-light-is-the-main-look",
    date: "2026-10-17",
    kind: "feature",
    title: "A brighter ChairBack",
    body:
      "White and gold is now ChairBack's main look, across the site and your dashboard. " +
      "Prefer the original black and gold? Switch back anytime under Account → Appearance.",
  },
  {
    id: "2026-10-17-provider-of-the-month",
    date: "2026-10-17",
    kind: "feature",
    title: "Barber of the Month",
    body:
      "Each month ChairBack picks one to celebrate. Apply from Provider of the Month in your dashboard with the numbers you're proud of. " +
      "The winner's page shows it to every client who opens it.",
  },
  {
    id: "2026-10-17-notes-before-they-arrive",
    date: "2026-10-17",
    kind: "feature",
    title: "Read client notes before they walk in",
    body:
      "Your bell now lists today's upcoming appointments that have a note, with the note right there. " +
      "Your Next up alert includes it too, so you know what they asked for before they sit down.",
  },
  {
    id: "2026-10-16-team-setup-progress",
    date: "2026-10-16",
    kind: "feature",
    title: "See who on your team is set up",
    body:
      "Your Team page now shows how far each member's setup is - booking method, services, hours - so you can see who's ready to take bookings. " +
      "Members share it to start and can hide it. It never shows their clients or numbers.",
  },
  {
    id: "2026-10-16-assistant-finish-setup",
    date: "2026-10-16",
    kind: "feature",
    title: "Ask the Assistant what's left to set up",
    body:
      "Ask \"how do I finish setting up?\" and the Assistant lists exactly what your shop still needs, in order, with a button to each step. " +
      "Once clients can book you, it says so and offers a quick tour.",
  },
  {
    id: "2026-10-16-note-on-the-card",
    date: "2026-10-16",
    kind: "feature",
    title: "See which appointments have a note",
    body:
      "When a client writes something as they book, their appointment on your calendar now says \"Client note\" right under their name. " +
      "Tap it to read the note.",
  },
  {
    id: "2026-10-16-shop-time-zone",
    date: "2026-10-16",
    kind: "feature",
    title: "Change your shop's time zone",
    body:
      "Your hours, reminders and texts run on your shop's time. If it's set wrong, change it under Booking → Settings. " +
      "Your hours stay the same on the clock.",
  },
  {
    id: "2026-10-16-paste-your-menu",
    date: "2026-10-16",
    kind: "feature",
    title: "Paste your menu from another app",
    body:
      "Switching from Booksy, TheCut or Google? Copy your service menu from your old profile and paste it under Services. " +
      "You check every service, and fill in any length it couldn't find, before anything is added.",
  },
  {
    id: "2026-10-15-offers-and-codes",
    date: "2026-10-15",
    kind: "feature",
    title: "Offers & codes",
    body:
      "Make a code anyone can use on your booking page, or an offer for one client: dollars off, a percent off, or a free service. " +
      "The shop owner switches it on under Promotions → Offers & codes. ChairBack never sends a code for you.",
  },
  {
    id: "2026-10-15-group-booking-one-punch",
    date: "2026-10-15",
    kind: "fix",
    title: "A group booking earns one punch",
    body:
      "When a client books for themselves and someone else, they now earn one punch for the visit, not one for each person. " +
      "If the seat that earned it is later marked a no-show, the punch moves to a seat that happened.",
  },
  {
    id: "2026-10-15-switch-from-booksy-thecut",
    date: "2026-10-15",
    kind: "feature",
    title: "Switching from Booksy or TheCut",
    body:
      "Import clients from a Booksy CSV or your phone's contacts (TheCut has no export), and untick anyone who isn't a client first. " +
      "Paste your old hours into Hours to fill the week. Clients → Switching from Booksy or TheCut has the steps and a message asking regulars for reviews.",
  },
  // Team front-desk walk-ins (#647) are announced the day Walk-In Mode is
  // switched on (WALK_IN_MODE_ENABLED), not before: until then there is no
  // switch on Teams and no line on Team to find.
  {
    id: "2026-10-15-team-schedules",
    date: "2026-10-15",
    kind: "feature",
    title: "See when your team works",
    body:
      "On Team, Schedules shows each barber's day: their hours, time off, when they're booked and when they're free right now. " +
      "Only for barbers who turn on Schedule on their Teams page. Never who is booked.",
  },
  {
    id: "2026-10-15-team-mentors",
    date: "2026-10-15",
    kind: "feature",
    title: "Mentors on your team",
    body:
      "On Team, pair a mentor with someone on your team. The mentor sees only the numbers that person chooses to share with them, " +
      "separate from what you see. Either of them can end it any time.",
  },
  {
    id: "2026-10-15-team-logistics",
    date: "2026-10-15",
    kind: "feature",
    title: "Your team at a glance",
    body:
      "Team now shows totals for the last 7 days, 30 days or 3 months, with arrows against the period before, " +
      "and who's paid up on booth rent. Totals count only what each provider shares. Team activity shows who joined, left or changed sharing.",
  },
  {
    id: "2026-10-15-assistant-booked-out",
    date: "2026-10-15",
    kind: "feature",
    title: "Ask the Assistant how to get booked out",
    body:
      "Ask \"How do I get booked out more?\" in the Assistant and it answers from your own numbers: how full your next two weeks are, " +
      "your slowest day, regulars who are overdue, clients who aren't coming back, and what your booking page is missing. Each one has a button to fix it.",
  },
  {
    id: "2026-10-14-block-off-some-services",
    date: "2026-10-14",
    kind: "feature",
    title: "Block off time for some services only",
    body:
      "When you block off time, choose All services or Selected services. Pick Shape-ups and Kids' cuts for 3-6 PM, " +
      "and Haircuts stay bookable then. Bookings already in that time stay as they are. Acuity can only block a whole calendar, so it still takes those services.",
  },
  {
    id: "2026-10-13-undo-no-show",
    date: "2026-10-13",
    kind: "fix",
    title: "Undo a no-show marked by mistake",
    body:
      "Open the appointment, tap More, then Undo no-show to put it back on your calendar. No-show now asks first, " +
      "says any fee it charges, and only shows once the appointment has started.",
  },
  {
    id: "2026-10-13-client-change-rules",
    date: "2026-10-13",
    kind: "feature",
    title: "Choose whether clients can cancel or move online",
    body:
      "Booking → Settings → Booking rules now has a switch for clients rescheduling and one for cancelling " +
      "online, plus how many hours before they close. Clients see who to contact instead. You can still " +
      "change anything yourself; cancellation fees stay in Payments.",
  },
  {
    id: "2026-10-13-block-off-journey",
    date: "2026-10-13",
    kind: "feature",
    title: "Block off time: several providers, weekly, edit and remove",
    body:
      "Block off time can cover several providers at once, repeat weekly (up to 52 weeks), or run as one stretch across days. " +
      "You see the dates and any booked appointments before saving. Tap a block to change its hours or note, or remove it. It asks first.",
  },
  {
    id: "2026-10-13-tier-average-ticket",
    date: "2026-10-13",
    kind: "feature",
    title: "Tiers by average ticket, with a preview",
    body:
      "A tier can now ask for an average ticket - money divided by completed visits - beside visits and money spent. " +
      "Before you save, Preview shows how many clients would land in each tier. Find it in Rewards → Tiers.",
  },
  {
    id: "2026-10-12-reschedule-cutoff",
    date: "2026-10-12",
    kind: "feature",
    title: "No more last-minute reschedules",
    body:
      "Clients can no longer move an appointment online or by text in its last 24 hours. They're asked to " +
      "contact you, and can still cancel. Change the hours (0 = no limit) in Booking → Settings → Booking rules.",
  },
  {
    id: "2026-10-11-app-sign-out-and-group-links",
    date: "2026-10-11",
    kind: "fix",
    title: "Signing out in the app takes you to its sign-in",
    body:
      "In the iPhone app, Sign out now ends your session on the phone and returns you to the app's own sign-in screen, instead of leaving a web form open. Group booking links your clients tap also open in the app now, rather than spinning.",
  },
  {
    id: "2026-10-11-confirm-buttons-fit",
    date: "2026-10-11",
    kind: "fix",
    title: "Confirm buttons fit on your phone",
    body:
      "The Keep it and Cancel visit buttons (and Mark no-show, Remove walk-in) now sit side by side at full size, " +
      "instead of squeezing off the bottom of the appointment on a phone.",
  },
  {
    id: "2026-10-10-punches-stay-as-set",
    date: "2026-10-10",
    kind: "fix",
    title: "Punches you undo or re-count stay that way",
    body:
      "Editing a visit's date or service no longer brings back a punch you undid, or resets a count you " +
      "changed. A no-show or cancel tapped just as a visit completes now takes its punch back. And tapping " +
      "Redeem again after a lost connection no longer redeems twice.",
  },
  {
    id: "2026-10-10-prices-and-policy-match-charges",
    date: "2026-10-10",
    kind: "fix",
    title: "Booking page and policies now match what's charged",
    body:
      "Your booking page now shows holiday prices and the deposit actually taken. With a card on file and fees " +
      "on, your cancellation policy says the card is charged, and clients see the amount before a late cancel. " +
      "Each booking keeps the cancellation terms it was made under.",
  },
  {
    id: "2026-10-10-group-requests-need-approval",
    date: "2026-10-10",
    kind: "fix",
    title: "Group bookings now wait for your approval",
    body:
      "With Request-before-booking on, a group booked online arrives as one request instead of booking straight " +
      "away. Approve or decline anyone in it and the whole group gets your answer, with one confirmation. Clients " +
      "can no longer cancel or move a whole group online once it starts.",
  },
  {
    id: "2026-10-10-messages-at-the-right-time",
    date: "2026-10-10",
    kind: "fix",
    title: "Client messages and alerts now arrive at the right time",
    body:
      "Rebooking and win-back messages now go out mid-morning your time, never before 8 AM. A visit moved in Acuity " +
      "or Square gets a reminder for its new time, and a moved booking gives you a fresh next-up alert. A client " +
      "who keeps texting a thread the AI handed you now alerts you.",
  },
  {
    id: "2026-10-10-moved-bookings-keep-length",
    date: "2026-10-10",
    kind: "fix",
    title: "Moved bookings keep their full length",
    body:
      "A booking with an add-on, or one you lengthened, now keeps all its time when you or the client move it. " +
      "Booking someone new on a number you already have no longer renames that client. And Mark no-show can't " +
      "overwrite a client's own cancel or charge them for it.",
  },
  {
    id: "2026-10-10-typed-number-proves-nothing",
    date: "2026-10-10",
    kind: "fix",
    title: "A typed phone number no longer opens a client's profile",
    body:
      "A number typed on your booking page or waitlist no longer adds an email to that client, opens their profile " +
      "in the app, or earns their Gold or Silver waitlist place. The booking keeps what was typed. Add emails from " +
      "the client's profile; add tier clients to the waitlist yourself.",
  },
  {
    id: "2026-10-10-privacy-terms-updated",
    date: "2026-10-10",
    kind: "feature",
    title: "Updated Privacy Policy and Terms",
    body:
      "Our Privacy Policy and Terms now cover what has launched since June: paid plans, client payments through " +
      "your Stripe account, the ChairBack app, email and app notifications, Square, and AI tools you connect. " +
      "They take effect October 23.",
  },
  {
    id: "2026-10-10-no-show-after-completed",
    date: "2026-10-10",
    kind: "feature",
    title: "Mark a no-show after the visit shows completed",
    body:
      "A booking whose time passed counts as completed, even if nobody came. Open it, tap More, then Mark " +
      "no-show or Cancel visit, up to 7 days later. Its punch comes off, and nobody is told or charged. " +
      "A no-show keeps its deposit. A tipped or checked-out visit can't be changed.",
  },
  {
    id: "2026-10-09-remove-walk-in",
    date: "2026-10-09",
    kind: "feature",
    title: "Remove a walk-in you recorded by mistake",
    body:
      "Open the walk-in, tap More, then Remove walk-in. It comes off your schedule and out of your takings, and " +
      "nobody is told. A walk-in paid by card or tipped through ChairBack needs that refunded first. To fix one, " +
      "remove it and record it again.",
  },
  {
    id: "2026-10-09-repeat-change-acuity-still-confirming",
    date: "2026-10-09",
    kind: "fix",
    title: "Changing a long repeat no longer stalls on Acuity",
    body:
      "Edit this and future used to wait for Acuity on every date, and a long repeat could end in \"We couldn't " +
      "confirm that went through\". It now shows the result right away, marks any date Acuity is still confirming, " +
      "and checks again until each is confirmed or turned down.",
  },
  {
    id: "2026-10-09-text-and-group-moves-ask-first",
    date: "2026-10-09",
    kind: "fix",
    title: "Moves by text and group moves ask before a price changes",
    body:
      "Your text receptionist and the group booking page now move appointments the same way: add-ons and any price " +
      "you set stay put. If the menu price differs at the new time, the client is shown both figures and nothing " +
      "moves until they say yes.",
  },
  {
    id: "2026-10-09-server-hiccup-never-books-twice",
    date: "2026-10-09",
    kind: "fix",
    title: "A server hiccup never books or punches twice",
    body:
      "If ChairBack can't confirm a booking or a logged visit because of a server error, tapping again now finds " +
      "what the first tap saved instead of adding a second one. Change the details meanwhile and it tells you " +
      "what was saved.",
  },
  {
    id: "2026-10-08-moved-booking-keeps-its-price",
    date: "2026-10-08",
    kind: "fix",
    title: "A moved appointment keeps its price",
    body:
      "Moving an appointment used to reset it to the new day's menu price, dropping add-ons and any price you set. " +
      "Those now move with it. If only the menu price differs, the client sees both figures first, and the change " +
      "goes in the price history.",
  },
  {
    id: "2026-10-08-sheet-stays-after-edit",
    date: "2026-10-08",
    kind: "fix",
    title: "An appointment stays open after you change its time",
    body:
      "Moving an appointment to another hour used to close it the moment you saved, along with any note that Acuity " +
      "hadn't confirmed the new time yet. It now stays open on the new time, with that note, until you close it.",
  },
  {
    id: "2026-10-08-edit-repeat-this-and-future",
    date: "2026-10-08",
    kind: "feature",
    title: "Change a repeat from one date onward",
    body:
      "Open an appointment in a repeat, tap More, then Edit this and future to change the start time, service or " +
      "provider for it and every upcoming one. You see each date before anything changes. Prices stay as booked, " +
      "and finished, cancelled or one-off changed dates stay as they are.",
  },
  {
    id: "2026-10-08-book-again",
    date: "2026-10-08",
    kind: "feature",
    title: "Book a client's next visit from their appointment",
    body:
      "Open an appointment's Full details, tap More, then Book again. The client, service and provider carry over; " +
      "you pick the day and time. The appointment you started from is never changed, and a booking sent twice on " +
      "a weak connection is only made once.",
  },
  {
    id: "2026-10-08-swipe-days-month-view",
    date: "2026-10-08",
    kind: "feature",
    title: "Swipe between days on the calendar",
    body:
      "On the Month view, swipe left or right on the open day to move to the next or previous day, " +
      "just like the Day view. Swiping inside an open appointment no longer changes the day, and a refresh " +
      "keeps you on the day you were looking at.",
  },
  {
    id: "2026-10-08-one-visit-one-punch",
    date: "2026-10-08",
    kind: "fix",
    title: "Log visit can't punch the same visit twice",
    body:
      "Log visit now asks first when the client already has a visit that day (booked, synced or logged by hand), " +
      "so the same cut isn't punched twice. A tap sent twice, or retried after a dropped connection, logs once. " +
      "Rewards now shows when a promotion is adding punches to every visit.",
  },
  {
    id: "2026-10-08-booking-page-truth",
    date: "2026-10-08",
    kind: "fix",
    title: "Your booking page shows the exact price",
    body:
      "Deposits and prices with cents show as $12.50, not $13. Clients are promised a reminder text only when one " +
      "will be sent. Group booking works when you book less than a month out. In Acuity settings, Use this calendar " +
      "and Confirm save in one tap.",
  },
  {
    id: "2026-10-08-billing-and-settings-truth",
    date: "2026-10-08",
    kind: "fix",
    title: "Billing, payments and inbox say what really happened",
    body:
      "During a Premium AI trial, Billing now shows Keep it. Payment settings refuse an out-of-range deposit instead " +
      "of changing it. On a phone, Return in an inbox reply makes a new line instead of sending. Inbox and request " +
      "times show in your own time.",
  },
  {
    id: "2026-10-08-client-pages-truth",
    date: "2026-10-08",
    kind: "fix",
    title: "Client pages and the kiosk ask and say it right",
    body:
      "The walk-in kiosk's text consent box now starts unticked for every customer, and every step has Start over. " +
      "Client forms name a mistyped email, and leaving a waitlist says if it didn't go through. Android no longer " +
      "gets an Apple link.",
  },
  {
    id: "2026-10-08-services-tab-fixes",
    date: "2026-10-08",
    kind: "fix",
    title: "Services, specials and staff do what they say",
    body:
      "Editing a special now saves its Also bookable as choices, and a blank price is refused instead of saved as free. " +
      "Turning off a series or removing staff asks first. A hidden service's copy stays hidden, and an evening save " +
      "keeps today's holiday price.",
  },
  {
    id: "2026-10-08-sign-out-alerts-and-held-prices",
    date: "2026-10-08",
    kind: "fix",
    title: "Signing out stops your booking alerts",
    body:
      "Signing out now stops new booking and cancellation alerts on every phone you were signed in on, until you " +
      "sign in there again. A slot you hold for your members now shows them that slot's own price, like your " +
      "Saturday rate, before they book it.",
  },
  {
    id: "2026-10-08-home-clients-team-truth",
    date: "2026-10-08",
    kind: "fix",
    title: "Home, clients and team say what really happened",
    body:
      "Today no longer counts a lunch block as an appointment. Nudge now, Leave team and voiding rent say why when " +
      "they fail. Cancel on Edit profile throws the change away. Card pickers fit a phone, and promos show $12.50 off.",
  },
  {
    id: "2026-10-08-assistant-knows-whats-new",
    date: "2026-10-08",
    kind: "fix",
    title: "Ask the assistant about this week's changes",
    body:
      "The assistant now answers questions about Add at, repeats, Save anyway, Didn't finish booking, deposits on " +
      "moved bookings, saved cards, page designs and the app's Rewards tab. It no longer says a whole repeat can be " +
      "edited: change one date, or cancel the rest and set it up again.",
  },
  {
    id: "2026-10-08-checkout-tells-the-truth",
    date: "2026-10-08",
    kind: "fix",
    title: "Checkout never guesses whether a card was charged",
    body:
      "If checkout can't confirm a charge or refund, it now says so and tells you not to collect again, instead of " +
      "\"Nothing was charged\". Pressing Charge again shows the first result and never charges twice. A paid-in-full " +
      "booking no longer offers a $0.00 charge.",
  },
  {
    id: "2026-10-08-bell-back-button",
    date: "2026-10-08",
    kind: "fix",
    title: "A Back button here, and every update you missed",
    body:
      "On a phone this list filled the screen and there was no way to close it. A Back button now stays at the top " +
      "left while you scroll. This list also shows every update you haven't seen, not just the newest six.",
  },
  {
    id: "2026-10-08-hours-load-and-requests",
    date: "2026-10-08",
    kind: "fix",
    title: "Your hours are safe on a weak signal",
    body:
      "If your hours can't load, the sheet now says so with Try again, instead of showing every day off and letting a " +
      "save replace your real week. Save problems show above Save hours. With no booking link, your page's request " +
      "form now reaches you.",
  },
  {
    id: "2026-10-08-limits-hours-and-saves",
    date: "2026-10-08",
    kind: "fix",
    title: "Close at midnight, and saves that say when they fail",
    body:
      "Hours can now end at midnight. A service over 600 minutes or an add-on over 480 is named instead of " +
      "\"Couldn't add\". Quota, target and plan saves say when they fail, and switching a service quota from week " +
      "to month replaces it. Service groups no longer claim to set hours.",
  },
  {
    id: "2026-10-08-calendar-and-forms-truth",
    date: "2026-10-08",
    kind: "fix",
    title: "The calendar shows exactly what's open",
    body:
      "One barber's block-off no longer hides the other chairs, and the hours inside a long appointment no longer " +
      "offer a +. Cancel in Edit appointment throws the change away. A booking question you just added can be removed.",
  },
  {
    id: "2026-10-06-repeat-numbers-type",
    date: "2026-10-06",
    kind: "fix",
    title: "Type any number in a repeat",
    body:
      "In New appointment, the Every weeks and appointments total boxes now take the number you type. " +
      "Before, clearing a box jumped it to another number, so every 8 weeks was often the only choice. " +
      "A number outside the range is shown in red and is never swapped for another one.",
  },
  {
    id: "2026-10-06-repeats-every-visit",
    date: "2026-10-06",
    kind: "fix",
    title: "Repeats book every visit and skip your days off",
    body:
      "A repeat on your open times now books every visit you asked for, instead of stopping about 60 days out. " +
      "A Custom time repeat now skips the days you blocked off. Standing appointments booked online keep the " +
      "client's answers to your booking questions on every visit.",
  },
  {
    id: "2026-10-06-held-times-need-a-card",
    date: "2026-10-06",
    kind: "fix",
    title: "Waitlist and tier offers respect Require a card",
    body:
      "If you require a saved card to book, a waitlist offer or a time held for a tier could be booked without " +
      "one. Those times now stay on your booking page instead, where the card step runs. Prices set by day or " +
      "date now count too.",
  },
  {
    id: "2026-10-06-add-in-a-busy-hour",
    date: "2026-10-06",
    kind: "feature",
    title: "Add an appointment in the gap of a busy hour",
    body:
      "On your day, an hour that already has bookings now shows Add at, with the first open time in it - say " +
      "Add at 6:30 PM under a 6:20 booking. Tap it and New appointment opens on that time.",
  },
  {
    id: "2026-10-06-edit-move-tells-client",
    date: "2026-10-06",
    kind: "fix",
    title: "Moving a booking emails the client the new time",
    body:
      "If ChairBack already emailed a client about a booking, moving it in Edit now emails them the new time, " +
      "and their reminder goes out for the new time too. Bookings ChairBack never emailed about stay quiet. " +
      "The note you type in New appointment is now saved.",
  },
  {
    id: "2026-10-06-waitlist-frees-held-time",
    date: "2026-10-06",
    kind: "fix",
    title: "A waitlist time goes to the next person right away",
    body:
      "When someone leaves your waitlist, taps the new No thanks on an offer, or you remove them, the time " +
      "held for them now goes straight to the next person. Before, it stayed held for up to half an hour. " +
      "A hold also never runs past the start of the time it holds.",
  },
  {
    id: "2026-10-06-unfinished-compact",
    date: "2026-10-06",
    kind: "fix",
    title: "Didn't finish booking takes far less room",
    body:
      "Each person on the list is now one short row: who, the time they wanted, and whether it's still open. " +
      "Tap a row to see why they didn't finish and to text, call, book or dismiss them.",
  },
  {
    id: "2026-10-05-tip-ask-email",
    date: "2026-10-05",
    kind: "feature",
    title: "Clients get a Leave a tip email after a visit",
    body: "With Tips on, about an hour after a visit you finish (Done, checkout, or marked arrived) the client gets one email with a Leave a tip link. When they tip, they get a receipt and you get a push. A visit that only ended on the calendar is never asked.",
  },
  {
    id: "2026-10-05-unfinished-confirm-and-invite",
    date: "2026-10-05",
    kind: "feature",
    title: "Didn't finish booking now tells the client for you",
    body:
      "Book them now emails the client their confirmation (and pushes the app if they use it), so you don't " +
      "have to text everyone. When their time was taken, Email them to pick a new time sends one email with " +
      "your booking page.",
  },
  {
    id: "2026-10-05-book-without-card",
    date: "2026-10-05",
    kind: "fix",
    title: "Clients are booked even if they skip the card",
    body:
      "With Card on file, pressing Confirm now books the client and sends their confirmation. Saving a card comes " +
      "after and is optional, so nobody who skips it loses their time. Want card-or-nothing? Payments, Card on " +
      "file, Require a saved card to book.",
  },
  {
    id: "2026-10-05-online-tips",
    date: "2026-10-05",
    kind: "feature",
    title: "Clients can tip you online after a visit",
    body: "Turn on Tips in Payments. Once a visit is done, clients can leave 15, 20 or 25% or their own amount from their appointment page. Stripe's card fee comes out of each tip, as at any card reader. Each tip shows on the appointment, with a Refund tip button.",
  },
  {
    id: "2026-10-05-repeat-appointment",
    date: "2026-10-05",
    kind: "fix",
    title: "Repeat appointment, every 1 to 8 weeks",
    body: "Booking a client every few weeks? In New appointment, under Repeat, the option now reads Repeat appointment instead of Weekly. Pick it, set how many weeks apart, then how many times or until when. Repeating bookings show a Repeats tag on your calendar.",
  },
  {
    id: "2026-10-05-refund-kept-deposit",
    date: "2026-10-05",
    kind: "feature",
    title: "Give back a deposit you kept",
    body: "When a client cancels or doesn't show and you keep their deposit, you can still give it back. Open the appointment on your calendar and tap Refund under its payment. It goes back to the card or account they paid with. A cancelled booking no longer says money is still to collect.",
  },
  {
    id: "2026-10-04-nonrefundable-deposits",
    date: "2026-10-04",
    kind: "feature",
    title: "Make your deposit non-refundable",
    body:
      "If you take deposits, Payments now has Deposit refunds: keep the deposit when a client cancels, or let " +
      "your cancellation policy decide. Clients are told before they pay. If you cancel, they're refunded in full, " +
      "and bookings already made keep their terms.",
  },
  {
    id: "2026-10-04-move-deposit-bookings",
    date: "2026-10-04",
    kind: "fix",
    title: "Bookings with a deposit can be moved",
    body:
      "If you take deposits, clients can now move their booking from their link, and you can move it from your " +
      "calendar, to any time whose price still covers the deposit. The deposit stays with the booking and the rest " +
      "is paid at the shop. Before, every move was refused.",
  },
  {
    id: "2026-10-04-didnt-finish-booking",
    date: "2026-10-04",
    kind: "feature",
    title: "See who didn't finish booking",
    body:
      "Your Appointments page now shows clients who picked a time but didn't finish checking out, so they aren't " +
      "booked and may think they are. You'll see the time they wanted and if it's still open. Text or call them, " +
      "book them into it, or take them off the list.",
  },
  {
    id: "2026-10-04-card-step-no-cashapp",
    date: "2026-10-04",
    kind: "fix",
    title: "Clients save a card or Apple Pay to book",
    body:
      "If you keep a card on file, the card step now offers a card, Apple Pay or Link. Cash App is off that screen: " +
      "about 1 in 3 clients who picked it never got approved, so their time was released while they thought they " +
      "were booked.",
  },
  {
    id: "2026-10-02-app-not-booked-yet",
    date: "2026-10-02",
    kind: "fix",
    title: "The app tells clients a booking isn't finished",
    body:
      "If a client leaves before saving their card, the ChairBack app now says Not booked yet instead of Requested, " +
      "with the time it's held until. Its Reschedule button takes them back to save the card before the time is " +
      "released.",
  },
  {
    id: "2026-10-01-block-clients",
    date: "2026-10-01",
    kind: "feature",
    title: "Block a client from booking",
    body:
      "Open a client and tap Block from booking. They can't book, join your waitlist or move a booking online, " +
      "and they stop getting your rebook reminders and deals. Their booked appointments stay, and you can still book " +
      "them yourself.",
  },
  {
    id: "2026-10-01-edit-save-anyway",
    date: "2026-10-01",
    kind: "fix",
    title: "Change a booking's service at any time",
    body:
      "Changing a booking to another service - or another time - no longer dead-ends when it isn't one of the usual " +
      "openings clients get. Edit appointment tells you why and lets you Save anyway. It still can't overlap another " +
      "booking.",
  },
  {
    id: "2026-10-01-addons-say-why",
    date: "2026-10-01",
    kind: "fix",
    title: "Add-ons say why they won't fit",
    body:
      "When an add-on needs more time than is free after the time a client picked - say your next booking starts " +
      "right after - your booking page now tells them, and to pick another time, instead of just greying it out.",
  },
  {
    id: "2026-10-01-service-edits-save",
    date: "2026-10-01",
    kind: "fix",
    title: "Editing a service tells you if it didn't save",
    body:
      "If a change to a service can't be saved, Edit service now says why, right above Save, instead of seeming to " +
      "do nothing. And opening a service right after saving shows what you just saved, so saving again can't undo " +
      "it.",
  },
  {
    id: "2026-10-01-targeted-slots-booking-rules",
    date: "2026-10-01",
    kind: "fix",
    title: "Targeted slots follow your booking rules",
    body:
      "Your min notice and how far ahead clients can book now apply to targeted slots too, so nobody grabs one at " +
      "the last minute. They can still sit outside your regular hours, and you can still book a client into one " +
      "yourself from New appointment.",
  },
  {
    id: "2026-09-30-own-domain-stays",
    date: "2026-09-30",
    kind: "fix",
    title: "Your own domain keeps its name",
    body:
      "If you've connected your own domain, your page now opens right on it - your domain stays in the address bar " +
      "instead of switching to getchairback.com. Book still opens on ChairBack, so saved cards and Apple Pay keep " +
      "working.",
  },
  {
    id: "2026-09-30-rewards-in-the-app",
    date: "2026-09-30",
    kind: "feature",
    title: "Clients get their whole rewards in the app",
    body:
      "With the next ChairBack app update, a client's Rewards tab shows everything their rewards page does: the " +
      "countdown to rebook, their punch card, your deals and the rewards they've claimed. The Your rewards button " +
      "then comes off your page inside the app.",
  },
  {
    id: "2026-09-30-page-designs",
    date: "2026-09-30",
    kind: "feature",
    title: "Five new designs for your page",
    body:
      "Your page can now lead with your work. Under Your page, pick Photos first, Lookbook, The reel, Profile or " +
      "Fresh work. Tag each photo with its service and clients can book that exact look in one tap. Your page stays " +
      "Classic until you change it.",
  },
  {
    id: "2026-09-30-saved-cards",
    date: "2026-09-30",
    kind: "feature",
    title: "Clients can save their card for next time",
    body:
      "If your shop keeps a card on file, clients can tick \"Save this card\" when they book. Next time they pick a " +
      "time and book in one tap. The card shows on their client profile, and bookings you make for them carry it too.",
  },
  {
    id: "2026-09-30-confirm-books-once",
    date: "2026-09-30",
    kind: "fix",
    title: "Confirm books once, even on a double tap",
    body:
      "On your booking page, Confirm now says \"Booking…\" and stays off until the booking is done. A quick second " +
      "tap used to send a second request, which told your client their own time had just been taken.",
  },
  {
    id: "2026-09-30-booked-right-after-saving-card",
    date: "2026-09-30",
    kind: "fix",
    title: "Clients see \"Booked\" right after saving their card",
    body:
      "A client who saved their card could still see \"Requested\" on their appointment for a moment - and the " +
      "page didn't update. It now checks with the card processor as it opens, so a saved card always shows as booked.",
  },
  {
    id: "2026-09-30-unfinished-bookings-say-not-booked",
    date: "2026-09-30",
    kind: "fix",
    title: "Unfinished bookings now say \"Not booked yet\"",
    body:
      "When your shop takes a card to book, a client who leaves before saving it now sees \"Not booked yet\" " +
      "and can tap Finish booking to lock the time in - instead of thinking they're booked when they aren't.",
  },
  {
    id: "2026-09-30-square-appointments-import",
    date: "2026-09-30",
    kind: "fix",
    title: "Square appointments now come over in full",
    body:
      "Connecting Square now brings over your past visits and everything already booked ahead, and keeps syncing " +
      "every 30 minutes. The Square card on your Booking page shows how many came over and when it last synced.",
  },
  {
    id: "2026-09-30-returning-clients-remembered",
    date: "2026-09-30",
    kind: "feature",
    title: "Returning clients are remembered",
    body:
      "Your booking page now fills in a client's name, number and email from their last booking on the same phone, " +
      "with a \"Not you?\" button. A client who already agreed to your policies isn't asked again unless you change the wording.",
  },
  {
    id: "2026-09-30-imported-history-counts",
    date: "2026-09-30",
    kind: "fix",
    title: "Your imported visit history now counts",
    body:
      "Past appointments brought over from Acuity now count as completed visits, so each client's last visit, " +
      "visit rhythm and tier reflect their real history.",
  },
  {
    id: "2026-09-30-rebook-texts-skip-booked",
    date: "2026-09-30",
    kind: "fix",
    title: "Rebook texts skip clients who already booked",
    body:
      "The automatic \"time for a cut\" text no longer goes to a client who already has an appointment coming up, " +
      "and it stops for clients who have been gone a long time instead of repeating every few weeks.",
  },
  {
    id: "2026-09-29-book-any-time",
    date: "2026-09-29",
    kind: "feature",
    title: "Book any time you tap, at your own price",
    body:
      "Tap any time on your calendar, even outside your hours, to book a client there - and set a custom price " +
      "for it, like your after-hours rate.",
  },
  {
    id: "2026-09-29-hidden-services",
    date: "2026-09-29",
    kind: "feature",
    title: "Hide a service from your booking page",
    body:
      "Tap the eye on a service to keep it off your public booking page. You can still book it for clients yourself.",
  },
  {
    id: "2026-09-29-note-for-clients",
    date: "2026-09-29",
    kind: "feature",
    title: "A note for your clients",
    body:
      "Add a note - like \"Please arrive 10 minutes early\" - and your clients see it with their appointment after they book.",
  },
  {
    id: "2026-09-29-delete-resolved-conflicts",
    date: "2026-09-29",
    kind: "feature",
    title: "Clear out resolved conflicts",
    body: "Booking conflicts you have already resolved can now be deleted from the conflict list.",
  },
];

/**
 * The entries a barber has not seen yet.
 *
 * `seenId` is the newest entry they have seen. Everything above it in the list
 * is new. A marker that no longer matches an entry (one was removed) falls
 * back to its date. With no marker at all, only what shipped since the account
 * was created counts - a new shop is not greeted with a pile of history.
 */
export function unseenWhatsNew(
  seenId: string | null,
  accountCreatedAt: Date,
  entries: readonly WhatsNewEntry[] = WHATS_NEW,
): WhatsNewEntry[] {
  if (seenId) {
    const at = entries.findIndex((e) => e.id === seenId);
    if (at >= 0) return entries.slice(0, at);
    const seenDate = seenId.slice(0, 10);
    return entries.filter((e) => e.date > seenDate);
  }
  const joined = accountCreatedAt.toISOString().slice(0, 10);
  return entries.filter((e) => e.date >= joined);
}
