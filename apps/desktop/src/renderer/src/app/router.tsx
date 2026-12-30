import { readStoredAppearanceTheme } from "@renderer/lib/theme";
import { useLaunchReads } from "@renderer/features/job-finder/shared/launch-reads";
import { Navigate, createHashRouter } from "react-router-dom";
import { lazy, Suspense, useEffect, type ReactNode } from "react";
import {
  createSharedRouteLoader,
  lazyScreen,
  preloadWhenIdle,
} from "@renderer/lib/lazy-screen";
import {
  JobFinderPage,
  JobFinderProfileRoute,
  JobFinderProfileSetupRoute,
  JobFinderRouteErrorBoundary,
  JobFinderSettingsRoute,
} from "../pages/job-finder-page";
import {
  JobFinderHomeRoute,
  profileScreenLoaders,
  JobDefaults,
} from "../pages/job-finder-page-routes";

// Home is in the startup bundle; the other store screens are their own
// chunks, fetched once the window is idle or on the first visit.
const loadFindJobsScreen = createSharedRouteLoader(async () => ({
  default: (await import("@renderer/features/job-finder/find-jobs/find-jobs-screen"))
    .FindJobsScreen,
}));
const loadShortlistedScreen = createSharedRouteLoader(async () => ({
  default: (await import("@renderer/features/job-finder/shortlisted/shortlisted-screen"))
    .ShortlistedScreen,
}));
const loadNeedsYouScreen = createSharedRouteLoader(async () => ({
  default: (await import("@renderer/features/job-finder/needs-you/needs-you-screen"))
    .NeedsYouScreen,
}));
const loadApplicationsScreen = createSharedRouteLoader(async () => ({
  default: (await import("@renderer/features/job-finder/applications/applications-screen"))
    .ApplicationsScreen,
}));
const loadScheduleScreen = createSharedRouteLoader(async () => ({
  default: (await import("@renderer/features/job-finder/schedule")).ScheduleScreen,
}));

function JobFinderWorkspace() {
  useEffect(
    () =>
      preloadWhenIdle([
        loadFindJobsScreen,
        loadShortlistedScreen,
        loadApplicationsScreen,
        loadScheduleScreen,
        loadNeedsYouScreen,
        ...profileScreenLoaders,
      ]),
    [],
  );
  return <JobFinderPage />;
}

const FindJobsScreen = lazyScreen(loadFindJobsScreen);
const ShortlistedScreen = lazyScreen(loadShortlistedScreen);
const NeedsYouScreen = lazyScreen(loadNeedsYouScreen);
const ApplicationsScreen = lazyScreen(loadApplicationsScreen);
const ScheduleScreen = lazyScreen(loadScheduleScreen);

const loadLiveAssistantPage = () =>
  import("../features/live-assistant/live-assistant-page");
const LiveAssistantPage = lazy(async () => ({
  default: (await loadLiveAssistantPage()).LiveAssistantPage,
}));

function LiveAssistantWorkspace() {
  const appearance =
    useLaunchReads().context?.settings?.appearanceTheme ??
    readStoredAppearanceTheme() ??
    "system";
  return (
    <LiveAssistantPage appearance={appearance} jobSettings={<JobDefaults />} />
  );
}

function withLiveAssistantFallback(element: ReactNode) {
  return (
    <Suspense
      fallback={
        <main className="grid min-h-full place-items-center" role="status">
          Loading Live Assistant
        </main>
      }
    >
      {element}
    </Suspense>
  );
}

export const appRouter = createHashRouter([
  {
    // Straight to Home: "/job-finder" lands on its index redirect, which
    // renders nothing for a frame once the loaded shell mounts, so the page
    // area went blank between the opening shell and Home.
    path: "/",
    element: <Navigate replace to="/job-finder/home" />,
  },
  {
    path: "/live-assistant",
    element: withLiveAssistantFallback(<LiveAssistantWorkspace />),
  },
  {
    path: "/job-finder",
    errorElement: <JobFinderRouteErrorBoundary scope="app" />,
    element: <JobFinderWorkspace />,
    children: [
      {
        index: true,
        element: <Navigate replace to="home" />,
      },
      {
        path: "home",
        errorElement: <JobFinderRouteErrorBoundary scope="route" />,
        element: <JobFinderHomeRoute />,
      },
      {
        path: "profile",
        errorElement: <JobFinderRouteErrorBoundary scope="route" />,
        element: <JobFinderProfileRoute />,
      },
      {
        path: "profile/setup",
        errorElement: <JobFinderRouteErrorBoundary scope="route" />,
        element: <JobFinderProfileSetupRoute />,
      },
      {
        path: "discovery",
        errorElement: <JobFinderRouteErrorBoundary scope="route" />,
        element: <FindJobsScreen />,
      },
      {
        path: "review-queue",
        errorElement: <JobFinderRouteErrorBoundary scope="route" />,
        element: <ShortlistedScreen />,
      },
      {
        path: "actions",
        errorElement: <JobFinderRouteErrorBoundary scope="route" />,
        element: <NeedsYouScreen />,
      },
      {
        path: "applications",
        errorElement: <JobFinderRouteErrorBoundary scope="route" />,
        element: <ApplicationsScreen />,
      },
      {
        path: "schedule",
        errorElement: <JobFinderRouteErrorBoundary scope="route" />,
        element: <ScheduleScreen />,
      },
      {
        // The former Documents destination. Its files live under Profile ›
        // Files now; old links and saved routes land there.
        path: "documents",
        element: <Navigate replace to="/job-finder/profile?section=files" />,
      },
      {
        path: "settings",
        errorElement: <JobFinderRouteErrorBoundary scope="route" />,
        element: <JobFinderSettingsRoute />,
      },
    ],
  },
  {
    path: "*",
    element: <Navigate replace to="/job-finder/home" />,
  },
]);
