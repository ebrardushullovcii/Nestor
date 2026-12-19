import {
  JOB_FINDER_SETTINGS_SECTIONS,
  JOB_FINDER_SETTINGS_SECTION_IDS,
  settingsSectionElementId,
  type JobFinderSettingsSection,
} from "@nestor/contracts";
import type {
  AppearanceTheme,
  DesktopBrowserState,
  JobFinderSettings,
  ResumeApproach,
  ResumeTemplateDefinition,
  UpdateAiBehaviorInput,
  UpdateApplicationDefaultsInput,
  UpdateWorkspaceBehaviorInput,
} from "@nestor/contracts";
import type { CSSProperties, MouseEvent } from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { cn } from "@renderer/lib/cn";
import { useEffectWhileKeptRouteShown } from "../../lib/kept-route-visibility";
import { SHELL_SCROLLING_ROUTE_BOTTOM_GUTTER_CANCEL_CLASS } from "../../lib/job-finder-shell-gutters";
import { PageHeaderStack } from "../../components/page-header";
import {
  SETTINGS_AI_BEHAVIOR_LABEL,
  SettingsAiBehaviorSection,
} from "./settings-ai-behavior-section";
import { SettingsAiProviderSection } from "./settings-ai-provider-section";
import { SettingsAppDeviceSection } from "./settings-app-device-section";
import {
  SETTINGS_RESUME_LOOK_LABEL,
  SettingsApplicationDefaultsSection,
} from "./settings-application-defaults-section";
import { SettingsApplyModeSection } from "./settings-apply-mode-section";
import { WorkflowPresetPicker } from "./workflow-preset-picker";
import {
  SettingsDirtySectionsProvider,
  useSettingsDirtySections,
} from "./settings-dirty-sections";
import { SettingsApplyingWritingSection } from "./settings-applying-writing-section";
import { SettingsLeaveGuard } from "./settings-leave-guard";
import { SettingsRuntimeSummary } from "./settings-runtime-summary";
import {
  focusSettingsSection,
  SETTINGS_SECTION_LANDING_GAP_PX,
} from "./settings-section-anchor";
import { SettingsSupportControls } from "./settings-support-controls";
import { SettingsUnsavedChangesBar } from "./settings-unsaved-changes-bar";
import { SettingsWorkspaceControls } from "./settings-workspace-controls";

// Short enough to stay beside the title at 1280px (the header shows its
// description whole or not at all), and the same words as the skeleton.
export const SETTINGS_PAGE_DESCRIPTION =
  "Most settings save as you go. AI provider and key changes apply when you save them.";

// `Application authority` was product vocabulary, not user vocabulary.
// The boundary and every permission it describes are
// ADR 0022: one switch decides whether Job Finder sends the application or
// leaves it filled in for the person to send. The section is named for the
// thing it decides.
export const SETTINGS_APPLICATION_AUTHORITY_LABEL =
  JOB_FINDER_SETTINGS_SECTIONS["application-authority"].label;

/** The nearest ancestor that scrolls vertically (the shell's main). */
function scrollParentOf(element: HTMLElement): HTMLElement | null {
  const shellScroller = element.closest<HTMLElement>(".screen-scroll-area");
  if (shellScroller) return shellScroller;
  for (let node = element.parentElement; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if (overflow === "auto" || overflow === "scroll") return node;
  }
  return document.scrollingElement instanceof HTMLElement
    ? document.scrollingElement
    : null;
}

const settingsSections = JOB_FINDER_SETTINGS_SECTION_IDS.map((section) => {
  const id = settingsSectionElementId(section);
  const entry = JOB_FINDER_SETTINGS_SECTIONS[section];
  const within: JobFinderSettingsSection | undefined =
    "within" in entry ? entry.within : undefined;
  return {
    ...entry,
    id,
    headingId: `${id}-heading`,
    href: `#${id}`,
    // The tab that shows this section as current.
    tabId: within ? settingsSectionElementId(within) : id,
  };
});
// One tab per home; a section within another has none of its own.
const settingsTabs = settingsSections.filter(
  (section) => section.tabId === section.id,
);

