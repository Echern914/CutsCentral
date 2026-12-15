"use client";

import { useVocab } from "@/components/VocabProvider";
import { useMemo, useRef, useState, useTransition } from "react";
import {
  ACCENT_HEX_REGEX,
  DEFAULT_LAYOUT_STYLE,
  DEFAULT_PAGE_FONT,
  DEFAULT_SECTION_ORDER,
  LAYOUT_STYLES,
  LAYOUT_STYLE_KEYS,
  PAGE_FONTS,
  PAGE_FONT_KEYS,
  PAGE_TEMPLATES,
  PAGE_TEMPLATE_KEYS,
  PAGE_THEMES,
  REWARDS_SECTION_DEFAULT,
  REWARDS_SECTION_KEYS,
  REWARDS_WELCOME_MAX,
  SLUG_REGEX,
  pageDesignFor,
  type LayoutStyleKey,
  type PageFontKey,
  type PageSectionKey,
  type PageThemeKey,
  type RewardsSectionKey,
} from "@chairback/config/constants";
import { publicShopAddress } from "@chairback/config/shopAddress";
import { shareLinks } from "@chairback/config/bookingLinks";
import { Card, CardHeader } from "@/components/ui/Card";
import { FormError } from "@/components/ui/FormError";
import { useToast } from "@/components/ui/Toast";
import { cn } from "@/lib/cn";
import { useLeaveGuard } from "@/lib/useLeaveGuard";
import type { PageMenu, ShopPageSettings } from "./page";
import type { ShopPageData } from "@/app/s/[slug]/page";
import { savePageAction, type PageSettingsInput } from "./actions";

/** What Save page owns: every page field but the Live switch, which saves itself. */
type EditorFields = Omit<PageSettingsInput, "publicPageEnabled">;
import { GalleryEditor } from "./GalleryEditor";
import { ImageField } from "./ImageField";
import { SectionOrderEditor } from "./SectionOrderEditor";
import { RewardsSectionToggles } from "./RewardsSectionToggles";
import { LivePreview } from "./LivePreview";
import { PageLiveSwitch } from "./PageLiveSwitch";
import { SHOP_NAME_MAX, shopNameError } from "./shopName";

const field =
  "min-h-[44px] w-full rounded-xl border border-subtle-strong bg-charcoal-800 px-3 py-2 text-sm text-offwhite placeholder:text-muted outline-none focus:border-gold/50";
const labelCls = "text-xs text-muted";

// Fields with an inline error slot right under their input. A server rejection
// on any other field surfaces in the save bar, prefixed with a friendly label.
const INLINE_ERROR_FIELDS = new Set([
  "name",
  "slug",
  "accentColor",
  "instagramHandle",
  "googleReviewUrl",
  "bio",
  "hoursText",
  "notifyPhone",
  "rewardsWelcome",
]);

const FIELD_LABELS: Record<string, string> = {
  logoUrl: "Logo",
  heroImageUrl: "Hero banner",
  gallery: "Gallery",
  theme: "Theme",
  pageDesign: "Page design",
  fontKey: "Typography",
  layoutStyle: "Shape",
  sectionOrder: "Sections",
  pageShowsServices: "Services on your page",
  pageShowsDirections: "Directions button",
  pageOriginalLayout: "Page look",
  rewardsSections: "Rewards sections",
  publicPageEnabled: "Live toggle",
  takesRequests: "Requests toggle",
  waitlistEnabled: "Waitlist toggle",
  addressPrivate: "Address privacy",
};

