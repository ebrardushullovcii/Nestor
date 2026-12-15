import { WorkspaceHeader } from "@renderer/components/workspace/workspace-header";
import {
  WorkspaceFrame,
  SHELL_CONTENT_CLASS,
} from "@renderer/components/workspace/workspace-frame";
import {
  WorkspaceSidebar,
  SidebarDestination,
} from "@renderer/components/workspace/workspace-sidebar";
import { useWorkspaceSidebar } from "@renderer/components/workspace/use-workspace-sidebar";
import { lazy, Suspense, type CSSProperties, type ReactNode } from "react";
import { animateIn, ENTER_FROM_BELOW } from "@renderer/lib/motion";
import { BrowserPeek } from "./browser-peek";
import { AssistantSidebarSlot } from "../assistant/assistant-sidebar-slot";
import { SpeedTip } from "./speed-tip";
import { AssistantToggle } from "../assistant/assistant-toggle";
import { useAssistant } from "../assistant/assistant-provider";
import { useAssistantSideMenuCollapse } from "../assistant/use-assistant-side-menu-collapse";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  BellRing,
  ClipboardCheck,
  Compass,
  FileText,
  House,
  Search,
  Settings,
  UserRound,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type {
  JobStageCounts,
  LaunchContext,
  SuiteModule,
} from "@nestor/contracts";
import { collapsesSideMenuWithAssistant } from "@nestor/contracts";
import { useLocation, useNavigate } from "react-router-dom";
import { Count } from "@renderer/components/ui/count";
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
import {
  HEADER_TOOL_ACTIVE_CLASS,
  HEADER_TOOL_CLASS,
  HEADER_TOOL_ICON_CLASS,
  HEADER_TOOL_LABEL_CLASS,
} from "./header-tool";
import { HeaderToolCount } from "./header-tool-count";
import { JobFinderShortcutsDialog } from "./job-finder-shortcuts-dialog";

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

interface JobFinderShellProps {
  children: ReactNode;
  onNavigate?: (path: string) => void;
  platform: "darwin" | "linux" | "win32";
  /** Jobs per stage in the job store, for the list badges. */
  stageCounts?: JobStageCounts | null;
  needsYouCount?: number;
  /** Settings and setup state read at launch. */
  startupContext?: LaunchContext | null;
}

const screenRouteMap: Record<Exclude<JobFinderScreen, "profile">, string> = {
  home: "/job-finder/home",
  discovery: "/job-finder/discovery",
  "review-queue": "/job-finder/review-queue",
  applications: "/job-finder/applications",
  actions: "/job-finder/actions",
  settings: "/job-finder/settings",
};

const screenLabelMap: Record<JobFinderScreen, string> = {
  home: "Home",
  profile: "Profile",
  discovery: "Find jobs",
  "review-queue": "Shortlisted",
  applications: "Applications",
  actions: "Needs you",
  settings: "Settings",
};

export const LOCKED_LAYOUT_SCREENS: readonly JobFinderScreen[] = [
  "profile",
  "discovery",
  "review-queue",
  "applications",
  "actions",
];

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
 * the 44px item: two and three digits and "999+" fit without touching the
 * glyph or being cut by the rail's edge.
 */
export const DESTINATION_COUNT_RAIL_MARKER_LAYOUT_CLASS = "shrink-0";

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
        {count.toLocaleString("en-US")}
        {noun ? <span className="sr-only"> {noun}</span> : null}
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
    ? `${label}: ${count.toLocaleString()} ${noun ?? "need attention"}`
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
  return `${screen.count.toLocaleString()} ${screen.countNoun ?? ""}`.trimEnd();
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
const GlobalSearchDialog = lazyScreen(loadGlobalSearchDialog);

