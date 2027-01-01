import { startTransition, useEffect, useMemo, useRef, useState } from "react";

import type { LaunchContext, SuiteModule } from "@nestor/contracts";

import type { JobFinderScreen } from "../shared/job-finder-types";

import type { JobFinderGlobalSearchEntry } from "../search/search-entries";

import { getDefaultProfileRoute } from "../shared/job-finder-utils";

import type { NavigateFunction, Location } from "react-router-dom";

import type { useAssistant } from "../shared/tools/assistant-provider";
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

const LOCKED_LAYOUT_SCREENS: readonly JobFinderScreen[] = [
  "profile",
  "discovery",
  "review-queue",
  "applications",
  // The agenda and calendar own their scrolling within the visible viewport.
  "schedule",
  "actions",
];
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

export function useShellNavigation({
  location,
  navigate,
  onNavigate,
  assistant,
  profileSetupState,
}: {
  location: Location;
  navigate: NavigateFunction;
  onNavigate: ((path: string) => void) | undefined;
  assistant: ReturnType<typeof useAssistant>;
  profileSetupState: LaunchContext["profileSetupState"] | null;
}) {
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
  // Settings is a popup over the screen that was showing, so that screen
  // keeps its layout. Launched straight into Settings, it is Home.
  const [screenBehind, setScreenBehind] = useState<JobFinderScreen>("home");
  if (activeScreen !== "settings" && activeScreen !== screenBehind)
    setScreenBehind(activeScreen);
  const usesLockedScreenLayout = LOCKED_LAYOUT_SCREENS.includes(
    activeScreen === "settings" ? screenBehind : activeScreen,
  );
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
  function handleGlobalSearchNavigate(entry: JobFinderGlobalSearchEntry) {
    if (onNavigate) {
      onNavigate(entry.href);
      return;
    }
    void navigate(entry.href);
  }

  return {
    activeScreenLabel,
    usesLockedScreenLayout,
    displayedScreen,
    feedbackMarkedPathRef,
    handleScreenChange,
    handleGlobalSearchNavigate,
    handleModuleSelect,
  };
}
