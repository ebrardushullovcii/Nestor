import { Suspense, useCallback, useContext, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { createSharedRouteLoader, lazyScreen } from "@renderer/lib/lazy-screen";
import { JobFinderRouteErrorBoundary } from "./job-finder-route-error-boundary";
import {
  SETTINGS_RETURN_STATE,
  SettingsUnderlayContext,
} from "./job-finder-kept-routes";
import { WorkspaceSettings } from "@renderer/components/workspace/workspace-settings";
import type { SettingsSectionId } from "@renderer/features/live-assistant/settings/settings-screen";
import { useLaunchReads } from "@renderer/features/job-finder/lib/launch-reads";
import { useEffectWhileKeptRouteShown } from "@renderer/features/job-finder/lib/kept-route-visibility";
import {
  markGuidedSetupAutoOpenSpent,
  shouldAutoOpenGuidedSetup,
} from "@renderer/features/job-finder/components/profile/setup/guided-setup-auto-open";
import { HomeScreen } from "@renderer/features/home/home-screen";

// Profile, setup and Settings are their own chunks, fetched once the window
// is idle or on the first visit, whichever comes first.
const loadProfileSetupScreen = createSharedRouteLoader(async () => ({
  default: (
    await import("@renderer/features/profile-store/stored-profile-setup-screen")
  ).StoredProfileSetupScreen,
}));
const loadProfileScreen = createSharedRouteLoader(async () => ({
  default: (
    await import("@renderer/features/profile-store/stored-profile-screen")
  ).StoredProfileScreen,
}));
const loadSettingsScreen = createSharedRouteLoader(async () => ({
  default: (
    await import("@renderer/features/profile-store/stored-settings-screen")
  ).StoredSettingsScreen,
}));

export const profileScreenLoaders = [
  loadProfileScreen,
  loadSettingsScreen,
  loadProfileSetupScreen,
];

const StoredProfileScreen = lazyScreen(loadProfileScreen);
const ProfileSetupScreen = lazyScreen(loadProfileSetupScreen);
const StoredSettingsScreen = lazyScreen(loadSettingsScreen);
const StoredCallSettings = lazyScreen(
  createSharedRouteLoader(async () => {
    const [{ LiveDefaults }, { SettingsScreen }, { useLiveStore }] =
      await Promise.all([
        import("@renderer/features/live-assistant/settings/live-defaults"),
        import("@renderer/features/live-assistant/settings/settings-screen"),
        import("@renderer/features/live-assistant/state/live-store"),
      ]);
    // LiveDefaults draws these settings as a page. In the popup they take the
    // layout they have in Live Assistant's own; its loading and error lines
    // stay.
    function CallSettings() {
      const snapshot = useLiveStore();
      const [section, select] = useState<SettingsSectionId>("audio");
      if (snapshot.status !== "ready")
        return (
          <div className="p-5 text-sm text-muted-foreground">
            <LiveDefaults />
          </div>
        );
      const { view } = snapshot;
      return (
        <SettingsScreen
          modal
          active={!!view.session}
          settings={view.settings}
          status={view.status}
          section={section}
          select={select}
        />
      );
    }
    return { default: CallSettings };
  }),
);

// The popup's frame is already up while a side's code loads, so only the
// inside waits.
const settingsLoading = (
  <p className="p-5 text-sm text-muted-foreground" role="status">
    Loading settings…
  </p>
);

/** Job Finder's side of the Settings popup, in either workspace. */
export function JobDefaults() {
  return (
    <Suspense fallback={settingsLoading}>
      <StoredSettingsScreen />
    </Suspense>
  );
}

function CallDefaults() {
  return (
    <Suspense fallback={settingsLoading}>
      <StoredCallSettings />
    </Suspense>
  );
}

export { JobFinderRouteErrorBoundary };

export function JobFinderHomeRoute() {
  // Home opens before Profile, so setup state comes from the launch read.
  // A workspace the launch read could not read leaves setup unknown, and
  // Home stays.
  const launched = useLaunchReads().context;
  const navigate = useNavigate();
  const shouldRedirect = Boolean(
    launched &&
    launched.workspace !== "unreadable" &&
    shouldAutoOpenGuidedSetup(launched.profileSetupState),
  );
  const [redirecting, setRedirecting] = useState(shouldRedirect);

  // A workspace that has not started setup opens guided setup directly; Home
  // is one screen of hallway before it. Run the one-shot redirect inside
  // useEffectWhileKeptRouteShown so the kept Home route never stays frozen on a
  // spent <Navigate /> when the person returns to Home from setup.
  useEffectWhileKeptRouteShown(() => {
    if (
      launched &&
      launched.workspace !== "unreadable" &&
      shouldAutoOpenGuidedSetup(launched.profileSetupState)
    ) {
      markGuidedSetupAutoOpenSpent();
      setRedirecting(true);
      void navigate("/job-finder/profile/setup", { replace: true });
      return;
    }
    if (redirecting) {
      setRedirecting(false);
    }
  }, [launched, navigate, redirecting]);

  if (redirecting || shouldRedirect) {
    return null;
  }
  return <HomeScreen />;
}

export function JobFinderProfileRoute() {
  return <StoredProfileScreen />;
}

export function JobFinderProfileSetupRoute() {
  return <ProfileSetupScreen />;
}

/** Settings is a popup over the screen the person was on, at its own URL. */
export function JobFinderSettingsRoute() {
  const location = useLocation();
  const { pathname, search, hash } = useContext(SettingsUnderlayContext);
  const navigate = useNavigate();
  const close = useCallback(() => {
    void navigate(
      { pathname, search, hash },
      { replace: true, state: SETTINGS_RETURN_STATE },
    );
  }, [navigate, pathname, search, hash]);
  return (
    <WorkspaceSettings
      close={close}
      defaultScope="jobs"
      request={location.key + location.hash}
      jobs={<JobDefaults />}
      calls={<CallDefaults />}
    />
  );
}