export function JobFinderShell({
  children,
  onNavigate,
  platform,
  stageCounts = null,
  needsYouCount = 0,
  startupContext = null,
}: JobFinderShellProps) {
  useEffect(() => preloadWhenIdle([loadGlobalSearchDialog]), []);
  const settings = startupContext?.settings ?? {};
  const profileSetupState = startupContext?.profileSetupState ?? null;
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
  const enteredPathRef = useRef(location.pathname);
  // The live region is written directly: as state, the announcement re-rendered
  // the whole shell twice on every navigation.
  const routeAnnouncementRef = useRef<HTMLSpanElement | null>(null);
  const sidebar = useWorkspaceSidebar(SIDEBAR_COLLAPSED_STORAGE_KEY);
  const isRail = sidebar.rail;
  const assistant = useAssistant();
  // Fold the side menu while the assistant is docked beside the page; the
  // person's own toggle (button or shortcut) always wins and is what is saved.
  const { notePersonToggledSideMenu } = useAssistantSideMenuCollapse({
    assistantOpen: assistant?.open ?? false,
    assistantWidth: assistant?.width ?? 0,
    enabled: collapsesSideMenuWithAssistant(settings),
    isSideMenuCollapsed: sidebar.collapsed,
    setSideMenuCollapsed: sidebar.setCollapsed,
  });
  const [isGlobalSearchOpen, setIsGlobalSearchOpen] = useState(false);
  const [globalSearchFocusRequest, setGlobalSearchFocusRequest] = useState(0);
  const [isShortcutsDialogOpen, setIsShortcutsDialogOpen] = useState(false);
  const activeScreen = useMemo(
    () => getActiveScreen(location.pathname),
    [location.pathname],
  );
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
        icon: Compass,
      },
      {
        id: "review-queue",
        label: "Shortlisted",
        // The screen's "To review" tab; approved resumes are its other tab.
        count: toDestinationBadgeCount(stageCounts?.shortlisted ?? 0),
        countKind: "inventory",
        countNoun: "to review",
        countScoped: true,
        icon: ClipboardCheck,
      },
      {
        id: "applications",
        label: "Applications",
        // Sent applications; the screen's All also counts ones still
        // being prepared.
        count: toDestinationBadgeCount(stageCounts?.applied ?? 0),
        countKind: "inventory",
        countNoun: "sent",
        countScoped: true,
        icon: FileText,
      },
      {
        id: "actions",
        label: "Needs you",
        count: toDestinationBadgeCount(needsYouCount),
        countKind: "attention",
        countNoun: "unresolved",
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
  useLayoutEffect(() => {
    const main = mainRef.current;
    // A destination section owns its focus and scroll position. Resetting the
    // shell after it mounts would send an anchored Settings link back to top.
    const hasDestinationAnchor = Boolean(location.hash);
    const usesNarrowShellReflow =
      window.matchMedia?.("(max-width: 639px)").matches ?? false;
    document.title = `${activeScreenLabel} | Job Finder | Nestor`;
    const announcement = routeAnnouncementRef.current;
    if (announcement) announcement.textContent = "";
    if (!hasDestinationAnchor) {
      if (isMainScrolledRef.current) main?.scrollTo({ top: 0 });
      main?.focus({ preventScroll: true });
    }
    if (usesNarrowShellReflow && !hasDestinationAnchor) {
      main?.scrollIntoView({ block: "start" });
    }
    // The new screen is already there; it settles in over 160 ms.
    if (enteredPathRef.current !== location.pathname) {
      enteredPathRef.current = location.pathname;
      animateIn(routeContainerRef.current, ENTER_FROM_BELOW);
    }

    const frame = window.requestAnimationFrame(() => {
      if (!hasDestinationAnchor && isMainScrolledRef.current) {
        main?.scrollTo({ top: 0 });
      }
      try {
        globalThis.performance?.mark?.(
          `job-finder:route:${location.pathname}:feedback-committed`,
        );
      } catch {
        // Navigation timing is diagnostic only and must never block routing.
      }
      if (announcement)
        announcement.textContent = `${activeScreenLabel} opened.`;
    });

    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [activeScreenLabel, location.hash, location.pathname]);

  function handleScreenChange(nextScreen: string) {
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

    // Straight to the screen in one commit. Every screen's code is fetched
    // ahead of time, and a cold one shows its own opening surface, so a
    // transition only made each click wait while React rendered in slices.
    if (onNavigate) {
      onNavigate(nextPath);
    } else {
      void navigate(nextPath);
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
    notePersonToggledSideMenu();
    sidebar.toggle();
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

  function renderSidebarDestination(screen: ShellScreenDefinition) {
    return (
      <SidebarDestination
        key={screen.id}
        rail={isRail}
        active={activeScreen === screen.id}
        label={screen.label}
        icon={screen.icon}
        accessibleName={getScreenAccessibleName(
          screen.label,
          screen.count,
          screen.countKind,
          screen.countNoun,
        )}
        description={describeScreenCount(screen)}
        onSelect={() => handleScreenChange(screen.id)}
      >
        {screen.count === null ? null : !isRail && screen.countScoped ? (
          <span
            aria-hidden="true"
            className={DESTINATION_COUNT_SCOPED_CLASS}
            data-sidebar-count-scoped
          >
            {screen.count.toLocaleString("en-US")}{" "}
            <span className="text-foreground-soft">{screen.countNoun}</span>
          </span>
        ) : (
          <ScreenCountBadge
            count={screen.count}
            kind={screen.countKind}
            markerOnly={isRail}
            noun={screen.countNoun}
          />
        )}
      </SidebarDestination>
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
  useEffect(
    // A clicked "Search finished" notice opens the screen it is about.
    () =>
      window.nestor?.jobFinder?.onOpenRoute?.((route) => void navigate(route)),
    [navigate],
  );

  const needsYouBadge = actionScreen?.count ?? 0;
  const needsYouActive = activeScreen === "actions";

  return (
    <WorkspaceFrame
      activeModule="job-finder"
      platform={platform}
      rail={isRail}
      mainRef={mainRef}
    >
      <WorkspaceHeader
        platform={platform}
        activeModule="job-finder"
        onSelectModule={handleModuleSelect}
        renderTools={(chromeInsetStart) => (
          <>
            <button
              aria-keyshortcuts={getJobFinderAriaKeyshortcuts(
                "mod+k",
                platform,
              )}
              aria-label={JOB_FINDER_GLOBAL_SEARCH_LABEL}
              className={HEADER_TOOL_CLASS}
              onClick={openGlobalSearch}
              title={`${JOB_FINDER_GLOBAL_SEARCH_LABEL} (${formatJobFinderShortcutCombo("mod+k", platform)})`}
              type="button"
            >
              <Search aria-hidden="true" className="size-4 shrink-0" />
              <span className={HEADER_TOOL_LABEL_CLASS}>Search</span>
              {/* Key chips joined by "+", as every shortcut is written. */}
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
                      {index > 0 ? (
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
              onRecordSend={() => {
                void navigate("/job-finder/applications");
              }}
              onOpenApplication={(jobId) => {
                void navigate(`/job-finder/applications?jobId=${jobId}`);
              }}
              chromeInsetStart={chromeInsetStart}
              hasUnresolvedAttention={needsYouCount > 0}
            />
            {actionScreen ? (
              <button
                aria-current={needsYouActive ? "page" : undefined}
                aria-label={`Needs you: ${needsYouBadge} unresolved`}
                className={cn(
                  HEADER_TOOL_CLASS,
                  needsYouActive && HEADER_TOOL_ACTIVE_CLASS,
                )}
                onClick={() => handleScreenChange("actions")}
                title={`Needs you: ${needsYouBadge} unresolved`}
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
            ) : null}
          </>
        )}
      />
      <WorkspaceSidebar
        activeModule="job-finder"
        platform={platform}
        rail={isRail}
        narrow={sidebar.narrow}
        group="Your job search"
        settings={
          settingsScreen ? renderSidebarDestination(settingsScreen) : null
        }
        onOpenShortcuts={openShortcutsDialog}
        onToggle={toggleSidebar}
      >
        {primaryScreens.map(renderSidebarDestination)}
      </WorkspaceSidebar>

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
          "pointer-events-none fixed right-0 top-12 left-(--workspace-side-width) z-30 hidden sm:block",
          SHELL_HEADER_MASK_HEIGHT_CLASS,
          "bg-(--background)",
        )}
        data-job-finder-shell-header-mask
      />
      {/* The assistant docks on the right; the content gives it its width
          instead of being covered (ADR 0037). */}
      <AssistantSidebarSlot />
      <SpeedTip />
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
              usesLockedScreenLayout ? "h-full min-h-0" : "min-h-full",
            )}
            data-job-finder-route-container
            ref={routeContainerRef}
            style={SHELL_ROUTE_SECTION_GAP_STYLE}
          >
            {/* Each screen mounts fresh per path inside the outlet, except
                the kept lists, so the container itself is not keyed. */}
            <Suspense fallback={null}>
              <StartupResetRecoveryBanner key={location.pathname} />
              <AiServicePausedLine />
            </Suspense>
            {children}
          </div>
        </main>
      </div>
    </WorkspaceFrame>
  );
}