export function PageEditor({
  settings,
  menu = { services: [], staff: [] },
  appBase,
  canEditName = true,
}: {
  settings: ShopPageSettings;
  /** The shop's services and team: photo tags, and the preview of the designs that show them. */
  menu?: PageMenu;
  appBase: string;
  /** False for a seat the API refuses shop settings from: the name shows read-only. */
  canEditName?: boolean;
}) {
  const vocab = useVocab();
  const { toast } = useToast();
  const [pending, startTransition] = useTransition();
  const [name, setName] = useState(settings.name);
  const [slug, setSlug] = useState(settings.slug ?? "");
  const [theme, setTheme] = useState<string>(settings.theme);
  // Every page is Studio now (ShopPageClient), so there is no picker. The stored
  // value still rides along in a save, unchanged, because the API requires it.
  const pageDesign = pageDesignFor(settings.pageDesign);
  const [bio, setBio] = useState(settings.bio ?? "");
  const [logoUrl, setLogoUrl] = useState(settings.logoUrl ?? "");
  const [accentColor, setAccentColor] = useState(settings.accentColor ?? "");
  const [heroImageUrl, setHeroImageUrl] = useState(settings.heroImageUrl ?? "");
  const [instagramHandle, setInstagramHandle] = useState(settings.instagramHandle ?? "");
  const [googleReviewUrl, setGoogleReviewUrl] = useState(settings.googleReviewUrl ?? "");
  const [hoursText, setHoursText] = useState(settings.hoursText ?? "");
  const [addressStreet, setAddressStreet] = useState(settings.addressStreet ?? "");
  const [addressCity, setAddressCity] = useState(settings.addressCity ?? "");
  const [addressRegion, setAddressRegion] = useState(settings.addressRegion ?? "");
  const [addressPostal, setAddressPostal] = useState(settings.addressPostal ?? "");
  const [addressPrivate, setAddressPrivate] = useState(settings.addressPrivate ?? false);
  const [gallery, setGallery] = useState(settings.gallery ?? []);
  const [fontKey, setFontKey] = useState<PageFontKey>(
    (settings.fontKey as PageFontKey) in PAGE_FONTS ? (settings.fontKey as PageFontKey) : DEFAULT_PAGE_FONT,
  );
  const [layoutStyle, setLayoutStyle] = useState<LayoutStyleKey>(
    (settings.layoutStyle as LayoutStyleKey) in LAYOUT_STYLES
      ? (settings.layoutStyle as LayoutStyleKey)
      : DEFAULT_LAYOUT_STYLE,
  );
  const [sectionOrder, setSectionOrder] = useState<PageSectionKey[]>(
    settings.sectionOrder?.length ? (settings.sectionOrder as PageSectionKey[]) : DEFAULT_SECTION_ORDER,
  );
  // Absent on an older payload: the menu shows, as it always did.
  const [pageShowsServices, setPageShowsServices] = useState(settings.pageShowsServices !== false);
  // Off unless the barber turned it on (an older payload: off).
  const [pageShowsDirections, setPageShowsDirections] = useState(settings.pageShowsDirections === true);
  // The new page unless the barber picked the original look (older payload: new).
  const [pageOriginalLayout, setPageOriginalLayout] = useState(settings.pageOriginalLayout === true);
  const [rewardsWelcome, setRewardsWelcome] = useState(settings.rewardsWelcome ?? "");
  const [rewardsSections, setRewardsSections] = useState<RewardsSectionKey[]>(
    settings.rewardsSections?.length
      ? (settings.rewardsSections.filter((k) =>
          REWARDS_SECTION_KEYS.includes(k as RewardsSectionKey),
        ) as RewardsSectionKey[])
      : REWARDS_SECTION_DEFAULT,
  );
  const [takesRequests, setTakesRequests] = useState(settings.takesRequests);
  const [waitlistEnabled, setWaitlistEnabled] = useState(settings.waitlistEnabled);
  const [notifyPhone, setNotifyPhone] = useState(settings.notifyPhone ?? "");
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [savedOnce, setSavedOnce] = useState(false);
  const [showPreviewMobile, setShowPreviewMobile] = useState(false);

  const pageUrl = `${appBase}/s/${slug || "your-shop"}`;
  // The SAVED link, for the name hint: renaming never moves it (the API only
  // mints a slug when a shop is created), so it is the one in clients' hands.
  const own = shareLinks({ slug: settings.slug, shareDomain: settings.shareDomain, shareSubdomain: settings.shareSubdomain }, appBase);
  const onShopHost = own.onOwnDomain || own.onSubdomain;
  const savedPageUrl = onShopHost ? own.page : settings.slug ? `${appBase}/s/${settings.slug}` : null;
  // The link to HAND OUT: the shop's own domain when it has a working one,
  // else its `handle.getchairback.com` subdomain once that is live.
  // `pageUrl` stays the getchairback.com address - it is what Open previews,
  // and the owner's session only exists there.
  const publicUrl = onShopHost && own.page ? own.page : pageUrl;
  const nameError = shopNameError(name) ?? fieldErrors.name;
  const activeTheme = PAGE_THEMES[(theme as PageThemeKey) in PAGE_THEMES ? (theme as PageThemeKey) : "classic"];
  // Client-side mirrors of the API's validation (same shared regexes), so a bad
  // value blocks Save with a specific message instead of a mystery rejection.
  // Validate the TRIMMED accent: save() sends the trimmed value, so a pasted
  // trailing space must never gate Save on a hex the API would accept.
  const accentTrimmed = accentColor.trim();
  const validHex = ACCENT_HEX_REGEX.test(accentTrimmed);
  const previewAccent = validHex ? accentTrimmed : activeTheme.accent;
  const slugValid = SLUG_REGEX.test(slug.trim().toLowerCase());
  const slugError =
    slug.trim() && !slugValid
      ? "Letters, numbers, and dashes — start and end with a letter or number (3–40 characters)."
      : fieldErrors.slug;
  const accentError =
    accentTrimmed && !validHex
      ? "Finish the hex — 6 digits, like #D4AF37."
      : fieldErrors.accentColor;
  const leftoverErrors = Object.entries(fieldErrors).filter(
    ([key]) => !INLINE_ERROR_FIELDS.has(key),
  );

  // ----- Dirty tracking + diff-save (the #142/#143 editor pattern) -----
  // This was the app's biggest silent data-loss surface: no dirty guard of any
  // kind (a sticky-nav tap threw away a whole page's worth of edits with no
  // prompt) AND every save PATCHed all 18 fields from state seeded at page
  // load (a stale tab reverted edits made anywhere else - hero, gallery,
  // toggles - the #142 clobber class).
  //
  // The full payload, exactly as a save would send it. Never the Live switch:
  // that saves itself, so Save page can never re-send (or undo) it.
  const payload: EditorFields = {
    name: name.trim(),
    slug: slug.trim().toLowerCase(),
    theme,
    pageDesign,
    bio: bio.trim(),
    logoUrl: logoUrl.trim(),
    accentColor: accentTrimmed,
    heroImageUrl: heroImageUrl.trim(),
    instagramHandle: instagramHandle.trim(),
    googleReviewUrl: googleReviewUrl.trim(),
    hoursText: hoursText.trim(),
    addressStreet: addressStreet.trim(),
    addressCity: addressCity.trim(),
    addressRegion: addressRegion.trim(),
    addressPostal: addressPostal.trim(),
    addressPrivate,
    gallery: gallery.map((g) => ({
      url: g.url,
      ...(g.caption?.trim() ? { caption: g.caption.trim() } : {}),
      ...(g.serviceId ? { serviceId: g.serviceId } : {}),
      ...(g.staffId ? { staffId: g.staffId } : {}),
    })),
    fontKey,
    layoutStyle,
    sectionOrder,
    pageShowsServices,
    pageShowsDirections,
    pageOriginalLayout,
    rewardsWelcome: rewardsWelcome.trim(),
    rewardsSections,
    takesRequests,
    waitlistEnabled,
    notifyPhone: notifyPhone.trim(),
  };
  // Saved baseline: the form's mount state, replaced ONLY on a confirmed save.
  // Dirty + diff compare against this - never against props, which lag the
  // server for seconds after a save.
  const baselineRef = useRef<EditorFields | null>(null);
  if (baselineRef.current === null) baselineRef.current = payload;
  const changedKeys = (Object.keys(payload) as (keyof EditorFields)[]).filter(
    (k) => JSON.stringify(payload[k]) !== JSON.stringify(baselineRef.current?.[k]),
  );
  const dirty = changedKeys.length > 0;
  useLeaveGuard(dirty && !pending, "You have unsaved page edits. Leave and lose them?");

  // The menu and team as the PUBLIC page will see them - the same rule as the
  // API's page payload: a shop that books here, active and not hidden services,
  // people still on the team; a photo's tags only while they name one of those.
  const publicMenu = useMemo(() => {
    const booksHere = settings.bookingMode === "native";
    const services = booksHere
      ? menu.services
          .filter((s) => s.active && s.visibility !== "hidden")
          .map(({ id, name, description, imageUrl, durationMin, price }) => ({
            id,
            name,
            description,
            imageUrl,
            durationMin,
            price,
          }))
      : [];
    const staff = booksHere
      ? menu.staff.filter((s) => s.active).map(({ id, name, imageUrl }) => ({ id, name, imageUrl }))
      : [];
    return { services, staff };
  }, [menu, settings.bookingMode]);

  // Map the in-progress editor state onto the public ShopPageData shape so the
  // live preview renders EXACTLY what clients will see (same component).
  const previewData: ShopPageData = useMemo(
    () => ({
      // What the barber is typing, so the preview's heading changes with it.
      name: name.trim() || settings.name,
      slug: slug || "your-shop",
      bio: bio.trim() || null,
      industry: settings.industry,
      serviceNoun: settings.serviceNoun,
      theme,
      services: publicMenu.services,
      staff: publicMenu.staff,
      logoUrl: logoUrl.trim() || null,
      heroImageUrl: heroImageUrl.trim() || null,
      accentColor: validHex ? accentTrimmed : null,
      instagramHandle: instagramHandle.trim().replace(/^@/, "") || null,
      googleReviewUrl: googleReviewUrl.trim() || null,
      hoursText: hoursText.trim() || null,
      // Through the same rule the public payload uses, so a private address
      // is private in the preview too.
      ...publicShopAddress({
        addressStreet: addressStreet.trim() || null,
        addressCity: addressCity.trim() || null,
        addressRegion: addressRegion.trim() || null,
        addressPostal: addressPostal.trim() || null,
        addressPrivate,
      }),
      gallery: gallery.map(({ serviceId, staffId, ...photo }) => ({
        ...photo,
        ...(serviceId && publicMenu.services.some((s) => s.id === serviceId) ? { serviceId } : {}),
        ...(staffId && publicMenu.staff.some((s) => s.id === staffId) ? { staffId } : {}),
      })),
      fontKey,
      layoutStyle,
      sectionOrder,
      showServices: pageShowsServices,
      showDirections: pageShowsDirections,
      originalLayout: pageOriginalLayout,
      bookingUrl: settings.bookingUrl,
      bookingMode: settings.bookingMode,
      takesRequests,
      waitlistEnabled,
      punchesPerVisit: settings.punchesPerVisit,
      // Rewards/promotions aren't edited here; the preview shows the page chrome.
      // (They render live on the real page.) Empty keeps the preview honest about
      // what's editable on THIS screen.
      rewards: [],
      promotions: [],
      // Empty here so the Reviews section renders its labeled EXAMPLE block in the
      // preview (preview + no real reviews -> examples), showing how it will look.
      reviews: [],
      reviewSummary: { count: 0, avgRating: null },
    }),
    [
      name,
      settings.name,
      settings.industry,
      settings.serviceNoun,
      settings.bookingUrl,
      settings.punchesPerVisit,
      slug,
      bio,
      theme,
      publicMenu,
      logoUrl,
      heroImageUrl,
      accentColor,
      validHex,
      instagramHandle,
      googleReviewUrl,
      hoursText,
      addressStreet,
      addressCity,
      addressRegion,
      addressPostal,
      addressPrivate,
      gallery,
      fontKey,
      layoutStyle,
      sectionOrder,
      pageShowsServices,
      pageShowsDirections,
      pageOriginalLayout,
      takesRequests,
      waitlistEnabled,
    ],
  );

  function save() {
    setError(null);
    setFieldErrors({});
    // Diff-save: PATCH only the fields that changed since the last confirmed
    // save. An untouched field can never clobber an edit made from another
    // tab/device between this page's load and now.
    const diff: Partial<EditorFields> = {};
    for (const k of changedKeys) (diff as Record<string, unknown>)[k] = payload[k];
    const snapshot = payload;
    startTransition(async () => {
      const r = await savePageAction(diff);
      if (r.ok) {
        // The baseline advances ONLY on confirmed success - a failed save
        // keeps the form dirty so the draft stays guarded.
        baselineRef.current = snapshot;
        toast("Your page is saved", "success");
        setSavedOnce(true);
      } else {
        const fe = r.fieldErrors ?? {};
        setFieldErrors(fe);
        setError(
          r.error ??
            (Object.keys(fe).length > 0
              ? "Fix the highlighted fields and save again."
              : "Could not save"),
        );
      }
    });
  }

  function copyUrl() {
    navigator.clipboard
      ?.writeText(publicUrl)
      .then(() => toast("Page link copied", "success"))
      .catch(() => toast("Couldn't copy link", "error"));
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_400px]">
      {/* ---------------- Controls ----------------
          min-w-0: the page link below is one unbroken line. Without it a long
          link widens this whole column past a phone screen, and the page
          scrolls sideways. */}
      <div className="flex min-w-0 flex-col gap-6" data-testid="page-controls">
        {/* Shop name: the heading of both public pages. It lived only in the
            Settings card at the bottom of the Overview, inside the texting
            settings, where barbers never found it. The Settings card keeps its
            field too; both write the same column. */}
        <Card className="flex flex-col gap-2 px-5 py-4">
          {canEditName ? (
            <label className={labelCls}>
              Shop name
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Your shop's name"
                aria-invalid={nameError ? true : undefined}
                aria-describedby={nameError ? "err-shop-name hint-shop-name" : "hint-shop-name"}
                className={`mt-1 ${field} text-base`}
              />
            </label>
          ) : (
            <div>
              <p className={labelCls}>Shop name</p>
              <p className="mt-1 text-base text-offwhite">{settings.name}</p>
              <p className="mt-1 text-xs text-muted">Ask the shop owner to change it.</p>
            </div>
          )}
          <FormError id="err-shop-name">{canEditName ? nameError : null}</FormError>
          <p id="hint-shop-name" className="text-xs text-muted">
            Shown at the top of your booking page and shop page.
            {savedPageUrl && (
              <>
                {" "}
                Your link (<span className="font-mono text-offwhite">{savedPageUrl}</span>) stays the same.
              </>
            )}
          </p>
          {canEditName && name.trim().length > SHOP_NAME_MAX - 20 && (
            <p className="text-[11px] text-muted/80">
              {name.trim().length}/{SHOP_NAME_MAX}
            </p>
          )}
        </Card>

        {/* Live link */}
        <Card className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
          <div className="min-w-0">
            <p className="text-[10px] uppercase tracking-wide text-muted">Your public link</p>
            <p className="truncate font-mono text-sm text-offwhite" data-testid="public-link">
              {publicUrl}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={copyUrl}
              className="rounded-md border border-subtle px-4 py-2 text-xs text-muted transition-colors duration-150 ease-out hover:bg-charcoal-700"
            >
              Copy
            </button>
            <a
              href={`${pageUrl}?from=dashboard`}
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-md border border-gold/50 px-4 py-2 text-xs font-medium text-gold transition-colors duration-150 ease-out hover:bg-gold/10"
            >
              Open
            </a>
          </div>
          {/* Saves by itself, the moment it flips: it used to be a "Live" pill
              that read like a badge and waited for Save at the very bottom. */}
          <div className="w-full border-t border-subtle pt-3">
            <PageLiveSwitch
              initialEnabled={settings.publicPageEnabled}
              booksHere={settings.bookingMode === "native"}
              locked={settings.studentStatus === "enrolled"}
            />
          </div>
        </Card>

        {/* Look & feel */}
        <Card className="overflow-hidden">
          <CardHeader title="Look & feel" subtitle="Pick a vibe, then make it yours." />
          <div className="flex flex-col gap-6 px-5 py-5">
            {/* Theme swatches */}
            <div>
              <p className={`mb-2 ${labelCls}`}>Theme</p>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {(Object.keys(PAGE_THEMES) as PageThemeKey[]).map((key) => {
                  const t = PAGE_THEMES[key];
                  const active = theme === key;
                  return (
                    <button
                      key={key}
                      onClick={() => setTheme(key)}
                      className={cn(
                        "rounded-2xl border p-3 text-left transition-[border-color,box-shadow] duration-150 ease-out",
                        active ? "border-gold/60" : "border-subtle hover:border-subtle-strong",
                      )}
                      style={{ backgroundColor: t.bg }}
                    >
                      <div className="flex items-center gap-1.5">
                        <span className="h-4 w-4 rounded-full" style={{ backgroundColor: t.accent }} aria-hidden />
                        <span
                          className="h-4 w-8 rounded-full"
                          style={{ backgroundColor: t.surface, border: `1px solid ${t.border}` }}
                          aria-hidden
                        />
                      </div>
                      <p className="mt-2 text-xs font-medium" style={{ color: t.text }}>
                        {t.label}
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Font pairing */}
            <div>
              <p className={`mb-2 ${labelCls}`}>Typography</p>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {PAGE_FONT_KEYS.map((key) => {
                  const f = PAGE_FONTS[key];
                  const active = fontKey === key;
                  return (
                    <button
                      key={key}
                      onClick={() => setFontKey(key)}
                      className={cn(
                        "rounded-xl border p-3 text-left transition-colors duration-150 ease-out",
                        active ? "border-gold/60 bg-gold/5" : "border-subtle hover:border-subtle-strong",
                      )}
                    >
                      <p className="text-base leading-tight text-offwhite" style={{ fontFamily: `var(${f.displayVar})` }}>
                        Aa
                      </p>
                      <p className="mt-1 text-xs font-medium text-offwhite">{f.label}</p>
                      <p className="text-[10px] text-muted">{f.hint}</p>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Layout / shape + accent color */}
            <div className="grid gap-5 sm:grid-cols-2">
              <div>
                <p className={`mb-2 ${labelCls}`}>Shape</p>
                <div className="flex gap-2">
                  {LAYOUT_STYLE_KEYS.map((key) => {
                    const l = LAYOUT_STYLES[key];
                    const active = layoutStyle === key;
                    return (
                      <button
                        key={key}
                        onClick={() => setLayoutStyle(key)}
                        className={cn(
                          "flex flex-1 flex-col items-center gap-2 rounded-xl border p-3 transition-colors duration-150 ease-out",
                          active ? "border-gold/60 bg-gold/5" : "border-subtle hover:border-subtle-strong",
                        )}
                      >
                        <span
                          className="h-7 w-7 border-2 border-offwhite/70"
                          style={{ borderRadius: l.buttonRadius === "9999px" ? "9999px" : l.radius }}
                          aria-hidden
                        />
                        <span className="text-[11px] text-offwhite">{l.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <label className={labelCls}>
                Accent color
                <span className="mt-2 flex items-center gap-2">
                  <input
                    type="color"
                    value={previewAccent}
                    onChange={(e) => setAccentColor(e.target.value.toUpperCase())}
                    className="h-9 w-10 shrink-0 cursor-pointer rounded-lg border border-subtle bg-transparent p-0.5"
                    aria-label="Pick accent color"
                  />
                  <input
                    value={accentColor}
                    onChange={(e) => setAccentColor(e.target.value)}
                    placeholder={activeTheme.accent}
                    aria-invalid={accentError ? true : undefined}
                    aria-describedby={accentError ? "err-accent" : undefined}
                    className={`${field} font-mono`}
                  />
                  {accentColor && (
                    <button
                      type="button"
                      onClick={() => setAccentColor("")}
                      className="shrink-0 text-[11px] text-muted transition-colors duration-150 ease-out hover:text-offwhite"
                    >
                      Reset
                    </button>
                  )}
                </span>
                <FormError id="err-accent" className="mt-1">
                  {accentError}
                </FormError>
                <span className="mt-1 block text-[11px] text-muted/80">Overrides the theme&apos;s accent.</span>
              </label>
            </div>

            {/* Logo + hero (uploads) */}
            <div className="grid gap-5 sm:grid-cols-[auto_minmax(0,1fr)]">
              <ImageField
                label="Logo"
                kind="logo"
                aspect="square"
                value={logoUrl}
                onChange={setLogoUrl}
                hint="Square works best. Shows on your page and the rewards page."
              />
              <ImageField
                label="Hero banner"
                kind="hero"
                aspect="video"
                value={heroImageUrl}
                onChange={setHeroImageUrl}
                hint="A wide shot of your shop or work."
              />
            </div>

            <label className={labelCls}>
              Page handle (the /s/… part of your link)
              <input
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
                placeholder="your-shop-name"
                maxLength={40}
                aria-invalid={slugError ? true : undefined}
                aria-describedby={slugError ? "err-slug" : undefined}
                className={`mt-1 ${field} font-mono`}
              />
              <FormError id="err-slug" className="mt-1">
                {slugError}
              </FormError>
            </label>
          </div>
        </Card>

        {/* About */}
        <Card className="overflow-hidden">
          <CardHeader title="About" subtitle="What clients see on your page." />
          <div className="flex flex-col gap-5 px-5 py-5">
            <label className={labelCls}>
              Short bio
              <textarea
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                rows={2}
                maxLength={500}
                placeholder="What makes your place worth booking. Neighborhood, style, what you are known for."
                aria-invalid={fieldErrors.bio ? true : undefined}
                aria-describedby={fieldErrors.bio ? "err-bio" : undefined}
                className={`mt-1 ${field} resize-none`}
              />
              <FormError id="err-bio" className="mt-1">
                {fieldErrors.bio}
              </FormError>
            </label>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className={labelCls}>
                Instagram handle
                <input
                  value={instagramHandle}
                  onChange={(e) => setInstagramHandle(e.target.value)}
                  placeholder="@drickscuts"
                  maxLength={31}
                  aria-invalid={fieldErrors.instagramHandle ? true : undefined}
                  aria-describedby={fieldErrors.instagramHandle ? "err-instagram" : undefined}
                  className={`mt-1 ${field}`}
                />
                <FormError id="err-instagram" className="mt-1">
                  {fieldErrors.instagramHandle}
                </FormError>
              </label>
              <label className={labelCls}>
                Google review link
                <input
                  value={googleReviewUrl}
                  onChange={(e) => setGoogleReviewUrl(e.target.value)}
                  placeholder="https://g.page/r/…/review"
                  maxLength={500}
                  inputMode="url"
                  aria-invalid={fieldErrors.googleReviewUrl ? true : undefined}
                  aria-describedby="hint-google-review"
                  className={`mt-1 ${field}`}
                />
                <p id="hint-google-review" className="mt-1 text-xs text-muted">
                  From your Google Business Profile → Ask for reviews. After
                  someone reviews you here, they get a one-tap “Post it on
                  Google” button.
                </p>
                <FormError id="err-google-review" className="mt-1">
                  {fieldErrors.googleReviewUrl}
                </FormError>
              </label>
              <label className={labelCls}>
                Hours (free text, line breaks kept)
                <textarea
                  value={hoursText}
                  onChange={(e) => setHoursText(e.target.value)}
                  rows={3}
                  maxLength={400}
                  placeholder={"Tue-Fri 9-6\nSat 8-3\nClosed Sun-Mon"}
                  aria-invalid={fieldErrors.hoursText ? true : undefined}
                  aria-describedby={fieldErrors.hoursText ? "err-hours" : undefined}
                  className={`mt-1 ${field} resize-none`}
                />
                <FormError id="err-hours" className="mt-1">
                  {fieldErrors.hoursText}
                </FormError>
              </label>
            </div>
            {/* Street address: printed on every booked client's confirmation,
                reminder and calendar entry, and emitted as LocalBusiness
                structured data - it's what makes the shop findable for
                "barber near me" searches. Private = the page and Google get
                the city and state only (publicShopAddress). All optional. */}
            <div>
              <span className={labelCls}>Address</span>
              <p className="mt-0.5 text-[11px] text-muted/80">
                Goes on every booking confirmation, reminder and calendar entry,
                and helps people nearby find you on Google.
              </p>
              <div className="mt-2 grid gap-3 sm:grid-cols-2">
                <label className={labelCls}>
                  <span className="sr-only">Street address</span>
                  <input
                    value={addressStreet}
                    onChange={(e) => setAddressStreet(e.target.value)}
                    placeholder="Street — 123 Main St"
                    maxLength={200}
                    className={field}
                  />
                </label>
                <label className={labelCls}>
                  <span className="sr-only">City</span>
                  <input
                    value={addressCity}
                    onChange={(e) => setAddressCity(e.target.value)}
                    placeholder="City — Wilmington"
                    maxLength={120}
                    className={field}
                  />
                </label>
                <label className={labelCls}>
                  <span className="sr-only">State</span>
                  <input
                    value={addressRegion}
                    onChange={(e) => setAddressRegion(e.target.value)}
                    placeholder="State — DE"
                    maxLength={60}
                    className={field}
                  />
                </label>
                <label className={labelCls}>
                  <span className="sr-only">ZIP code</span>
                  <input
                    value={addressPostal}
                    onChange={(e) => setAddressPostal(e.target.value)}
                    placeholder="ZIP — 19801"
                    maxLength={20}
                    className={field}
                  />
                </label>
              </div>
              {/* Visibility, never deletion: the street stays saved and still
                  reaches everyone who books. */}
              <div className="mt-3 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm text-offwhite">Keep my street address private</p>
                  <p className="mt-0.5 text-xs text-muted">
                    Clients still get the full address in their booking
                    confirmation. Your public page and search engines like
                    Google only get your city and state.
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={addressPrivate}
                  aria-label="Keep my street address private"
                  onClick={() => setAddressPrivate((v) => !v)}
                  className={cn(
                    "shrink-0 rounded-md px-4 py-2 text-xs font-medium transition-colors duration-150 ease-out",
                    addressPrivate
                      ? "bg-emerald-soft/15 text-emerald-soft"
                      : "border border-subtle text-muted hover:bg-charcoal-700",
                  )}
                >
                  {addressPrivate ? "On" : "Off"}
                </button>
              </div>
              <div className="mt-3 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm text-offwhite">Directions button on my page</p>
                  <p className="mt-0.5 text-xs text-muted">
                    {!pageShowsDirections
                      ? "Off: your page has no Directions button."
                      : pageOriginalLayout
                        ? "The original page look has no Directions button. Switch to the new look to show it."
                      : !addressStreet.trim()
                        ? "Add your street address above, or the button stays hidden."
                        : addressPrivate
                          ? "Hidden while your street address is private."
                          : "Opens your street address in the client's maps app."}
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={pageShowsDirections}
                  aria-label="Directions button on my page"
                  onClick={() => setPageShowsDirections((v) => !v)}
                  className={cn(
                    "shrink-0 rounded-md px-4 py-2 text-xs font-medium transition-colors duration-150 ease-out",
                    pageShowsDirections
                      ? "bg-emerald-soft/15 text-emerald-soft"
                      : "border border-subtle text-muted hover:bg-charcoal-700",
                  )}
                >
                  {pageShowsDirections ? "On" : "Off"}
                </button>
              </div>
            </div>
          </div>
        </Card>

        {/* Gallery */}
        <Card className="overflow-hidden">
          <CardHeader
            title="Photo gallery"
            subtitle="Upload your best work. Drag to reorder, add a caption, and say which service each photo shows so clients can book it."
          />
          <div className="px-5 py-5">
            <GalleryEditor
              items={gallery}
              onChange={setGallery}
              services={menu.services.filter((s) => s.active)}
              staff={menu.staff.filter((s) => s.active)}
            />
          </div>
        </Card>

        {/* Sections */}
        <Card className="overflow-hidden">
          <CardHeader title="Sections" subtitle="Show, hide, and reorder what's on your page." />
          <div className="flex flex-col gap-5 px-5 py-5">
            {/* Layout templates: a one-tap starting point. Applying one just
                seeds the order below - the barber can still drag/toggle after,
                and nothing saves until they hit Save. */}
            <div>
              <span className={labelCls}>Start from a template</span>
              <div className="mt-1.5 flex flex-wrap gap-2">
                {PAGE_TEMPLATE_KEYS.map((key) => {
                  const tpl = PAGE_TEMPLATES[key];
                  // Highlight the template whose order currently matches exactly.
                  const active =
                    sectionOrder.length === tpl.sectionOrder.length &&
                    sectionOrder.every((k, i) => k === tpl.sectionOrder[i]);
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setSectionOrder([...tpl.sectionOrder])}
                      title={tpl.hint}
                      className={cn(
                        "rounded-md border px-3 py-1.5 text-xs transition-colors",
                        active
                          ? "border-gold/60 bg-gold/10 text-gold"
                          : "border-subtle text-muted hover:text-offwhite",
                      )}
                    >
                      {tpl.label}
                    </button>
                  );
                })}
              </div>
              <p className="mt-1.5 text-[11px] text-muted">
                Applies instantly to the order below — drag to fine-tune, then Save.
              </p>
              <p className="mt-1.5 text-[11px] text-muted">
                Your newest photos show as Recent work near the top of your page, so these sections follow below them.
              </p>
            </div>
            <div className="border-b border-subtle pb-5">
              <p className="text-sm text-offwhite">Page look</p>
              <p className="mt-0.5 text-xs text-muted">
                {pageOriginalLayout
                  ? "Original: your name, a big Book button, then your sections. Clients pick a service when they book."
                  : "New: the redesigned page, with your recent photos and your services list."}
              </p>
              <div role="radiogroup" aria-label="Page look" className="mt-2 grid grid-cols-2 gap-2">
                {([
                  { original: false, label: "New" },
                  { original: true, label: "Original" },
                ] as const).map((opt) => {
                  const active = pageOriginalLayout === opt.original;
                  return (
                    <button
                      key={opt.label}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => setPageOriginalLayout(opt.original)}
                      className={cn(
                        "min-h-11 rounded-md px-4 py-2 text-sm font-medium transition-colors duration-150 ease-out",
                        active
                          ? "bg-emerald-soft/15 text-emerald-soft"
                          : "border border-subtle text-muted hover:bg-charcoal-700",
                      )}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
            {/* The services list is part of the NEW look; the original never had one. */}
            {!pageOriginalLayout && (
            <div className="flex items-center justify-between gap-3 border-b border-subtle pb-5">
              <div className="min-w-0">
                <p className="text-sm text-offwhite">Services</p>
                <p className="mt-0.5 text-xs text-muted">
                  {pageShowsServices
                    ? "Your services and prices are listed on your page, each one tappable to book."
                    : "Off: your page shows a big Book button under your name instead. Clients still pick a service when they book."}
                </p>
              </div>
              <button
                type="button"
                aria-pressed={pageShowsServices}
                onClick={() => setPageShowsServices((v) => !v)}
                className={cn(
                  "shrink-0 rounded-md px-4 py-2 text-xs font-medium transition-colors duration-150 ease-out",
                  pageShowsServices
                    ? "bg-emerald-soft/15 text-emerald-soft"
                    : "border border-subtle text-muted hover:bg-charcoal-700",
                )}
              >
                {pageShowsServices ? "Shown" : "Hidden"}
              </button>
            </div>
            )}
            <SectionOrderEditor value={sectionOrder} onChange={setSectionOrder} />
          </div>
        </Card>

        {/* Client rewards page (/r/...) - the loyalty page each client sees. It
            already inherits the theme/font/shape above; this tailors what it says
            and shows. */}
        <Card className="overflow-hidden">
          <CardHeader
            title="Client rewards page"
            subtitle="The loyalty page your clients open from their text link. It matches the look you set above."
          />
          <div className="flex flex-col gap-6 px-5 py-5">
            <label className={labelCls}>
              Welcome message (optional)
              <textarea
                value={rewardsWelcome}
                onChange={(e) => setRewardsWelcome(e.target.value)}
                rows={2}
                maxLength={REWARDS_WELCOME_MAX}
                placeholder={`Thanks for being a regular — see you in the ${vocab.stationNoun} soon!`}
                aria-invalid={fieldErrors.rewardsWelcome ? true : undefined}
                aria-describedby={fieldErrors.rewardsWelcome ? "err-rewards-welcome" : undefined}
                className={`mt-1 ${field} resize-none`}
              />
              <FormError id="err-rewards-welcome" className="mt-1">
                {fieldErrors.rewardsWelcome}
              </FormError>
              <span className="mt-1 block text-[11px] text-muted/80">
                Shown at the top of the page, under their name. {rewardsWelcome.length}/
                {REWARDS_WELCOME_MAX}
              </span>
            </label>
            <div>
              <p className={`mb-2 ${labelCls}`}>Show these sections</p>
              <RewardsSectionToggles value={rewardsSections} onChange={setRewardsSections} />
              <p className="mt-2 text-[11px] text-muted/80">
                The punch balance and the text-opt-in card always show. Keep at
                least one section on.
              </p>
            </div>
          </div>
        </Card>

        {/* Appointment requests */}
        <Card className="overflow-hidden">
          <CardHeader
            title="Appointment requests"
            subtitle="No online booking? Let clients request a time right from your page."
          />
          <div className="flex flex-col gap-5 px-5 py-5">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm text-offwhite">Show a “Request an appointment” form</p>
                <p className="mt-0.5 text-xs text-muted">
                  Replaces the booking button with a form. Leads land in your Requests inbox.
                </p>
              </div>
              <button
                onClick={() => setTakesRequests((v) => !v)}
                className={cn(
                  "shrink-0 rounded-md px-4 py-2 text-xs font-medium transition-colors duration-150 ease-out",
                  takesRequests ? "bg-emerald-soft/15 text-emerald-soft" : "border border-subtle text-muted hover:bg-charcoal-700",
                )}
              >
                {takesRequests ? "On" : "Off"}
              </button>
            </div>
            <label className={labelCls}>
              Text me new requests at (optional)
              <input
                value={notifyPhone}
                onChange={(e) => setNotifyPhone(e.target.value)}
                placeholder="(302) 555-0142"
                maxLength={40}
                aria-invalid={fieldErrors.notifyPhone ? true : undefined}
                aria-describedby={fieldErrors.notifyPhone ? "err-notify-phone" : undefined}
                className={`mt-1 ${field}`}
              />
              <FormError id="err-notify-phone" className="mt-1">
                {fieldErrors.notifyPhone}
              </FormError>
              <span className="mt-1 block text-[11px] text-muted/80">
                We&apos;ll text this number when a request or waitlist join comes in. Leave blank to just check the dashboard.
              </span>
            </label>

            <div className="flex items-center justify-between gap-3 border-t border-subtle pt-5">
              <div className="min-w-0">
                <p className="text-sm text-offwhite">Waitlist</p>
                <p className="mt-0.5 text-xs text-muted">
                  Lets clients join a waitlist when you&apos;re fully booked. Joins show at the top of your Appointments calendar.
                </p>
              </div>
              <button
                onClick={() => setWaitlistEnabled((v) => !v)}
                className={cn(
                  "shrink-0 rounded-md px-4 py-2 text-xs font-medium transition-colors duration-150 ease-out",
                  waitlistEnabled
                    ? "bg-emerald-soft/15 text-emerald-soft"
                    : "border border-subtle text-muted hover:bg-charcoal-700",
                )}
              >
                {waitlistEnabled ? "On" : "Off"}
              </button>
            </div>
          </div>
        </Card>

        {/* Save bar. Pinned to the bottom of the screen while anything is
            unsaved: it sat after the whole form, and on a phone that is a long
            scroll nobody knew to make, so changes were left unsaved. */}
        <div
          data-testid="page-save-bar"
          className={cn(
            "flex flex-wrap items-center gap-2 sm:gap-3",
            dirty &&
              // On a phone the dashboard's tab pill (and the assistant bubble
              // just above it, at 4.9rem + 3.5rem) are fixed to the bottom
              // edge, so pinning to bottom-0 would tuck the bar under them.
              // 9rem clears both; from sm up there is no pill.
              "sticky bottom-[calc(9rem+var(--cb-safe-bottom))] z-20 rounded-2xl border border-subtle bg-charcoal px-3 py-3 shadow-ambient-lg sm:bottom-0 sm:px-5",
          )}
        >
          <button
            disabled={
              pending ||
              !dirty ||
              !slugValid ||
              Boolean(accentTrimmed && !validHex) ||
              Boolean(shopNameError(name))
            }
            onClick={save}
            className="rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-on-primary transition-colors duration-150 ease-out hover:bg-primary/90 disabled:opacity-50 sm:px-6"
          >
            {pending ? "Saving…" : "Save page"}
          </button>
          {dirty && !pending && (
            <span className="text-xs text-muted" role="status">
              Unsaved changes
            </span>
          )}
          <button
            onClick={() => setShowPreviewMobile((v) => !v)}
            className="rounded-xl border border-subtle px-4 py-2.5 text-sm text-muted transition-colors duration-150 ease-out hover:bg-charcoal-700 sm:px-5 lg:hidden"
          >
            {showPreviewMobile ? "Hide preview" : "Preview"}
          </button>
          {savedOnce && !error && !pending && (
            <a
              href={`${pageUrl}?from=dashboard`}
              target="_blank"
              rel="noopener noreferrer"
              className="text-sm font-medium text-emerald-soft underline-offset-2 hover:underline"
            >
              Saved ✓ View your live page →
            </a>
          )}
          {(error || leftoverErrors.length > 0) && (
            <div className="flex w-full flex-col gap-1">
              <FormError className="text-sm">{error}</FormError>
              {leftoverErrors.map(([key, msg]) => (
                <FormError key={key} className="text-sm">
                  {`${FIELD_LABELS[key] ?? key}: ${msg}`}
                </FormError>
              ))}
            </div>
          )}
        </div>

        {/* Mobile preview (inline, toggled) */}
        {showPreviewMobile && (
          <div className="lg:hidden">
            <LivePreview data={previewData} />
          </div>
        )}
      </div>

      {/* ---------------- Live preview (desktop, sticky) ---------------- */}
      <aside className="hidden lg:block">
        <div className="sticky top-6">
          <LivePreview data={previewData} />
        </div>
      </aside>
    </div>
  );
}