/**
 * The viewport line a section's top comes to rest on after
 * `focusSettingsSection` scrolls to it: the scroller's top edge, border and
 * top padding, plus the section's scroll margin (the measured sticky band
 * height and its breathing gap). The scroll-spy uses the same line so the
 * section a click lands on is the section it marks current.
 */
function settingsSectionLandingLine(scroller: HTMLElement): number {
  const probe = document.getElementById(settingsSections[1]?.id ?? "");
  const clearance = probe
    ? Number.parseFloat(getComputedStyle(probe).scrollMarginTop) || 0
    : 0;
  const topPadding =
    Number.parseFloat(getComputedStyle(scroller).paddingTop) || 0;
  return (
    scroller.getBoundingClientRect().top +
    scroller.clientTop +
    topPadding +
    clearance +
    SETTINGS_SCROLL_SPY_TOLERANCE_PX
  );
}

/**
 * Whether every section shown under a tab has left the scroller's view: all
 * of them above the landing line, or all below the scroller's bottom edge.
 */
function heldTabOutOfView(tabId: string, scroller: HTMLElement): boolean {
  const elements = settingsSections
    .filter((section) => section.tabId === tabId)
    .map((section) => document.getElementById(section.id))
    .filter((element): element is HTMLElement => element !== null);
  const first = elements[0];
  const last = elements.at(-1);
  if (!first || !last) return false;
  return (
    last.getBoundingClientRect().bottom <= settingsSectionLandingLine(scroller) ||
    first.getBoundingClientRect().top >= scroller.getBoundingClientRect().bottom
  );
}

// The sticky section subnav sits over the page scroller. Its wrapped height is
// layout-dependent (it wraps at native zoom levels and narrow windows), so its
// scroll clearance is derived from the rendered nav height plus a breathing
// gap, with a raised fallback that covers the widest realistic wrap before the
// first measurement lands (and where ResizeObserver is unavailable).
// Matches SETTINGS_SECTION_LANDING_GAP_PX: a jump lands the section heading
// and its first description line a full line-gap below the band.
export const SETTINGS_SUBNAV_BOTTOM_GAP_PX = SETTINGS_SECTION_LANDING_GAP_PX;
export const SETTINGS_SUBNAV_WRAPPED_ROW_HEIGHT_PX = 40;
export const SETTINGS_SUBNAV_WRAPPED_ROW_GAP_PX = 4;
export const SETTINGS_SUBNAV_VERTICAL_PADDING_PX = 16;
export const SETTINGS_SUBNAV_SCROLL_OFFSET_FALLBACK_PX =
  SETTINGS_SUBNAV_WRAPPED_ROW_HEIGHT_PX * 2 +
  SETTINGS_SUBNAV_WRAPPED_ROW_GAP_PX +
  SETTINGS_SUBNAV_VERTICAL_PADDING_PX +
  SETTINGS_SUBNAV_BOTTOM_GAP_PX;
export const SETTINGS_SUBNAV_OFFSET_VARIABLE = "--settings-subnav-offset";

const SUBNAV_EDGE_FADE = "2.5rem";

/**
 * Fades the edge of the sideways-scrolling section row that has more sections
 * past it. Written to the row directly: it changes with every scroll, and as
 * React state it re-rendered the whole Settings screen each time.
 */
function paintSubnavEdges(row: HTMLElement | null): void {
  if (!row) return;
  const before = row.scrollLeft > 1;
  const after = row.scrollLeft + row.clientWidth < row.scrollWidth - 1;
  if (before) row.dataset.moreBefore = "true";
  else delete row.dataset.moreBefore;
  if (after) row.dataset.moreAfter = "true";
  else delete row.dataset.moreAfter;
  const start = before ? `transparent, black ${SUBNAV_EDGE_FADE}` : "black";
  const end = after
    ? `black calc(100% - ${SUBNAV_EDGE_FADE}), transparent`
    : "black";
  const mask =
    before || after ? `linear-gradient(to right, ${start}, ${end})` : "";
  row.style.maskImage = mask;
  row.style.setProperty("-webkit-mask-image", mask);
}

