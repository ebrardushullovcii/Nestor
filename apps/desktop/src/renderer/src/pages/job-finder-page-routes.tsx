import { useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  createSharedRouteLoader,
  lazyScreen,
  preloadWhenIdle,
} from "@renderer/lib/lazy-screen";
import { JobFinderRouteErrorBoundary } from "./job-finder-route-error-boundary";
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

preloadWhenIdle([
  loadProfileScreen,
  loadSettingsScreen,
  loadProfileSetupScreen,
]);

const StoredProfileScreen = lazyScreen(loadProfileScreen);
const ProfileSetupScreen = lazyScreen(loadProfileSetupScreen);
const SettingsScreen = lazyScreen(loadSettingsScreen);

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

export function JobFinderSettingsRoute() {
  return <SettingsScreen />;
}
