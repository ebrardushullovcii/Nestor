import { lazy, Suspense, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { animateIn } from "@renderer/lib/motion";
import { BrowserPeek } from "./browser-peek";
import { itemDetailsRoute } from "../../needs-you/triage-format";
import { AssistantSidebarSlot } from "../assistant/assistant-sidebar-slot";
import { SpeedTip } from "./speed-tip";
import { AssistantToggle } from "../assistant/assistant-toggle";
import { useAssistant } from "../assistant/assistant-provider";
import { useAssistantSideMenuCollapse } from "../assistant/use-assistant-side-menu-collapse";
import {
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  BellRing,
  CalendarDays,
  ClipboardCheck,
  Compass,
  FileText,
  House,
  Keyboard,
  Minus,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings,
  Square,
  UserRound,
  X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type {
  DesktopWindowControlsState,
  JobStageCounts,
  LaunchContext,
  SuiteModule,
} from "@nestor/contracts";
import { collapsesSideMenuWithAssistant } from "@nestor/contracts";
import { useLocation, useNavigate } from "react-router-dom";
import { Button } from "@renderer/components/ui/button";
import { Count } from "@renderer/components/ui/count";
import {
  HintTip,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/cn";
import type { JobFinderScreen } from "../lib/job-finder-types";
import { JOB_FINDER_GLOBAL_SEARCH_LABEL } from "../lib/job-finder-global-search";
import {
  createSharedRouteLoader,
  lazyScreen,
  preloadWhenIdle,
} from "@renderer/lib/lazy-screen";
import { JobFinderTaskCenter } from "./task-center/job-finder-task-center";
import { toDestinationBadgeCount } from "../lib/destination-counts";
import {
  SHELL_HEADER_MASK_HEIGHT_CLASS,
  SHELL_SCROLLING_ROUTE_BOTTOM_GUTTER_CLASS,
  SHELL_SCROLLING_ROUTE_TOP_GUTTER_CLASS,
} from "../lib/job-finder-shell-gutters";
import {
  SCREEN_ENTRIES,
  searchSavedJobs,
} from "../lib/build-job-finder-global-search-entries";
import type { JobFinderGlobalSearchEntry } from "../lib/job-finder-global-search";
import {
  formatJobFinderShortcutCombo,
  getJobFinderShortcutKeycaps,
  getJobFinderAriaKeyshortcuts,
} from "../lib/job-finder-shortcuts";
import { useJobFinderShellShortcuts } from "../lib/use-job-finder-shell-shortcuts";
import { useHistoryNavigationShortcuts } from "../lib/use-history-navigation-shortcuts";
import { getDefaultProfileRoute } from "../lib/job-finder-utils";
import { JobFinderShellBrand } from "./job-finder-shell-brand";
import { installScrollActivity } from "@renderer/lib/scroll-activity";
import {
  HEADER_TOOL_ACTIVE_CLASS,
  HEADER_TOOL_CLASS,
  HEADER_TOOL_ICON_CLASS,
  HEADER_TOOL_LABEL_CLASS,
} from "./header-tool";
import { HeaderToolCount } from "./header-tool-count";
import {
  JOB_FINDER_SHORTCUTS_DIALOG_LABEL,
  JobFinderShortcutsDialog,
} from "./job-finder-shortcuts-dialog";

// The reset notice reads its state after the first screen, so its code (and
// the schema it checks that state with) loads then too.
const AiServicePausedLine = lazy(async () => ({
  default: (await import("../../needs-you/ai-service-paused-line"))
    .AiServicePausedLine,
}));
const StartupResetRecoveryBanner = lazy(async () => ({
  default: (await import("./startup-reset-recovery-banner"))
    .StartupResetRecoveryBanner,
}));
const CompanionUpdateBanner = lazy(async () => ({
  default: (await import("./companion-update-banner")).CompanionUpdateBanner,
}));

interface JobFinderShellProps {
  children: ReactNode;
  onNavigate?: (path: string) => void;
  platform: "darwin" | "linux" | "win32";
  /** Jobs per stage in the job store, for the list badges. */
  stageCounts?: JobStageCounts | null;
  /** Needs you cards (a question one answer covers is one) and applications to act on. */
  needsYouCount?: number;
  /** Applications those cards hold up; null until read. */
  needsYouBlocked?: number | null;
  /** Settings and setup state read at launch. */
  startupContext?: LaunchContext | null;
}

const screenRouteMap: Record<Exclude<JobFinderScreen, "profile">, string> = {
  home: "/job-finder/home",
  discovery: "/job-finder/discovery",
  "review-queue": "/job-finder/review-queue",
  applications: "/job-finder/applications",
  schedule: "/job-finder/schedule",
  actions: "/job-finder/actions",
  settings: "/job-finder/settings",
};

const screenLabelMap: Record<JobFinderScreen, string> = {
  home: "Home",
  profile: "Profile",
  discovery: "Find jobs",
  "review-queue": "Shortlisted",
  applications: "Applications",
  schedule: "Schedule",
  actions: "Needs you",
  settings: "Settings",
};

export const LOCKED_LAYOUT_SCREENS: readonly JobFinderScreen[] = [
  "profile",
  "discovery",
  "review-queue",
  "applications",
  // The agenda and calendar own their scrolling within the visible viewport.
  "schedule",
  "actions",
];

// The main window is frameless on Windows (`frame: !(isMac || isWindows)` in
// main/setup/window-shell.ts) and this header paints its own caption buttons,
// so there is no Window Controls Overlay and no `env(titlebar-area-*)` to read.
// The reserved width is therefore the exact width of the buttons rendered
// below: minimize (w-11) + maximize (w-11) + close (w-12) = 8.5rem.
const WINDOWS_CAPTION_CONTROLS_INSET = "8.5rem";
// macOS uses `titleBarStyle: "hiddenInset"`, so the native traffic lights are
// painted over the left edge of this header outside native fullscreen.
const MACOS_TRAFFIC_LIGHT_INSET = "5.5rem";
/**
 * Below this window width the sidebar is always the icon rail: one navigation
 * model at every width, never a strip of top tabs.
 */
export const SIDEBAR_RAIL_MAX_WIDTH_PX = 1199;
/**
 * 240px: the longest label in its selected (medium) weight beside the widest
 * scoped count, "Shortlisted" with "9,999 to review", fits on one line, so a
 * destination's name is never cut to "Shortlist…" by its count.
 */
export const SIDEBAR_EXPANDED_WIDTH = "15rem";
const SIDEBAR_RAIL_WIDTH = "3.75rem";

function useIsNarrowWindow(): boolean {
  const query = `(max-width: ${SIDEBAR_RAIL_MAX_WIDTH_PX}px)`;
  const [narrow, setNarrow] = useState(() => {
    try {
      return window.matchMedia?.(query).matches ?? false;
    } catch {
      return false;
    }
  });
  useEffect(() => {
    const list = window.matchMedia?.(query);
    if (!list) return undefined;
    const update = () => setNarrow(list.matches);
    update();
    list.addEventListener?.("change", update);
    return () => list.removeEventListener?.("change", update);
  }, [query]);
  return narrow;
}

export const SIDEBAR_COLLAPSED_STORAGE_KEY =
  "nestor.job-finder.sidebar-collapsed.v1";

/**
 * Inventory counts describe workspace volume and are the bare number: a plain
 * number beside a destination name means "this is how much is in there".
 * Attention counts describe work waiting on the user, so they are never bare —
 * they carry a filled marker and a noun ("2 to review"), because a bare
 * attention number beside "Companies" read as an inventory count and was wrong
 * by an order of magnitude.
 */
type ScreenCountKind = "attention" | "inventory";

/**
 * A destination count sits at the right edge of its row, in tabular figures,
 * with at least a fixed-width column so a count changing from 9 to 10 or
 * appearing at all never moves the label; a wider figure ("12,345") takes its
 * own room instead of running into the label. It follows the row's colour
 * (muted at rest).
 */
export const DESTINATION_COUNT_INLINE_LAYOUT_CLASS =
  "ml-auto min-w-9 shrink-0 justify-end text-current";
/**
 * A scoped count in words ("10 to review", "37 sent"): the same 12px tabular
 * figure as the inventory count beside it. If it ever outgrows the row, the
 * count's words give way (the row's tooltip and description keep them), never
 * the destination's name.
 */
export const DESTINATION_COUNT_SCOPED_CLASS =
  "ml-auto min-w-0 truncate text-xs tabular-nums text-current";
/**
 * The attention state (Needs you): the same slot, in the warning colours, so
 * "work waiting on you" is told apart from inventory before reading.
 */
export const DESTINATION_COUNT_ATTENTION_CLASS =
  "ml-auto inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-(--warning-surface) px-1.5 text-xs font-medium text-(--warning-text) tabular-nums";
/**
 * On the icon rail every count moves to its own line under the icon, inside
 * the 44px item: up to "9,999" (then "12.3k") fits without touching the
 * glyph or being cut by the rail's edge.
 */
export const DESTINATION_COUNT_RAIL_MARKER_LAYOUT_CLASS = "shrink-0 px-1.5";

/* ------------------------------------------------------------------------ *
 * Shell chrome.
 *
 * One navigation model at every width: a 48px header row and a left sidebar
 * that is a 240px list of one-line destinations, or a 60px icon rail below
 * 1200px and while the assistant is docked. There is no top-tab strip.
 * ------------------------------------------------------------------------ */

export const SHELL_HEADER_CLASS =
  "@container/shell-header relative z-50 h-12 shrink-0 overflow-visible border-b border-(--border-subtle) bg-(--shell-header-bg) sm:fixed sm:inset-x-0 sm:top-0";
export const SHELL_HEADER_GRID_CLASS =
  "job-finder-shell-grid grid h-12 grid-rows-[3rem] items-center overflow-visible pl-2 pr-2 sm:pl-3 sm:pr-3";
export const SHELL_BRAND_ROW_CLASS =
  "col-start-1 row-start-1 flex h-12 min-w-0 items-center";
export const SHELL_SIDEBAR_CLASS =
  "fixed bottom-0 left-0 top-12 z-40 hidden w-(--job-finder-side-width) overflow-hidden border-r border-(--border-subtle) bg-(--sidebar-bg) sm:block";
/**
 * One-line 36px destination: icon, label, right-aligned count. The row has no
 * colour transition of its own: selection changes in the same frame as the
 * page, so the row being left never keeps a fading tint beside the new page.
 */
export const SHELL_SIDEBAR_ROW_CLASS =
  "job-finder-sidebar-row relative inline-flex h-9 w-full min-w-0 max-w-full items-center gap-2.5 overflow-hidden rounded-(--radius-button) px-2.5 text-left text-sm font-normal text-foreground-soft outline-none focus-ring focus-visible:-outline-offset-2";
/**
 * An icon-only rail item (Home, Profile, Settings, the shortcuts and fold
 * controls): the expanded row's 36px height with the icon centred, so its
 * tint is a compact pill with no empty line under the glyph.
 */
export const SHELL_SIDEBAR_ROW_COLLAPSED_CLASS = "h-9 justify-center px-0";
/**
 * A rail item for a destination that carries a count: a 44px slot holding the
 * icon and its count stacked and centred. The slot keeps its height when the
 * count is zero or not yet loaded (the icon alone centres in it), so a count
 * arriving or clearing never moves the rows beneath.
 */
export const SHELL_SIDEBAR_ROW_COLLAPSED_COUNTED_CLASS =
  "h-11 flex-col justify-center gap-0.5 px-0 text-center";
/**
 * With a figure under the icon the stack sits 1px low: the figure's 16px line
 * leaves room under its digits that the glyph above does not, so centring the
 * boxes left the digits closer to the tint's foot than the icon to its top.
 * Inked, this is about 7px clear at both ends.
 */
export const SHELL_SIDEBAR_ROW_COLLAPSED_WITH_FIGURE_CLASS = "pt-0.5";
// The keyboard-shortcuts reference is one small square beside Settings at the
// foot of the sidebar: it opens a dialog, so it is not a destination row.
export const SHELL_SIDEBAR_SHORTCUTS_BUTTON_CLASS =
  "inline-flex size-9 shrink-0 items-center justify-center rounded-(--radius-button) text-foreground-soft outline-none transition-colors duration-(--duration-fast) focus-ring focus-visible:-outline-offset-2";
/**
 * Only the hover wash eases in (the transition is declared on `:hover`, so a
 * row the pointer is not on changes at once). Pointer-down is the press
 * wash, immediate and local: no bar, no weight, nothing selected until the
 * click lands.
 */
export const SHELL_SIDEBAR_ROW_INACTIVE_CLASS =
  "hover:bg-accent hover:text-foreground hover:transition-colors hover:duration-(--duration-fast) active:bg-pressed active:transition-none";
// The selected destination: accent tint, a 2px accent bar on the leading
// edge (drawn inside the box, so nothing moves), medium weight, accent icon.
// Identical in both themes.
export const SHELL_SIDEBAR_ROW_ACTIVE_CLASS =
  "bg-(--nav-active-surface) font-medium text-(--nav-active-foreground) [&>svg]:text-primary [&>span>svg]:text-primary";
/** The selected row's 2px leading bar, its own element so it can settle. */
export const SHELL_SIDEBAR_SELECTED_BAR_CLASS =
  "pointer-events-none absolute inset-y-0 left-0 w-0.5 bg-(--row-selected-bar)";
/**
 * The one detail when a destination is chosen: its bar grows from 70% to its
 * full height about its centre over 110 ms. Selection itself is already
 * whole; nothing travels between rows, and no page waits on it.
 */
export const SIDEBAR_SELECTED_BAR_SETTLE_FROM: Keyframe = {
  opacity: 1,
  transform: "scaleY(0.7)",
};
export const SIDEBAR_SELECTED_BAR_SETTLE_MS = 110;
/**
 * The fold control's feedback: its icon, already swapped to the new state,
 * settles from slightly small and faint. Only the icon moves, inside its
 * own button; the sidebar and the page have already changed.
 */
export const SIDEBAR_TOGGLE_SETTLE_FROM: Keyframe = {
  opacity: 0.5,
  transform: "scale(0.86)",
};
export const SIDEBAR_TOGGLE_SETTLE_MS = 120;

/**
 * A destination's name keeps its whole width: it never shrinks for the count
 * beside it, so it is never cut short ("Shortlist…"). The sidebar is sized so
 * every name fits beside its count.
 */
export const SIDEBAR_DESTINATION_LABEL_CLASS = "shrink-0 whitespace-nowrap";

export function SidebarDestinationLabel({
  label,
  collapsed,
}: {
  label: string;
  collapsed: boolean;
}) {
  return (
    <span
      className={cn(SIDEBAR_DESTINATION_LABEL_CLASS, collapsed && "sr-only")}
      data-sidebar-destination-label
    >
      {label}
    </span>
  );
}
export const SHELL_ROOT_CLASS =
  "flex h-dvh min-h-0 flex-col overflow-hidden text-foreground";
/**
 * Folding or opening the sidebar changes its width and the page's inset in
 * the same frame. Neither is eased: an eased width kept the sidebar and the
 * page out of step, cut labels and the Speed note mid-word, and made the
 * whole page reflow on every frame. The fold control's own icon settles
 * instead (SIDEBAR_TOGGLE_SETTLE_FROM).
 */
export const SHELL_CONTENT_CLASS =
  "flex min-h-0 min-w-0 flex-1 flex-col sm:pt-12 sm:pl-(--job-finder-side-width)";
export const SHELL_MAIN_SCROLLING_CLASS = cn(
  "relative min-h-0 min-w-0 flex-1 overflow-x-hidden outline-none",
  "screen-scroll-area overflow-y-auto px-4 [scrollbar-gutter:stable]",
  SHELL_SCROLLING_ROUTE_TOP_GUTTER_CLASS,
  SHELL_SCROLLING_ROUTE_BOTTOM_GUTTER_CLASS,
);
export const SHELL_MAIN_LOCKED_CLASS = cn(
  "relative min-h-0 min-w-0 flex-1 overflow-x-hidden outline-none",
  "overflow-hidden px-3 pb-3 pt-0 sm:px-4",
);
export const SHELL_ROUTE_CONTAINER_BASE_CLASS =
  "mx-auto w-full max-w-472 min-w-0";
/**
 * One vertical rhythm for every route root, declared by the wrapper so every
 * route root spends the same value.
 */
export const SHELL_ROUTE_SECTION_GAP_STYLE = {
  "--gap-route-section": "var(--gap-card)",
} as CSSProperties;

interface ScreenCountBadgeProps {
  count: number;
  kind: ScreenCountKind;
  /** Attention only: the noun that keeps the number from reading as inventory. */
  noun?: string | undefined;
  /** Collapsed rail: no room for the noun, marker treatment only. */
  markerOnly?: boolean | undefined;
}

let shellCountFormatter: Intl.NumberFormat | null = null;
function formatShellCount(count: number): string {
  if (count < 1000 && count > -1000) return String(count);
  shellCountFormatter ??= new Intl.NumberFormat("en-US");
  return shellCountFormatter.format(count);
}

export function ScreenCountBadge({
  count,
  kind,
  markerOnly,
  noun,
}: ScreenCountBadgeProps) {
  if (kind === "attention" && !markerOnly) {
    // The noun stays in the accessible name; the warning colours are what
    // tell a sighted reader this number is work waiting on them.
    return (
      <span aria-hidden="true" className={DESTINATION_COUNT_ATTENTION_CLASS}>
        {formatShellCount(count)}
        {noun ? <span className="sr-only"> {noun}</span> : null}
      </span>
    );
  }

  // On the 60px rail a four-digit figure ("5,429") filled the item edge to
  // edge and touched the active highlight: from 1,000 the rail says "5.4k"
  // (rounded to the nearest tenth, e.g. 2,085 -> "2.1k") with clear room each
  // side, and the exact figure stays in the rail button's HintTip.
  if (markerOnly && count >= 1000 && count < 10_000) {
    return (
      <span
        aria-hidden="true"
        className="inline-flex h-4 max-w-full shrink-0 items-center justify-center rounded-full px-1.5 text-xs leading-4 font-medium tabular-nums text-current"
        data-slot="count"
        data-variant="rail-marker"
      >
        {`${(Math.round(count / 100) / 10).toLocaleString()}k`}
      </span>
    );
  }

  // Inventory, and every count on the rail: the shared primitive owns the
  // shape. It is announced through the row's own accessible name, never twice.
  return (
    <Count
      aria-hidden="true"
      className={
        markerOnly
          ? DESTINATION_COUNT_RAIL_MARKER_LAYOUT_CLASS
          : DESTINATION_COUNT_INLINE_LAYOUT_CLASS
      }
      value={count}
      variant={markerOnly ? "rail-marker" : "inline"}
    />
  );
}

function getScreenAccessibleName(
  label: string,
  count: number | null,
  kind: ScreenCountKind,
  noun?: string,
): string {
  return kind === "attention" && count !== null && count > 0
    ? `${label}: ${formatShellCount(count)} ${noun ?? "need attention"}`
    : label;
}

/**
 * A destination count in words, exact and with what it counts ("2 to
 * review"): the row's accessible description and, with its label, its
 * tooltip, so a count that covers part of a screen says which part and a
 * rail figure shortened to "12.3k" has the exact number one hover away. The
 * accessible name stays the destination's own name.
 */
function describeScreenCount(screen: {
  count: number | null;
  countNoun?: string | undefined;
}): string | undefined {
  if (screen.count === null || screen.count <= 0) return undefined;
  return `${formatShellCount(screen.count)} ${screen.countNoun ?? ""}`.trimEnd();
}

export function getInitialSidebarCollapsedState(): boolean {
  try {
    return (
      window.localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) === "true"
    );
  } catch {
    return false;
  }
}

function getActiveScreen(pathname: string): JobFinderScreen {
  if (pathname === "/job-finder" || pathname === "/job-finder/") {
    return "home";
  }

  if (pathname.endsWith("/home")) {
    return "home";
  }

  if (pathname.endsWith("/discovery")) {
    return "discovery";
  }

  if (pathname.includes("/review-queue")) {
    return "review-queue";
  }

  if (pathname.endsWith("/applications")) {
    return "applications";
  }

  if (pathname.endsWith("/schedule")) {
    return "schedule";
  }

  if (pathname.endsWith("/actions")) {
    return "actions";
  }

  if (pathname.endsWith("/settings")) {
    return "settings";
  }

  return "profile";
}

// The search palette opens on Ctrl+K, never at launch: its code loads once
// the window is idle, so the first open is still immediate.
const loadGlobalSearchDialog = createSharedRouteLoader(async () => ({
  default: (await import("./job-finder-global-search"))
    .JobFinderGlobalSearchDialog,
}));
preloadWhenIdle([loadGlobalSearchDialog]);
const GlobalSearchDialog = lazyScreen(loadGlobalSearchDialog);

export function JobFinderShell({
  children,
  onNavigate,
  platform,
  stageCounts = null,
  needsYouCount = 0,
  needsYouBlocked = null,
  startupContext = null,
}: JobFinderShellProps) {
  const settings = startupContext?.settings ?? {};
  const profileSetupState = startupContext?.profileSetupState ?? null;
  const isMac = platform === "darwin";
  const isWindows = platform === "win32";
  const location = useLocation();
  const navigate = useNavigate();
  const stepHistory = useCallback(
    (step: -1 | 1) => {
      void navigate(step);
    },
    [navigate],
  );
  const mainRef = useRef<HTMLElement | null>(null);
  // Whether the person left the page scrolled. Writing a scroll position
  // forces a layout of the new screen, so a page already at the top is left
  // alone; scroll events land before the next frame's callbacks.
  const isMainScrolledRef = useRef(false);
  const routeContainerRef = useRef<HTMLDivElement | null>(null);
  const dragRegionStyle = { WebkitAppRegion: "drag" } as CSSProperties;
  const noDragRegionStyle = { WebkitAppRegion: "no-drag" } as CSSProperties;
  const [windowControlsState, setWindowControlsState] =
    useState<DesktopWindowControlsState>({
      isClosable: true,
      isFullScreen: false,
      isMaximized: false,
      isMinimizable: true,
    });
  // The live region is written directly: as state, the announcement re-rendered
  // the whole shell twice on every navigation.
  const routeAnnouncementRef = useRef<HTMLSpanElement | null>(null);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(
    getInitialSidebarCollapsedState,
  );
  const assistant = useAssistant();
  // Fold the side menu while the assistant is docked beside the page; the
  // person's own toggle (button or shortcut) always wins and is what is saved.
  const { notePersonToggledSideMenu } = useAssistantSideMenuCollapse({
    assistantOpen: assistant?.open ?? false,
    assistantWidth: assistant?.width ?? 0,
    enabled: collapsesSideMenuWithAssistant(settings),
    isSideMenuCollapsed: isSidebarCollapsed,
    setSideMenuCollapsed: setIsSidebarCollapsed,
  });
  const [isGlobalSearchOpen, setIsGlobalSearchOpen] = useState(false);
  const [globalSearchFocusRequest, setGlobalSearchFocusRequest] = useState(0);
  const [isShortcutsDialogOpen, setIsShortcutsDialogOpen] = useState(false);
  // Below 1200px the sidebar is always the rail; the person's own saved
  // preference applies again once the window is wide enough.
  const isNarrowWindow = useIsNarrowWindow();
  const isRail = isSidebarCollapsed || isNarrowWindow;
  const activeScreen = useMemo(
    () => getActiveScreen(location.pathname),
    [location.pathname],
  );
  // Optimistic destination highlight set immediately on click so sidebar
  // selection and its accent bar commit on Frame 0 (0ms), cleared once the
  // router commits `location.pathname` (or after a short safety fallback).
  const [pendingScreen, setPendingScreen] = useState<JobFinderScreen | null>(
    null,
  );
  const pendingPathRef = useRef<string | null>(null);
  const feedbackMarkedPathRef = useRef<string | null>(null);
  const displayedScreen = pendingScreen ?? activeScreen;

  useEffect(() => {
    setPendingScreen(null);
    pendingPathRef.current = null;
  }, [location.pathname]);

  useEffect(() => {
    if (!pendingScreen) return undefined;
    const pendingPath = pendingPathRef.current;
    if (pendingPath) {
      feedbackMarkedPathRef.current = pendingPath;
      try {
        globalThis.performance?.mark?.(
          `job-finder:route:${pendingPath}:feedback-committed`,
        );
      } catch {
        // Navigation timing is diagnostic only and must never block routing.
      }
    }
    const fallbackTimer = window.setTimeout(() => {
      setPendingScreen(null);
      pendingPathRef.current = null;
    }, 1500);
    return () => {
      window.clearTimeout(fallbackTimer);
    };
  }, [pendingScreen]);

  const activeScreenLabel = screenLabelMap[activeScreen];
  const usesLockedScreenLayout = useMemo(
    () => LOCKED_LAYOUT_SCREENS.includes(activeScreen),
    [activeScreen],
  );
  interface ShellScreenDefinition {
    id: string;
    label: string;
    count: number | null;
    countKind: ScreenCountKind;
    /** What the count counts ("to review"): its description and tooltip. */
    countNoun?: string | undefined;
    /**
     * The count covers part of its screen (Shortlisted's To review tab,
     * Applications' sent ones): the full sidebar shows the noun at rest
     * ("2 to review"), so it never reads as the screen's whole total.
     */
    countScoped?: boolean;
    /**
     * The destination carries a count, even while it is zero or loading:
     * its rail item keeps the taller slot with room for the figure.
     */
    carriesCount?: boolean;
    icon: LucideIcon;
  }

  // Every badge is the job store's own count for the list its destination
  // shows, so a badge and its page cannot disagree.
  const screenDefinitions = useMemo<readonly ShellScreenDefinition[]>(() => {
    return [
      {
        id: "home",
        label: "Home",
        count: null,
        countKind: "inventory",
        icon: House,
      },
      {
        id: "profile",
        label: "Profile",
        count: null,
        countKind: "inventory",
        icon: UserRound,
      },
      {
        id: "discovery",
        label: "Find jobs",
        count: toDestinationBadgeCount(stageCounts?.found ?? 0),
        countKind: "inventory",
        countNoun: "found",
        carriesCount: true,
        icon: Compass,
      },
      {
        id: "review-queue",
        label: "Shortlisted",
        // Unapproved shortlisted jobs still waiting for review (excluding ones
        // already handed off to Apply unless Aggressive approval is due).
        count: toDestinationBadgeCount(
          stageCounts?.shortlistedToReview ?? stageCounts?.shortlisted ?? 0,
        ),
        countKind: "inventory",
        countNoun: "to review",
        carriesCount: true,
        countScoped: true,
        icon: ClipboardCheck,
      },
      {
        id: "applications",
        label: "Applications",
        // Every sent application, at any hiring stage and archived or not:
        // the same count, from the same rule, as Home's "sent in all".
        count: toDestinationBadgeCount(
          stageCounts?.sentInAll ?? stageCounts?.applied ?? 0,
        ),
        countKind: "inventory",
        // "sent", as Home's "407 sent in all": Applications' "All" chip also
        // counts unsent, queued and failed ones, so "total" read as a
        // contradiction of it.
        countNoun: "sent",
        carriesCount: true,
        countScoped: true,
        icon: FileText,
      },
      {
        id: "schedule",
        label: "Schedule",
        // Every open entry still ahead, the agenda's dated rows: "this week"
        // misread on a Sunday night, and passed ones are never counted.
        count: toDestinationBadgeCount(stageCounts?.scheduleThisWeek ?? 0),
        countKind: "inventory",
        countNoun: "upcoming",
        carriesCount: true,
        countScoped: true,
        icon: CalendarDays,
      },
      {
        id: "actions",
        label: "Needs you",
        count: toDestinationBadgeCount(needsYouCount),
        countKind: "attention",
        countNoun: "unresolved",
        carriesCount: true,
        icon: BellRing,
      },
      {
        id: "settings",
        label: "Settings",
        count: null,
        countKind: "inventory",
        icon: Settings,
      },
    ];
  }, [stageCounts, needsYouCount]);

  const actionScreen = screenDefinitions.find(
    (screen) => screen.id === "actions",
  );
  const primaryScreens = useMemo(
    () =>
      screenDefinitions.filter((screen) =>
        [
          "home",
          "profile",
          "discovery",
          "review-queue",
          "applications",
          "schedule",
        ].includes(screen.id),
      ),
    [screenDefinitions],
  );
  // The sidebar's scrolling list is the journey alone. Settings is not a step
  // of it, so it is pinned at the foot of the sidebar with the
  // keyboard-shortcuts reference beside it, outside the scroll region.
  const settingsScreen = screenDefinitions.find(
    (screen) => screen.id === "settings",
  );
  const sidebarGroups = [
    {
      label: "Your job search",
      screens: primaryScreens,
    },
  ];

  // The chosen row highlights on Frame 0 (optimistically on click, or on
  // router commit for programmatic navigation) and its bar settles. Only a
  // change of destination plays it: not the first frame, not folding the
  // sidebar, and never under Reduce Motion (animateIn checks).
  const sidebarRef = useRef<HTMLElement | null>(null);
  const settledActiveScreenRef = useRef(displayedScreen);
  useLayoutEffect(() => {
    if (settledActiveScreenRef.current === displayedScreen) return;
    settledActiveScreenRef.current = displayedScreen;
    animateIn(
      sidebarRef.current?.querySelector(
        '[aria-current="page"] > [data-sidebar-selected-bar]',
      ),
      SIDEBAR_SELECTED_BAR_SETTLE_FROM,
      SIDEBAR_SELECTED_BAR_SETTLE_MS,
    );
  }, [displayedScreen]);

  // A fold the person asked for gets its feedback on the control they used.
  // The assistant folding the menu, or a narrow window, changes it silently.
  const sidebarToggledByPersonRef = useRef(false);
  useLayoutEffect(() => {
    if (!sidebarToggledByPersonRef.current) return;
    sidebarToggledByPersonRef.current = false;
    animateIn(
      sidebarRef.current?.querySelector(
        "[data-job-finder-sidebar-toggle] > svg",
      ),
      SIDEBAR_TOGGLE_SETTLE_FROM,
      SIDEBAR_TOGGLE_SETTLE_MS,
    );
  }, [isSidebarCollapsed]);

  useLayoutEffect(() => {
    const main = mainRef.current;
    // A destination section owns its focus and scroll position. Resetting the
    // shell after it mounts would send an anchored Settings link back to top.
    const hasDestinationAnchor = Boolean(location.hash);
    document.title = `${activeScreenLabel} | Job Finder | Nestor`;
    const announcement = routeAnnouncementRef.current;
    if (announcement) announcement.textContent = "";
    if (!hasDestinationAnchor && main && (isMainScrolledRef.current || main.scrollTop > 0)) {
      main.scrollTop = 0;
      main.scrollTo({ top: 0, behavior: "instant" });
      isMainScrolledRef.current = false;
    }

    // Focus and narrow-viewport reflow run inside the next animation frame
    // rather than forcing a synchronous full-document layout flush before the
    // new route paints.
    const frame = window.requestAnimationFrame(() => {
      if (!hasDestinationAnchor) {
        if (main && (isMainScrolledRef.current || main.scrollTop > 0)) {
          main.scrollTop = 0;
          main.scrollTo({ top: 0, behavior: "instant" });
          isMainScrolledRef.current = false;
        }
        const focused = document.activeElement;
        const focusInShownMain =
          focused instanceof HTMLElement &&
          focused !== main &&
          Boolean(main?.contains(focused)) &&
          !focused.closest('[data-kept-route="hidden"]');
        const focusInDialog =
          focused instanceof HTMLElement &&
          Boolean(focused.closest('[aria-modal="true"], [role="dialog"]'));
        if (!focusInShownMain && !focusInDialog) {
          main?.focus({ preventScroll: true });
        }
        const usesNarrowShellReflow =
          window.matchMedia?.("(max-width: 639px)").matches ?? false;
        if (usesNarrowShellReflow) {
          main?.scrollIntoView({ block: "start" });
        }
      }
      if (feedbackMarkedPathRef.current === location.pathname) {
        feedbackMarkedPathRef.current = null;
      } else {
        try {
          globalThis.performance?.mark?.(
            `job-finder:route:${location.pathname}:feedback-committed`,
          );
        } catch {
          // Navigation timing is diagnostic only and must never block routing.
        }
      }
      if (announcement)
        announcement.textContent = `${activeScreenLabel} opened.`;
    });

    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [activeScreenLabel, location.hash, location.pathname]);

  useEffect(() => {
    let cancelled = false;

    const unsubscribe = window.nestor.window.onControlsStateChange(
      (controlsState) => {
        if (!cancelled) {
          setWindowControlsState(controlsState);
        }
      },
    );

    void window.nestor.window
      .getControlsState()
      .then((controlsState) => {
        if (!cancelled) {
          setWindowControlsState(controlsState);
        }
      })
      .catch(() => {
        // Keep the initial fallback state when the window bridge is unavailable.
      });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  async function runWindowAction(
    action: () => Promise<DesktopWindowControlsState>,
  ): Promise<void> {
    try {
      const nextControlsState = await action();
      setWindowControlsState(nextControlsState);
    } catch {
      // Keep the current controls state if the desktop action fails.
    }
  }

  function minimizeWindow() {
    void runWindowAction(() => window.nestor.window.minimize());
  }

  function toggleWindowExpand() {
    void runWindowAction(() => window.nestor.window.toggleMaximize());
  }

  function closeWindow() {
    void window.nestor.window.close();
  }

  function handleScreenChange(nextScreen: string) {
    // Clicking any left-rail destination yields an open Browser Peek sheet and
    // reveals the destination page in narrow Assistant mode.
    assistant?.setNarrowView("page");
    const browser = window.nestor?.browser;
    if (browser) {
      void browser
        .getState()
        .then((sheet) => {
          if (
            sheet &&
            sheet.phase !== "closed" &&
            sheet.presentation !== "minimized"
          ) {
            return browser.command({ type: "minimize" });
          }
          return undefined;
        })
        .catch(() => undefined);
    }

    const nextPath =
      nextScreen === "profile"
        ? profileSetupState
          ? getDefaultProfileRoute(profileSetupState)
          : "/job-finder/profile"
        : screenRouteMap[nextScreen as Exclude<JobFinderScreen, "profile">];

    const nextPathname = nextPath.split(/[?#]/, 1)[0] ?? nextPath;
    try {
      globalThis.performance?.mark?.(
        `job-finder:route:${nextPathname}:navigation-start`,
      );
    } catch {
      // Navigation timing is diagnostic only and must never block routing.
    }

    const nextScreenId = nextScreen as JobFinderScreen;
    if (nextScreenId !== activeScreen) {
      pendingPathRef.current = nextPathname;
      setPendingScreen(nextScreenId);
    }

    // Navigation runs in a transition so the optimistic sidebar highlight
    // paints on Frame 0 before the destination subtree commits.
    if (onNavigate) {
      onNavigate(nextPath);
    } else {
      startTransition(() => {
        void navigate(nextPath);
      });
    }
  }

  // The switch's only destination: the other module. Selecting the module the
  // user is already in is a no-op inside the control itself.
  function handleModuleSelect(moduleName: SuiteModule) {
    if (moduleName === "job-finder") {
      return;
    }

    if (onNavigate) {
      onNavigate("/live-assistant");
      return;
    }

    void navigate("/live-assistant");
  }

  function toggleSidebar() {
    sidebarToggledByPersonRef.current = true;
    notePersonToggledSideMenu();
    setIsSidebarCollapsed((current) => {
      const next = !current;
      try {
        window.localStorage.setItem(
          SIDEBAR_COLLAPSED_STORAGE_KEY,
          String(next),
        );
      } catch {
        // The layout still works when persistence is unavailable.
      }
      return next;
    });
  }

  function openGlobalSearch() {
    setIsGlobalSearchOpen(true);
    setGlobalSearchFocusRequest((request) => request + 1);
  }

  function openShortcutsDialog() {
    setIsShortcutsDialogOpen(true);
  }

  function handleGlobalSearchNavigate(entry: JobFinderGlobalSearchEntry) {
    if (onNavigate) {
      onNavigate(entry.href);
      return;
    }
    void navigate(entry.href);
  }

  // One row treatment for every sidebar destination, so Settings at the foot
  // cannot drift from the journey rows. On the rail the label moves into a
  // tooltip and the count onto its own line under the glyph.
  function renderSidebarDestination(screen: ShellScreenDefinition) {
    const isActive = displayedScreen === screen.id;
    const countDescription = describeScreenCount(screen);
    const hasTooltip = isRail || Boolean(countDescription);
    const row = (
      <button
        aria-current={isActive ? "page" : undefined}
        aria-label={getScreenAccessibleName(
          screen.label,
          screen.count,
          screen.countKind,
          screen.countNoun,
        )}
        className={cn(
          SHELL_SIDEBAR_ROW_CLASS,
          isRail &&
            (screen.carriesCount
              ? SHELL_SIDEBAR_ROW_COLLAPSED_COUNTED_CLASS
              : SHELL_SIDEBAR_ROW_COLLAPSED_CLASS),
          isRail &&
            screen.count !== null &&
            SHELL_SIDEBAR_ROW_COLLAPSED_WITH_FIGURE_CLASS,
          isActive
            ? SHELL_SIDEBAR_ROW_ACTIVE_CLASS
            : SHELL_SIDEBAR_ROW_INACTIVE_CLASS,
        )}
        key={hasTooltip ? undefined : screen.id}
        onClick={() => handleScreenChange(screen.id)}
        // Inventory counts say what they count; attention counts already
        // do in their name.
        aria-description={
          screen.countKind === "inventory" ? countDescription : undefined
        }
        type="button"
      >
        {isActive ? (
          <span
            aria-hidden="true"
            className={SHELL_SIDEBAR_SELECTED_BAR_CLASS}
            data-sidebar-selected-bar
          />
        ) : null}
        <screen.icon aria-hidden="true" className="size-4 shrink-0" />
        {isRail && screen.count !== null ? (
          // The count's line under the icon. Without a count there is no
          // line, and the icon centres in its item.
          <span className="flex h-4 w-full justify-center" data-rail-count>
            <ScreenCountBadge
              count={screen.count}
              kind={screen.countKind}
              markerOnly
              noun={screen.countNoun}
            />
          </span>
        ) : null}
        <SidebarDestinationLabel collapsed={isRail} label={screen.label} />
        {!isRail && screen.count !== null && screen.countScoped ? (
          // The scope in words at rest: "2 to review", "1 sent".
          <span
            aria-hidden="true"
            className={DESTINATION_COUNT_SCOPED_CLASS}
            data-sidebar-count-scoped
          >
            {formatShellCount(screen.count)}{" "}
            <span className="text-foreground-soft">{screen.countNoun}</span>
          </span>
        ) : !isRail && screen.count !== null ? (
          <ScreenCountBadge
            count={screen.count}
            kind={screen.countKind}
            markerOnly={false}
            noun={screen.countNoun}
          />
        ) : null}
      </button>
    );
    if (!hasTooltip) return row;
    if (isRail) {
      return (
        <HintTip
          content={
            countDescription
              ? `${screen.label} · ${countDescription}`
              : screen.label
          }
          delayDuration={0}
          key={screen.id}
          side="right"
        >
          {row}
        </HintTip>
      );
    }
    return (
      <HintTip
        content={`${screen.label} · ${countDescription}`}
        key={screen.id}
        side="right"
      >
        {row}
      </HintTip>
    );
  }

  useJobFinderShellShortcuts({
    isOverlayOpen: isGlobalSearchOpen || isShortcutsDialogOpen,
    isSearchOpen: isGlobalSearchOpen,
    onOpenGlobalSearch: openGlobalSearch,
    onOpenShortcuts: openShortcutsDialog,
    ...(assistant ? { onToggleAssistant: assistant.toggle } : {}),
    onToggleSidebar: toggleSidebar,
  });
  useHistoryNavigationShortcuts(stepHistory);
  // Scroll areas show their thumb while they scroll (styles/globals.css).
  useEffect(() => installScrollActivity(), []);
  useEffect(
    // A clicked "Search finished" notice opens the screen it is about.
    () =>
      window.nestor?.jobFinder?.onOpenRoute?.((route) => void navigate(route)),
    [navigate],
  );

  const sideWidth = isRail ? SIDEBAR_RAIL_WIDTH : SIDEBAR_EXPANDED_WIDTH;
  useLayoutEffect(() => {
    const updateSideWidth = () => {
      const hidden = window.matchMedia?.("(max-width: 639px)").matches ?? false;
      document.documentElement.style.setProperty(
        "--job-finder-side-width",
        hidden ? "0px" : sideWidth,
      );
    };
    updateSideWidth();
    window.addEventListener("resize", updateSideWidth);
    return () => {
      window.removeEventListener("resize", updateSideWidth);
      document.documentElement.style.removeProperty("--job-finder-side-width");
    };
  }, [sideWidth]);
  const needsYouBadge = actionScreen?.count ?? 0;
  const needsYouActive = displayedScreen === "actions";
  const needsYouHint =
    needsYouBadge > 0
      ? `Needs you: ${needsYouBadge.toLocaleString()} unresolved${
          needsYouBlocked
            ? ` · ${needsYouBlocked.toLocaleString()} ${needsYouBlocked === 1 ? "application" : "applications"} waiting`
            : ""
        }`
      : "Needs you — nothing waiting on you";

  return (
    <div
      data-job-finder-shell
      data-sidebar-collapsed={isRail ? "true" : "false"}
      className={cn(SHELL_ROOT_CLASS, `platform-${platform}`)}
      style={
        {
          "--job-finder-side-width": sideWidth,
        } as CSSProperties
      }
    >
      {/* The first thing Tab reaches, and the only way past the chrome
          without walking it. Visible only while focused. */}
      <button
        className="sr-only z-[100] rounded-(--radius-button) bg-popover px-4 py-2 text-(length:--text-small) font-medium text-foreground shadow-lg outline-none focus-ring focus-visible:not-sr-only focus-visible:fixed focus-visible:left-3 focus-visible:top-3"
        data-job-finder-skip-to-content
        onClick={() => {
          const main = mainRef.current;
          if (!main) return;
          main.focus();
          main.scrollTo?.({ top: 0 });
        }}
        type="button"
      >
        Skip to the page
      </button>
      <header
        data-job-finder-shell-header
        className={SHELL_HEADER_CLASS}
        style={dragRegionStyle}
      >
        <div className={SHELL_HEADER_GRID_CLASS}>
          <div
            className={SHELL_BRAND_ROW_CLASS}
            data-desktop-brand
            style={{
              ...dragRegionStyle,
              // Keep clear of the macOS traffic lights in normal and
              // maximized windows, then reclaim the space in native fullscreen.
              paddingInlineStart:
                isMac && !windowControlsState.isFullScreen
                  ? MACOS_TRAFFIC_LIGHT_INSET
                  : undefined,
            }}
          >
            <div
              className="flex min-w-0 items-center"
              data-desktop-brand-region
            >
              <JobFinderShellBrand
                moduleSwitch={{
                  onSelectModule: handleModuleSelect,
                  style: noDragRegionStyle,
                }}
              />
            </div>
          </div>

          {/* The header tools: quiet ghost buttons of fixed width, icons only
              below 75rem of header (1200px at default text) with the name
              in a tooltip. Activity's and Needs you's counts follow their
              label (header-tool.ts). */}
          <div
            aria-label="Notifications and actions"
            // Above the brand row: in a window narrower than the app's
            // own minimum (zoomed text), the brand's words can run under
            // the tools, and the tools must still take the click.
            className="relative z-10 col-start-2 row-start-1 flex h-12 min-w-0 items-center justify-end gap-1.5"
            data-header-tools
            role="group"
            style={{
              ...noDragRegionStyle,
              // 8px between the last tool and the window's edge.
              marginInlineEnd: isWindows
                ? WINDOWS_CAPTION_CONTROLS_INSET
                : "0.5rem",
            }}
          >
            <HintTip
              content={JOB_FINDER_GLOBAL_SEARCH_LABEL}
              shortcut={
                isMac
                  ? "⌘ K"
                  : formatJobFinderShortcutCombo("mod+k", platform)
              }
              side="bottom"
            >
              <button
                aria-keyshortcuts={getJobFinderAriaKeyshortcuts(
                  "mod+k",
                  platform,
                )}
                aria-label={JOB_FINDER_GLOBAL_SEARCH_LABEL}
                className={HEADER_TOOL_CLASS}
                onClick={openGlobalSearch}
                type="button"
              >
                <Search aria-hidden="true" className="size-4 shrink-0" />
                <span className={HEADER_TOOL_LABEL_CLASS}>Search</span>
                {/* macOS renders native symbol keycaps cleanly as ⌘ K without "+";
                    Windows/Linux keeps Ctrl + K. */}
                <span
                  aria-hidden="true"
                  className="hidden items-center gap-0.5 @min-[75rem]/shell-header:inline-flex"
                >
                  {getJobFinderShortcutKeycaps("mod+k", platform).map(
                    (keycap, index) => (
                      <span
                        className="inline-flex items-center gap-0.5"
                        key={keycap}
                      >
                        {index > 0 && !isMac ? (
                          <span className="text-xs leading-4 text-muted-foreground">
                            +
                          </span>
                        ) : null}
                        <kbd className="rounded-(--radius-small) border border-(--border-subtle) px-1 text-xs leading-4 font-normal text-muted-foreground">
                          {keycap}
                        </kbd>
                      </span>
                    ),
                  )}
                </span>
              </button>
            </HintTip>
            <JobFinderTaskCenter
              onNavigate={(path) => {
                if (onNavigate) {
                  onNavigate(path);
                } else {
                  void navigate(path);
                }
              }}
            />
            <AssistantToggle platform={platform} />
            <BrowserPeek
              routeKey={`${location.pathname}${location.search}`}
              onOpenNeed={(taskId, applicationId) =>
                void navigate(itemDetailsRoute(taskId, applicationId))
              }
              onRecordSend={() => {
                void navigate("/job-finder/applications");
              }}
              onOpenApplication={(jobId) => {
                void navigate(`/job-finder/applications?jobId=${jobId}`);
              }}
              chromeInsetStart={
                isMac && !windowControlsState.isFullScreen
                  ? MACOS_TRAFFIC_LIGHT_INSET
                  : undefined
              }
              hasUnresolvedAttention={needsYouCount > 0}
            />
            {actionScreen ? (
              <HintTip content={needsYouHint} side="bottom">
                <button
                  aria-current={needsYouActive ? "page" : undefined}
                  aria-label={`Needs you: ${needsYouBadge} unresolved`}
                  data-count={needsYouBadge}
                  data-testid="header-needs-you-badge"
                  className={cn(
                    HEADER_TOOL_CLASS,
                    needsYouActive && HEADER_TOOL_ACTIVE_CLASS,
                  )}
                  onClick={() => handleScreenChange("actions")}
                  type="button"
                >
                  {/* The count follows the label in the button's row, so
                      the bell stays whole at any count. */}
                  <span className={HEADER_TOOL_ICON_CLASS}>
                    <BellRing aria-hidden="true" className="size-4 shrink-0" />
                  </span>
                  <span className={HEADER_TOOL_LABEL_CLASS}>Needs you</span>
                  <HeaderToolCount count={needsYouBadge} tone="attention" />
                </button>
              </HintTip>
            ) : null}
          </div>
        </div>
      </header>
      {/* The caption buttons this frameless window paints itself stay usable
          above every overlay, as the native macOS traffic lights do. They
          live outside #root, which the browser sheet makes inert, and above
          the Assistant, which takes the full window height beside the sheet. */}
      {isWindows && typeof document !== "undefined"
        ? createPortal(
            <div
              className="fixed right-0 top-0 z-[150] flex h-12 items-stretch"
              data-window-controls
              role="group"
              aria-label="Window controls"
              style={noDragRegionStyle}
            >
              <Button
                aria-label="Minimize window"
                className="h-full w-11 rounded-none border-0 bg-transparent p-0 text-muted-foreground shadow-none hover:bg-accent hover:text-foreground"
                disabled={!windowControlsState.isMinimizable}
                onClick={minimizeWindow}
                size="icon-xs"
                type="button"
                variant="ghost"
              >
                <Minus className="size-3.5" />
              </Button>
              <Button
                aria-label={
                  windowControlsState.isMaximized
                    ? "Restore window"
                    : "Maximize window"
                }
                className="h-full w-11 rounded-none border-0 bg-transparent p-0 text-muted-foreground shadow-none hover:bg-accent hover:text-foreground"
                onClick={toggleWindowExpand}
                size="icon-xs"
                type="button"
                variant="ghost"
              >
                <Square className="size-3.5" />
              </Button>
              <Button
                aria-label="Close window"
                className="h-full w-12 rounded-none border-0 bg-transparent p-0 text-muted-foreground shadow-none hover:bg-(--button-close-hover) hover:text-primary-fill-foreground"
                disabled={!windowControlsState.isClosable}
                onClick={closeWindow}
                size="icon-xs"
                type="button"
                variant="ghost"
              >
                <X className="size-3.5" />
              </Button>
            </div>,
            document.body,
          )
        : null}

      <aside
        aria-label="Job Finder sidebar"
        // The sidebar owns its own vertical scrolling: at short window heights
        // the journey is taller than the column, and a clipped list hides
        // real destinations. The pinned foot stays out of that scroller.
        className={SHELL_SIDEBAR_CLASS}
        data-job-finder-sidebar
        ref={sidebarRef}
      >
        <div
          className="flex h-full min-h-0 flex-col px-2 py-2"
          // Expanded, the menu is laid out at exactly the sidebar's inner
          // width, so no label is ever cut short ("Fin…").
          style={
            isRail
              ? undefined
              : { width: `calc(${SIDEBAR_EXPANDED_WIDTH} - 1px)` }
          }
        >
          {/* The destinations' box. The one-time Speed note lies over its
              free foot, above Settings, so its arrival never changes the
              list's height or moves a row. */}
          <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
            <nav
              aria-label="Job Finder sidebar destinations"
              data-scroll-gutter="none"
              className="-m-1 grid min-h-0 min-w-0 flex-1 content-start gap-0.5 overflow-x-hidden overflow-y-auto overscroll-contain p-1"
              data-job-finder-sidebar-scroll-region
            >
              {sidebarGroups.map((group) => (
                <section
                  key={group.label}
                  aria-label={group.label}
                  className={cn(
                    "grid min-w-0 gap-0.5",
                    isRail && "overflow-visible",
                  )}
                  role="group"
                >
                  {group.screens.map((screen) =>
                    renderSidebarDestination(screen),
                  )}
                </section>
              ))}
            </nav>
            <SpeedTip collapsed={isRail} />
          </div>
          <div
            aria-label="Workspace"
            className={cn(
              "mt-2 flex min-w-0 shrink-0 border-t border-(--border-subtle) pt-2",
              isRail ? "flex-col gap-0.5" : "items-center gap-0.5",
            )}
            data-job-finder-sidebar-footer
            role="group"
          >
            <div className={cn("min-w-0", !isRail && "flex-1")}>
              {settingsScreen ? renderSidebarDestination(settingsScreen) : null}
            </div>
            <Tooltip delayDuration={0}>
              <TooltipTrigger asChild>
                <button
                  aria-keyshortcuts={getJobFinderAriaKeyshortcuts(
                    "?",
                    platform,
                  )}
                  aria-label={JOB_FINDER_SHORTCUTS_DIALOG_LABEL}
                  className={cn(
                    isRail
                      ? cn(
                          SHELL_SIDEBAR_ROW_CLASS,
                          SHELL_SIDEBAR_ROW_COLLAPSED_CLASS,
                        )
                      : SHELL_SIDEBAR_SHORTCUTS_BUTTON_CLASS,
                    SHELL_SIDEBAR_ROW_INACTIVE_CLASS,
                  )}
                  data-job-finder-sidebar-shortcuts-entry
                  onClick={openShortcutsDialog}
                  type="button"
                >
                  <Keyboard aria-hidden="true" className="size-4 shrink-0" />
                  <span className="sr-only">
                    {JOB_FINDER_SHORTCUTS_DIALOG_LABEL}
                  </span>
                </button>
              </TooltipTrigger>
              <TooltipContent side={isRail ? "right" : "top"}>
                {`${JOB_FINDER_SHORTCUTS_DIALOG_LABEL} · ?`}
              </TooltipContent>
            </Tooltip>
            {/* The fold control. Below 1200px the rail is the only layout, so
                the control is not offered there. */}
            {isNarrowWindow ? null : (
              <Tooltip delayDuration={0}>
                <TooltipTrigger asChild>
                  <button
                    aria-keyshortcuts={getJobFinderAriaKeyshortcuts(
                      "mod+b",
                      platform,
                    )}
                    aria-label={
                      isSidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"
                    }
                    className={cn(
                      isRail
                        ? cn(
                            SHELL_SIDEBAR_ROW_CLASS,
                            SHELL_SIDEBAR_ROW_COLLAPSED_CLASS,
                          )
                        : SHELL_SIDEBAR_SHORTCUTS_BUTTON_CLASS,
                      SHELL_SIDEBAR_ROW_INACTIVE_CLASS,
                    )}
                    data-job-finder-sidebar-toggle
                    onClick={toggleSidebar}
                    type="button"
                  >
                    {isSidebarCollapsed ? (
                      <PanelLeftOpen
                        aria-hidden="true"
                        className="size-4 shrink-0"
                      />
                    ) : (
                      <PanelLeftClose
                        aria-hidden="true"
                        className="size-4 shrink-0"
                      />
                    )}
                  </button>
                </TooltipTrigger>
                <TooltipContent side={isRail ? "right" : "top"}>
                  {`${isSidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"} · ${formatJobFinderShortcutCombo("mod+b", platform)}`}
                </TooltipContent>
              </Tooltip>
            )}
          </div>
        </div>
      </aside>

      {isGlobalSearchOpen ? (
        <Suspense fallback={null}>
          <GlobalSearchDialog
            entries={SCREEN_ENTRIES}
            searchMore={searchSavedJobs}
            focusRequest={globalSearchFocusRequest}
            onClose={() => setIsGlobalSearchOpen(false)}
            onNavigate={handleGlobalSearchNavigate}
          />
        </Suspense>
      ) : null}

      <JobFinderShortcutsDialog
        onClose={() => setIsShortcutsDialogOpen(false)}
        open={isShortcutsDialogOpen}
        platform={platform}
      />

      <span
        aria-atomic="true"
        aria-live="polite"
        className="sr-only"
        ref={routeAnnouncementRef}
        role="status"
      />

      {/* Content passes under the fixed header with no seam; the mask is
          opaque across exactly the shell's 12px top gutter and stops there. */}
      <div
        aria-hidden="true"
        className={cn(
          "pointer-events-none fixed right-0 top-12 left-(--job-finder-side-width) z-30 hidden sm:block",
          SHELL_HEADER_MASK_HEIGHT_CLASS,
          "bg-(--background)",
        )}
        data-job-finder-shell-header-mask
      />
      {/* The assistant docks on the right; the content gives it its width
          instead of being covered (ADR 0037). */}
      <AssistantSidebarSlot />
      <div
        className={SHELL_CONTENT_CLASS}
        data-job-finder-shell-content
        style={{
          paddingRight: "var(--assistant-sidebar-reserved, 0px)",
          // With enlarged text a toast takes a band below the content
          // instead of covering it (components/ui/toast.tsx).
          paddingBottom: "var(--toast-band, 0px)",
        }}
      >
        <main
          aria-label={activeScreenLabel}
          className={
            usesLockedScreenLayout
              ? SHELL_MAIN_LOCKED_CLASS
              : SHELL_MAIN_SCROLLING_CLASS
          }
          onScroll={(event) => {
            isMainScrolledRef.current = event.currentTarget.scrollTop > 0;
          }}
          ref={mainRef}
          tabIndex={-1}
        >
          <div
            className={cn(
              SHELL_ROUTE_CONTAINER_BASE_CLASS,
              usesLockedScreenLayout
                ? "flex h-full min-h-0 flex-col"
                : "min-h-full",
            )}
            data-job-finder-route-container
            ref={routeContainerRef}
            style={SHELL_ROUTE_SECTION_GAP_STYLE}
          >
            {/* Shell-wide notices sit in their own row above the screen. On a
                locked screen the screen gets only the height left below them,
                so a notice never pushes the screen past the window and gets
                scrolled under the header. */}
            <div
              className={cn(
                "grid shrink-0 gap-3 pb-3 empty:hidden",
                usesLockedScreenLayout && "pt-3",
              )}
              data-shell-notices
            >
              <Suspense fallback={null}>
                <StartupResetRecoveryBanner key={location.pathname} />
                <CompanionUpdateBanner />
                <AiServicePausedLine />
              </Suspense>
            </div>
            {/* Each screen mounts fresh per path inside the outlet, except
                the kept lists, so the container itself is not keyed. The
                wrapper is always rendered (layout-transparent on scrolling
                screens) so switching between locked and scrolling screens
                never re-parents, and so never remounts, the kept routes. */}
            <div
              className={
                usesLockedScreenLayout
                  ? "relative isolate flex min-h-0 flex-1 flex-col"
                  : "contents"
              }
              data-shell-screen-slot
            >
              {children}
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}
