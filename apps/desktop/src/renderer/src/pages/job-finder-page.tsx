import { desktopPlatform } from "@renderer/components/workspace/platform";
import { useStageCounts } from "@renderer/features/job-finder/lists/status/use-stage-counts";
import {
  useNeedsYouBlocked,
  useNeedsYouCount,
} from "@renderer/features/job-finder/shared/notices/use-needs-you-count";
import { AssistantProvider } from "@renderer/features/job-finder/shared/tools/assistant-provider";
import { JobFinderShell } from "@renderer/features/job-finder/shell/job-finder-shell";
import {
  startLaunchReads,
  useLaunchReads,
} from "@renderer/features/job-finder/shared/launch-reads";
import { RouteSkeleton } from "@renderer/features/job-finder/lists/status/route-skeleton";
import { ThemeProvider } from "@renderer/app/theme-provider";
import {
  CalendarDays,
  ClipboardCheck,
  Compass,
  FileText,
  House,
  Settings,
  UserRound,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { memo, startTransition, useCallback, useEffect, useRef } from "react";
import type { ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { markGuidedSetupAutoOpenSpent } from "@renderer/features/job-finder/setup/guided-setup-auto-open";
import { useDismissToastsOnScreenChange } from "@renderer/components/ui/toast";
import { readStoredAppearanceTheme } from "@renderer/lib/theme";
import { JobFinderWindowCloseGuard } from "./job-finder-window-close-guard";
import { JobFinderKeptRoutesOutlet } from "./job-finder-kept-routes";

export {
  JobFinderHomeRoute,
  JobFinderProfileRoute,
  JobFinderProfileSetupRoute,
  JobFinderRouteErrorBoundary,
  JobFinderSettingsRoute,
} from "./job-finder-page-routes";

/**
 * Exactly one window-close responder stays mounted across every render state
 * of this page (loading, both post-ready error branches, loaded shell). It is
 * always the stable first child of the returned tree, so React preserves its
 * subscription and any parked close dialog across branch switches instead of
 * tearing the handshake down mid-decision.
 */
function withJobFinderWindowCloseGuard(content: ReactNode): ReactNode {
  return (
    <>
      <JobFinderWindowCloseGuard />
      {content}
    </>
  );
}

function markJobFinderTiming(markName: string, startMarkName?: string) {
  const performanceApi = globalThis.performance;
  if (!performanceApi?.mark) {
    return;
  }

  performanceApi.mark(markName);
  if (startMarkName && performanceApi.measure) {
    try {
      performanceApi.measure(markName, startMarkName, markName);
    } catch {
      // Performance diagnostics must never affect rendering or navigation.
    }
  }
}

function JobFinderRouteReadyMarker() {
  const location = useLocation();

  useEffect(() => {
    const routePath = location.pathname;
    const routeMark = `job-finder:route:${routePath}:meaningful-paint`;
    markJobFinderTiming(
      routeMark,
      `job-finder:route:${routePath}:navigation-start`,
    );
  }, [location.pathname]);

  return null;
}

const openingShellPrimaryDestinations: readonly {
  icon: LucideIcon;
  label: string;
  path: string;
}[] = [
  { icon: House, label: "Home", path: "/job-finder/home" },
  { icon: UserRound, label: "Profile", path: "/job-finder/profile" },
  { icon: Compass, label: "Find jobs", path: "/job-finder/discovery" },
  {
    icon: ClipboardCheck,
    label: "Shortlisted",
    path: "/job-finder/review-queue",
  },
  {
    icon: FileText,
    label: "Applications",
    path: "/job-finder/applications",
  },
  { icon: CalendarDays, label: "Schedule", path: "/job-finder/schedule" },
];
const openingShellFooterDestinations: readonly {
  icon: LucideIcon;
  label: string;
  path: string;
}[] = [
  {
    icon: Settings,
    label: "Settings",
    path: "/job-finder/settings",
  },
];

const openingShellAllDestinations = [
  ...openingShellPrimaryDestinations,
  ...openingShellFooterDestinations,
];

const INITIAL_PLATFORM = desktopPlatform();

function getOpeningRouteLabel(pathname: string): string {
  return (
    openingShellAllDestinations.find((destination) =>
      pathname.startsWith(destination.path),
    )?.label ?? "Home"
  );
}

// The first frame's rows are asked for before React renders anything.
startLaunchReads();

export {};

const MemoizedJobFinderShell = memo(JobFinderShell);
function JobFinderPageOutlet() {
  const location = useLocation();
  return (
    <JobFinderKeptRoutesOutlet
      context={null}
      fallback={
        <RouteSkeleton
          pathname={location.pathname}
          title={getOpeningRouteLabel(location.pathname)}
        />
      }
      readyMarker={<JobFinderRouteReadyMarker />}
    />
  );
}

// Outlet reads its context independently. Updating the inspected row no longer
// sends a new children prop through the shell and its workspace-wide summaries.
const jobFinderPageOutlet = <JobFinderPageOutlet />;

export function JobFinderPage() {
  const location = useLocation();
  const navigate = useNavigate();
  // A toast is news about the screen it was raised on (ADR 0042); it does
  // not follow the person to the next one. It lives here, above the shell's
  // route container, which remounts its content for every screen.
  useDismissToastsOnScreenChange(location.pathname);
  const stageCounts = useStageCounts();
  const needsYouCount = useNeedsYouCount();
  const needsYouBlocked = useNeedsYouBlocked();
  const startupContext = useLaunchReads().context;
  const shellMarkedRef = useRef(false);

  // Route switches run in a transition so optimistic sidebar highlight paints
  // on Frame 0 (0ms) without waiting on heavy destination subtree work.
  const navigateDirectly = useCallback(
    (path: string) => {
      startTransition(() => {
        void navigate(path);
      });
    },
    [navigate],
  );

  useEffect(() => {
    if (shellMarkedRef.current) return;
    shellMarkedRef.current = true;
    markJobFinderTiming("job-finder:shell:mounted");
  }, []);

  useEffect(() => {
    // A deep link already chose the first screen. Going Home after that
    // is deliberate, even if Home has never mounted in this session.
    if (!["/job-finder", "/job-finder/", "/job-finder/home"].includes(location.pathname))
      markGuidedSetupAutoOpenSpent();
    markJobFinderTiming(`job-finder:route:${location.pathname}:committed`);
  }, [location.pathname]);

  return withJobFinderWindowCloseGuard(
    <ThemeProvider
      // Until the settings are read, the theme of last time: no flash at start.
      preference={
        startupContext?.settings?.appearanceTheme ??
        readStoredAppearanceTheme() ??
        "system"
      }
    >
      <AssistantProvider>
        <MemoizedJobFinderShell
          needsYouBlocked={needsYouBlocked}
          needsYouCount={needsYouCount}
          onNavigate={navigateDirectly}
          platform={INITIAL_PLATFORM}
          stageCounts={stageCounts}
          startupContext={startupContext}
        >
          {jobFinderPageOutlet}
        </MemoizedJobFinderShell>
      </AssistantProvider>
      {/* The window-close responder is mounted once by
          withJobFinderWindowCloseGuard above this tree. */}
    </ThemeProvider>,
  );
}