// The unsaved-changes bar is sticky to the bottom of the same scroller, so the
// last card needs at least the bar's own height of clearance beneath it —
// otherwise the bar sits over live card text with no scroll position that
// frees it. The bar wraps (narrow windows, several dirty sections), so the
// clearance is measured rather than assumed, with a wrap-aware fallback until
// the first measurement lands.
export const SETTINGS_UNSAVED_BAR_BOTTOM_GAP_PX = 12;
export const SETTINGS_UNSAVED_BAR_WRAPPED_ROW_HEIGHT_PX = 32;
export const SETTINGS_UNSAVED_BAR_VERTICAL_PADDING_PX = 16;
export const SETTINGS_UNSAVED_BAR_CLEARANCE_FALLBACK_PX =
  SETTINGS_UNSAVED_BAR_WRAPPED_ROW_HEIGHT_PX * 2 +
  SETTINGS_UNSAVED_BAR_VERTICAL_PADDING_PX +
  SETTINGS_UNSAVED_BAR_BOTTOM_GAP_PX;
export const SETTINGS_UNSAVED_BAR_CLEARANCE_VARIABLE =
  "--settings-unsaved-bar-clearance";

// Later sections lay out normally. `content-visibility: auto` let the browser
// guess a 720px height for every section below the fold, so the first tab
// click scrolled to a guessed position and landed in the wrong section until
// layout settled. Six short cards cost little to lay out for real.
const SETTINGS_LATER_SECTION_CLASS =
  "scroll-mt-(--settings-subnav-offset) min-w-0";

// Slack added to the landing line so sub-pixel rounding never leaves the
// section that was just scrolled to one pixel short of being current.
export const SETTINGS_SCROLL_SPY_TOLERANCE_PX = 4;

// Scroll input that means the person is moving the page themselves, which
// ends the hold a tab click puts on the current-tab marker.
/**
 * How long after a tab click a scroll position at the very top still counts
 * as the click's own scroll not having started yet.
 */
const SETTINGS_HOLD_TOP_RELEASE_MS = 400;

const SETTINGS_USER_SCROLL_EVENTS = [
  "wheel",
  "touchstart",
  "pointerdown",
  "keydown",
] as const;

