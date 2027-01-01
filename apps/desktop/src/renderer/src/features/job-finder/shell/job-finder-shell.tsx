import { type ReactNode } from "react";

import { useAssistant } from "../shared/tools/assistant-provider";

import { useCallback } from "react";

import type { JobStageCounts, LaunchContext } from "@nestor/contracts";

import { useLocation, useNavigate } from "react-router-dom";

import { useJobFinderShellShortcuts } from "./use-job-finder-shell-shortcuts";
import { useHistoryNavigationShortcuts } from "@renderer/components/workspace/use-history-navigation-shortcuts";

import { WorkspaceFrame } from "@renderer/components/workspace/workspace-frame";
import { ShellSidebar } from "./shell-sidebar";
import { ShellHeader } from "./shell-header";
import { ShellContent } from "./shell-content";
import { useShellNavigation } from "./use-shell-navigation";
import { useShellDestinations } from "./shell-destinations";
import { useShellRouteFocus, useShellRouteRefs } from "./shell-route-focus";
import {
  useShellSidebar,
  useShellSidebarFeedback,
  useSidebarPortalInset,
  toggleSidebarPreference,
} from "./use-shell-sidebar";
import {
  useShellWindowControls,
  ShellWindowControls,
} from "./shell-window-controls";
import { useShellDialogs, ShellDialogs } from "./use-shell-dialogs";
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
  const isWindows = platform === "win32";
  const location = useLocation();
  const navigate = useNavigate();
  const stepHistory = useCallback(
    (step: -1 | 1) => {
      void navigate(step);
    },
    [navigate],
  );

  const routeRefs = useShellRouteRefs();
  const assistant = useAssistant();
  const sidebar = useShellSidebar(settings, assistant);
  const dialogs = useShellDialogs();
  const navigation = useShellNavigation({
    location,
    navigate,
    onNavigate,
    assistant,
    profileSetupState,
  });
  const {
    activeScreenLabel,
    usesLockedScreenLayout,
    displayedScreen,
    feedbackMarkedPathRef,
    handleScreenChange,
    handleGlobalSearchNavigate,
    handleModuleSelect,
  } = navigation;
  const destinations = useShellDestinations(stageCounts, needsYouCount);
  const { sidebarRef, sidebarToggledByPersonRef } = useShellSidebarFeedback(
    displayedScreen,
    sidebar.collapsed,
  );
  useShellRouteFocus({
    activeScreenLabel,
    location,
    refs: routeRefs,
    feedbackMarkedPathRef,
  });
  const controls = useShellWindowControls();
  const toggleSidebar = () =>
    toggleSidebarPreference(sidebar, sidebarToggledByPersonRef);
  const {
    isGlobalSearchOpen,
    isShortcutsDialogOpen,
    openGlobalSearch,
    openShortcutsDialog,
  } = dialogs;
  useJobFinderShellShortcuts({
    isOverlayOpen: isGlobalSearchOpen || isShortcutsDialogOpen,
    isSearchOpen: isGlobalSearchOpen,
    onOpenGlobalSearch: openGlobalSearch,
    onOpenShortcuts: openShortcutsDialog,
    ...(assistant ? { onToggleAssistant: assistant.toggle } : {}),
    onToggleSidebar: toggleSidebar,
  });
  useHistoryNavigationShortcuts(stepHistory);
  useSidebarPortalInset(sidebar.rail);

  return (
    <WorkspaceFrame
      activeModule="job-finder"
      platform={platform}
      rail={sidebar.rail}
      mainRef={routeRefs.mainRef}
    >
      <ShellHeader
        platform={platform}
        location={location}
        navigate={navigate}
        onNavigate={onNavigate}
        openGlobalSearch={openGlobalSearch}
        handleScreenChange={handleScreenChange}
        handleModuleSelect={handleModuleSelect}
        controls={controls}
        needsYou={{
          count: needsYouCount,
          blocked: needsYouBlocked,
          active: displayedScreen === "actions",
          destination: destinations.actionScreen,
        }}
      />
      <ShellWindowControls controls={controls} isWindows={isWindows} />
      <ShellSidebar
        platform={platform}
        sidebar={sidebar}
        sidebarRef={sidebarRef}
        toggleSidebar={toggleSidebar}
        destinations={destinations}
        displayedScreen={displayedScreen}
        handleScreenChange={handleScreenChange}
        openShortcutsDialog={openShortcutsDialog}
      />
      <ShellDialogs
        dialogs={dialogs}
        handleGlobalSearchNavigate={handleGlobalSearchNavigate}
        platform={platform}
      />
      <span
        aria-atomic="true"
        aria-live="polite"
        className="sr-only"
        ref={routeRefs.routeAnnouncementRef}
        role="status"
      />
      <ShellContent
        location={location}
        activeScreenLabel={activeScreenLabel}
        usesLockedScreenLayout={usesLockedScreenLayout}
        refs={routeRefs}
      >
        {children}
      </ShellContent>
    </WorkspaceFrame>
  );
}