export function SettingsScreen(props: {
  availableResumeTemplates: readonly ResumeTemplateDefinition[];
  browser: DesktopBrowserState | null;
  onResetWorkspace: () => void | Promise<boolean | void>;
  // Scoped saves resolve false when the save did not commit; sections treat
  // that as a failure instead of showing a local saved message.
  onUpdateAppearanceTheme: (
    theme: AppearanceTheme,
  ) => Promise<boolean | void> | void;
  onUpdateAiBehavior: (
    input: UpdateAiBehaviorInput,
    options?: { undo?: () => void },
  ) => Promise<boolean | void> | void;
  onUpdateApplicationDefaults: (
    input: UpdateApplicationDefaultsInput,
  ) => Promise<boolean | void> | void;
  /** The resume level for newly shortlisted jobs, saved at once. */
  onUpdateResumeApproach?: (
    approach: ResumeApproach,
  ) => Promise<boolean | void> | void;
  onUpdateWorkspaceBehavior: (
    input: UpdateWorkspaceBehaviorInput,
  ) => Promise<boolean | void> | void;
  settings: JobFinderSettings;
}) {
  const {
    availableResumeTemplates,
    browser,
    onResetWorkspace,
    onUpdateAiBehavior,
    onUpdateAppearanceTheme,
    onUpdateApplicationDefaults,
    onUpdateResumeApproach,
    onUpdateWorkspaceBehavior,
    settings,
  } = props;

  // Measured sizes are written to these elements from ResizeObservers, which
  // report after layout: measuring before paint forced the whole screen's
  // layout early, and keeping the numbers in state rendered it all again.
  const rootRef = useRef<HTMLDivElement | null>(null);
  const subnavRef = useRef<HTMLElement | null>(null);
  const subnavRowRef = useRef<HTMLDivElement | null>(null);
  const unsavedBarRef = useRef<HTMLDivElement | null>(null);
  // Labels at one colour with no current-item marker are a list, not
  // navigation. The active section is tracked so the nav can say where the
  // reader is.
  const [activeSectionId, setActiveSectionId] = useState<string>(
    settingsTabs[0]!.id,
  );
  const location = useLocation();
  const { dirtySections, registry } = useSettingsDirtySections();
  const [isResettingWorkspace, setIsResettingWorkspace] = useState(false);

  const handleResetWorkspace = async () => {
    setIsResettingWorkspace(true);
    try {
      const result = await onResetWorkspace();
      if (result === false) setIsResettingWorkspace(false);
      return result;
    } catch (error) {
      setIsResettingWorkspace(false);
      throw error;
    }
  };

  const locationHashRef = useRef(location.hash);
  locationHashRef.current = location.hash;
  // The tab the person picked stays current until they scroll the page
  // themselves. The last sections can be too short to reach the landing
  // line, and the scroll that a click causes must not move the marker off
  // the tab that was clicked.
  const heldTabIdRef = useRef<string | null>(null);
  // When the hold began, so a scroll back to the very top that no click
  // caused (a programmatic `scrollTop = 0`, a scrollbar drag) can end it.
  const heldAtRef = useRef(0);
  const holdTab = (tabId: string) => {
    heldTabIdRef.current = tabId;
    heldAtRef.current = performance.now();
  };

  useLayoutEffect(() => {
    // A hash names a whole section or one group inside it (Find jobs links to
    // the search-pickiness group), and the nav marks the owning section.
    if (rootRef.current?.closest('[data-kept-route="hidden"]')) {
      return;
    }
    const targetId = location.hash.slice(1);
    if (!targetId) {
      return;
    }
    const target = document.getElementById(targetId);
    const owningSection = settingsSections.find(
      (section) =>
        section.id === targetId ||
        (target !== null &&
          document.getElementById(section.id)?.contains(target) === true),
    );
    if (owningSection && focusSettingsSection(targetId)) {
      holdTab(owningSection.tabId);
      setActiveSectionId(owningSection.tabId);
    }
  }, [location.hash, location.key]);

  // The current section is the last one whose top has scrolled up to the
  // line a tab click lands it on: the sticky band's bottom edge plus the
  // section's own scroll margin gap. Measuring against the bare band edge
  // missed by that gap, so a click on Resumes landed Resumes 12px below the
  // edge and the next frame marked AI behavior current again. At the very end
  // of the page the last section is current even if its top never got there.
  useEffectWhileKeptRouteShown(() => {
    const root = rootRef.current;
    const scroller = root ? scrollParentOf(root) : null;
    if (!root || !scroller) return undefined;
    let frame = 0;
    let recheck = 0;
    const update = () => {
      frame = 0;
      const held = heldTabIdRef.current;
      const heldFor = performance.now() - heldAtRef.current;
      const landingLine = settingsSectionLandingLine(scroller);
      // Within 24px of the end counts: fractional zoom, scroll padding and
      // the unsaved bar's clearance can leave the last pixels unreachable.
      const atEnd =
        scroller.scrollTop > 0 &&
        scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 24;
      const heldTop = held
        ? document.getElementById(held)?.getBoundingClientRect().top
        : undefined;
      // Back at the very top, the first section is in view whatever was
      // clicked before: a held later tab is let go once the click's own
      // scroll has had time to leave the top (it starts within a frame).
      // At the end, a held tab whose top has scrolled past the line its
      // click lands on was moved by a later scroll (a jump to the end, a
      // script), so the last tab is current; a tab too short to reach the
      // line keeps its hold.
      if (
        held &&
        ((held !== settingsTabs[0]?.id &&
          scroller.scrollTop <= 1 &&
          heldFor > SETTINGS_HOLD_TOP_RELEASE_MS) ||
          heldTabOutOfView(held, scroller) ||
          (atEnd &&
            heldTop !== undefined &&
            heldTop < landingLine - 2 * SETTINGS_SCROLL_SPY_TOLERANCE_PX))
      ) {
        // A scroll no wheel or pointer caused (a jump to the end, a script)
        // that moved the held tab's sections out of view ends the hold too:
        // it left Settings stuck on AI behavior at the bottom of the page.
        heldTabIdRef.current = null;
      } else if (held) {
        // At the top too soon to tell: look again once the window has passed,
        // since a page that stays at the top sends no further scroll event.
        if (held !== settingsTabs[0]?.id && scroller.scrollTop <= 1) {
          window.clearTimeout(recheck);
          recheck = window.setTimeout(
            schedule,
            SETTINGS_HOLD_TOP_RELEASE_MS - heldFor + 16,
          );
        }
        setActiveSectionId(held);
        return;
      }
      let current: (typeof settingsSections)[number] | null = null;
      for (const section of settingsSections) {
        const element = document.getElementById(section.id);
        if (!element) continue;
        if (element.getBoundingClientRect().top <= landingLine)
          current = section;
      }
      if (atEnd) {
        const last = settingsSections.at(-1);
        if (last) current = last;
      }
      const next = current?.tabId ?? settingsSections[0]?.tabId;
      if (next) setActiveSectionId(next);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    const releaseHeldTab = () => {
      heldTabIdRef.current = null;
    };
    scroller.addEventListener("scroll", schedule, { passive: true });
    for (const type of SETTINGS_USER_SCROLL_EVENTS)
      scroller.addEventListener(type, releaseHeldTab, { passive: true });
    window.addEventListener("resize", schedule);
    // Cards that grow late (a status alert, a loaded diagnostics list) move
    // the sections without a scroll event; look again when the page resizes.
    const resized =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    resized?.observe(root);
    // At scrollTop 0 the first section is already active. When returning to
    // a kept Settings page at the top without a hash, reset the active tab.
    if (scroller.scrollTop > 0) schedule();
    else if (!locationHashRef.current) {
      heldTabIdRef.current = null;
      setActiveSectionId(settingsTabs[0]!.id);
    }
    return () => {
      window.clearTimeout(recheck);
      scroller.removeEventListener("scroll", schedule);
      for (const type of SETTINGS_USER_SCROLL_EVENTS)
        scroller.removeEventListener(type, releaseHeldTab);
      window.removeEventListener("resize", schedule);
      resized?.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  useEffect(() => {
    const subnav = subnavRef.current;
    if (!subnav || typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(() => {
      // The row inside resizes with the band, so its faded edges are
      // re-measured here too.
      paintSubnavEdges(subnavRowRef.current);
      const height = subnav.getBoundingClientRect().height;
      // Unmeasured layouts (jsdom) report 0px; keep the raised wrap-aware
      // floor so a wrapped subnav can never cover the headings it scrolls to.
      if (height <= 0) {
        return;
      }
      rootRef.current?.style.setProperty(
        SETTINGS_SUBNAV_OFFSET_VARIABLE,
        `${Math.ceil(height) + SETTINGS_SUBNAV_BOTTOM_GAP_PX}px`,
      );
    });
    observer.observe(subnav);
    return () => observer.disconnect();
  }, []);

  // The row scrolls sideways when it is wider than the page, so the current
  // section's link is brought into view as the page scrolls. Only the row's
  // own scrollLeft moves; the page's vertical scroll is never touched.
  const subnavScrollInitializedRef = useRef(false);
  useEffect(() => {
    const row = subnavRowRef.current;
    if (!subnavScrollInitializedRef.current) {
      subnavScrollInitializedRef.current = true;
      // On initial mount at the first tab, ResizeObserver paints the faded
      // edges after layout without forcing a synchronous layout here.
      if (activeSectionId === settingsTabs[0]?.id) return;
    }
    const link = row?.querySelector<HTMLElement>('[aria-current="location"]');
    if (row && link) {
      const start = link.offsetLeft - row.offsetLeft;
      const end = start + link.offsetWidth + 12;
      if (start < row.scrollLeft) {
        row.scrollLeft = Math.max(0, start - 12);
      } else if (end > row.scrollLeft + row.clientWidth) {
        row.scrollLeft = end - row.clientWidth;
      }
    }
    paintSubnavEdges(row ?? null);
  }, [activeSectionId]);

  const hasUnsavedBar = dirtySections.length > 0;
  useEffect(() => {
    const bar = unsavedBarRef.current;
    if (!bar) {
      return;
    }
    // Anything the browser scrolls into view (a focused control, a find, a
    // Tab press) stops above the bar instead of under it: the inline
    // Discard came to rest behind the bar and could not be clicked.
    const root = rootRef.current;
    const scroller = root ? scrollParentOf(root) : null;
    const clearance = (px: number) => {
      root?.style.setProperty(SETTINGS_UNSAVED_BAR_CLEARANCE_VARIABLE, `${px}px`);
      if (scroller) scroller.style.scrollPaddingBottom = `${px}px`;
    };
    clearance(SETTINGS_UNSAVED_BAR_CLEARANCE_FALLBACK_PX);
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            const height = bar.getBoundingClientRect().height;
            // Unmeasured layouts (jsdom) report 0px; keep the wrap-aware
            // floor so the last card can always be scrolled clear of the
            // sticky bar.
            if (height <= 0) {
              return;
            }
            clearance(Math.ceil(height) + SETTINGS_UNSAVED_BAR_BOTTOM_GAP_PX);
          });
    observer?.observe(bar);
    return () => {
      observer?.disconnect();
      if (scroller) scroller.style.scrollPaddingBottom = "";
    };
  }, [hasUnsavedBar]);

  const handleSectionAnchorClick = (event: MouseEvent<HTMLAnchorElement>) => {
    const isUnmodifiedPrimaryActivation =
      event.button === 0 &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey;

    if (!isUnmodifiedPrimaryActivation) {
      return;
    }

    event.preventDefault();

    const sectionId = event.currentTarget.getAttribute("href")?.slice(1);
    if (!sectionId) {
      return;
    }

    if (!focusSettingsSection(sectionId)) {
      return;
    }

    holdTab(sectionId);
    setActiveSectionId(sectionId);
  };

  return (
    <section
      // The unsaved-changes bar is `sticky bottom-0`, and a sticky box is
      // clamped to its containing block. With the shell's own bottom gutter
      // still in place that block ended 40px above the window, so the bar came
      // to rest there with live cards rendering under and below it — it read
      // as a strip dropped into the middle of the page. The route cancels the
      // shell gutter (the bar is this route's bottom edge and paints its own)
      // and drops its trailing `pb-8` for the same reason: any padding after
      // the bar is padding the bar cannot cover at the end of the scroll.
      className={cn(
        "grid min-w-0 gap-3",
        SHELL_SCROLLING_ROUTE_BOTTOM_GUTTER_CANCEL_CLASS,
      )}
      ref={rootRef}
      style={
        {
          // Floors until the observers report the real sizes.
          [SETTINGS_SUBNAV_OFFSET_VARIABLE]: `${SETTINGS_SUBNAV_SCROLL_OFFSET_FALLBACK_PX}px`,
          [SETTINGS_UNSAVED_BAR_CLEARANCE_VARIABLE]: hasUnsavedBar
            ? `${SETTINGS_UNSAVED_BAR_CLEARANCE_FALLBACK_PX}px`
            : "0px",
        } as CSSProperties
      }
    >
      <SettingsLeaveGuard
        bypass={isResettingWorkspace}
        dirtySections={dirtySections}
      />

      <PageHeaderStack
        // Honest save model: most choices save the moment they change and
        // typed text saves on pause/blur/close; AI provider and key edits stay
        // pending until explicitly saved (never auto-switched).
        description={SETTINGS_PAGE_DESCRIPTION}
        title="Settings"
      />

      <nav
        aria-label="Settings sections"
        // Fully opaque with its own edge: a translucent blurred band let the
        // page scroll visibly through it and cut headings and helper text in
        // half as they passed underneath.
        //
        // `top-0` is the only correct sticky offset here, at every width. The
        // scroll owner is the shell's `<main>`, which already begins below the
        // fixed shell header (the shell pads its content wrapper by the header
        // height). A width-specific `sm:top-[7.25rem]` re-applied that same
        // header height a second time, so at scroll 0 the band was pushed 33px
        // past its own flow box and painted over the first card's top border,
        // padding and heading. Do not reintroduce a header-height offset here.
        //
        // The links use the same look as the Profile section tabs (the shared
        // `line` tabs): body-size labels in words only, a hover fill, and the
        // primary underline on the current section. One row that scrolls
        // sideways, like Profile's strip, so the band never wraps into a
        // second row of underlined tabs.
        // Exactly as wide as the cards under it: a negative margin made the
        // band and its rule overhang the column on both sides.
        // The shadow is an opaque strip of page colour under the rule, so a
        // card scrolling under the band never shows its corners as a sliver
        // just below the underline (S5).
        className="sticky top-0 z-30 min-w-0 border-b border-(--surface-panel-border) bg-(--background) shadow-[0_8px_0_0_var(--background)]"
        data-settings-subnav
        ref={subnavRef}
      >
        <div
          // The row hides its scrollbar (it sat under the tabs like a second
          // rule) and fades the edge that has more sections past it instead.
          // `min-w-0` here and on the band keeps the row's full width from
          // stretching the page; only the row scrolls.
          className="flex min-w-0 items-center gap-1 overflow-x-auto overflow-y-hidden px-1.5 scroll-px-3 [&::-webkit-scrollbar]:hidden"
          data-settings-subnav-row
          onScroll={(event) => paintSubnavEdges(event.currentTarget)}
          ref={subnavRowRef}
        >
          {settingsTabs.map((section) => {
            const isActive = section.id === activeSectionId;
            const isDestructive = section.tone === "destructive";

            return (
              <a
                aria-current={isActive ? "location" : undefined}
                className={cn(
                  "relative inline-flex min-h-10 min-w-10 flex-none items-center justify-center gap-1.5 rounded-t-(--radius-small) px-2.5 py-2.5 text-(length:--text-body) font-medium whitespace-nowrap transition-colors outline-none focus-ring [&_svg]:size-4 [&_svg]:shrink-0",
                  // The current-section underline, drawn like the line tabs'.
                  "after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:opacity-0 after:transition-opacity",
                  isActive &&
                    !isDestructive &&
                    "text-foreground after:bg-primary after:opacity-100",
                  isActive &&
                    isDestructive &&
                    "text-(--destructive) after:bg-(--destructive) after:opacity-100",
                  !isActive &&
                    !isDestructive &&
                    "text-muted-foreground hover:bg-secondary hover:text-foreground focus-visible:text-foreground",
                  !isActive &&
                    isDestructive &&
                    "text-(--destructive) hover:bg-(--destructive)/10",
                )}
                href={section.href}
                key={section.id}
                onFocus={(event) => {
                  const row = subnavRowRef.current;
                  if (!row) return;
                  const start = event.currentTarget.offsetLeft - row.offsetLeft;
                  const end = start + event.currentTarget.offsetWidth + 12;
                  if (start - 12 < row.scrollLeft)
                    row.scrollLeft = Math.max(0, start - 12);
                  else if (end > row.scrollLeft + row.clientWidth)
                    row.scrollLeft = end - row.clientWidth;
                  paintSubnavEdges(row);
                }}
                onClick={handleSectionAnchorClick}
              >
                {section.label}
              </a>
            );
          })}
        </div>
      </nav>

      <SettingsDirtySectionsProvider registry={registry}>
        <section
          aria-labelledby="settings-ai-behavior-heading"
          data-settings-first-section
          className="scroll-mt-(--settings-subnav-offset) min-w-0"
          id="settings-ai-behavior"
          tabIndex={-1}
        >
          <h2 className="sr-only" id="settings-ai-behavior-heading">
            {SETTINGS_AI_BEHAVIOR_LABEL}
          </h2>
          <div className="grid min-w-0 gap-3">
            <SettingsAiProviderSection />
            <SettingsAiBehaviorSection
              onUpdateAiBehavior={onUpdateAiBehavior}
              settings={settings}
            />
          </div>
        </section>

        <section
          aria-labelledby="settings-application-defaults-heading"
          className={SETTINGS_LATER_SECTION_CLASS}
          id="settings-application-defaults"
          tabIndex={-1}
        >
          <h2 className="sr-only" id="settings-application-defaults-heading">
            {SETTINGS_RESUME_LOOK_LABEL}
          </h2>
          <SettingsApplicationDefaultsSection
            availableResumeTemplates={availableResumeTemplates}
            onUpdateApplicationDefaults={onUpdateApplicationDefaults}
            {...(onUpdateResumeApproach ? { onUpdateResumeApproach } : {})}
            onUpdateWorkspaceBehavior={onUpdateWorkspaceBehavior}
            settings={settings}
          />
        </section>

        <section
          aria-labelledby="settings-application-authority-heading"
          className={SETTINGS_LATER_SECTION_CLASS}
          id="settings-application-authority"
          tabIndex={-1}
        >
          {/* No sr-only h2 here: this section's visible heading already says
              exactly the region name, so a hidden duplicate above it read the
              same sentence twice at two different heading levels. */}
          <SettingsApplyModeSection
            salaryDisclosure={settings.salaryDisclosure ?? "pause_for_user"}
            onSaveSalaryDisclosure={async (salaryDisclosure) => {
              const saved = await onUpdateApplicationDefaults({
                salaryDisclosure,
              });
              if (saved === false)
                throw new Error("Your pay choice did not save.");
            }}
            convertSalaryCurrency={settings.convertSalaryCurrency !== false}
            onSaveConvertSalaryCurrency={async (convertSalaryCurrency) => {
              const saved = await onUpdateApplicationDefaults({
                convertSalaryCurrency,
              });
              if (saved === false)
                throw new Error("Your currency conversion choice did not save.");
            }}
            headingId="settings-application-authority-heading"
            mode={settings.applicationAutomationMode ?? "confirm_before_submit"}
            topSlot={
              <WorkflowPresetPicker
                onUpdateAiBehavior={onUpdateAiBehavior}
                onUpdateApplicationDefaults={onUpdateApplicationDefaults}
                onUpdateWorkspaceBehavior={onUpdateWorkspaceBehavior}
                settings={settings}
                surface="settings"
              />
            }
            onSave={async (input) => {
              const saved = await onUpdateApplicationDefaults({
                applicationAutomationMode: input.mode,
              });
              if (saved === false) {
                throw new Error("The application mode did not save.");
              }
            }}
          >
            <SettingsApplyingWritingSection
              onUpdateAiBehavior={onUpdateAiBehavior}
              settings={settings}
            />
          </SettingsApplyModeSection>
        </section>

        <section
          aria-labelledby="settings-app-device-heading"
          className={SETTINGS_LATER_SECTION_CLASS}
          id="settings-app-device"
          tabIndex={-1}
        >
          <h2 className="sr-only" id="settings-app-device-heading">
            App & device
          </h2>
          <SettingsAppDeviceSection
            onUpdateAppearanceTheme={onUpdateAppearanceTheme}
            onUpdateWorkspaceBehavior={onUpdateWorkspaceBehavior}
            settings={settings}
          />
        </section>

        <section
          aria-labelledby="settings-diagnostics-heading"
          className={SETTINGS_LATER_SECTION_CLASS}
          id="settings-diagnostics"
          tabIndex={-1}
        >
          <h2 className="sr-only" id="settings-diagnostics-heading">
            Diagnostics
          </h2>
          <div className="grid min-w-0 gap-3 xl:grid-cols-[minmax(0,1.32fr)_minmax(0,0.92fr)] xl:items-start">
            <SettingsRuntimeSummary browser={browser} settings={settings} />
            <div className="grid min-w-0 gap-3">
              <SettingsSupportControls />
            </div>
          </div>
        </section>

        <section
          aria-labelledby="settings-danger-zone-heading"
          // Scroll clearance for the sticky save bar below. Without it the
          // bar painted over the last card's live text at the bottom of the
          // scroll region, and no scroll position freed it.
          className="scroll-mt-(--settings-subnav-offset) mb-3 min-w-0 pb-(--settings-unsaved-bar-clearance)"
          id="settings-danger-zone"
          tabIndex={-1}
        >
          <h2 className="sr-only" id="settings-danger-zone-heading">
            Delete everything
          </h2>
          <SettingsWorkspaceControls onResetWorkspace={handleResetWorkspace} />
        </section>
      </SettingsDirtySectionsProvider>

      <SettingsUnsavedChangesBar
        dirtySections={dirtySections}
        ref={unsavedBarRef}
      />
    </section>
  );
}
