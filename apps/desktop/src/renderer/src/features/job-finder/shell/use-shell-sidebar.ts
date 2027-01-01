import { animateIn } from "@renderer/lib/motion";

import type { useAssistant } from "../shared/tools/assistant-provider";
import { useAssistantSideMenuCollapse } from "../assistant/use-assistant-side-menu-collapse";
import { useLayoutEffect, useRef } from "react";

import type { JobFinderSettings } from "@nestor/contracts";
import { collapsesSideMenuWithAssistant } from "@nestor/contracts";

import type { JobFinderScreen } from "../shared/job-finder-types";

import {
  SIDEBAR_EXPANDED_WIDTH,
  SIDEBAR_RAIL_WIDTH,
  useWorkspaceSidebar,
} from "@renderer/components/workspace/use-workspace-sidebar";
const SIDEBAR_COLLAPSED_STORAGE_KEY = "nestor.job-finder.sidebar-collapsed.v1";
/**
 * The one detail when a destination is chosen: its bar grows from 70% to its
 * full height about its centre over 110 ms. Selection itself is already
 * whole; nothing travels between rows, and no page waits on it.
 */
const SIDEBAR_SELECTED_BAR_SETTLE_FROM: Keyframe = {
  opacity: 1,
  transform: "scaleY(0.7)",
};
const SIDEBAR_SELECTED_BAR_SETTLE_MS = 110;
/**
 * The fold control's feedback: its icon, already swapped to the new state,
 * settles from slightly small and faint. Only the icon moves, inside its
 * own button; the sidebar and the page have already changed.
 */
const SIDEBAR_TOGGLE_SETTLE_FROM: Keyframe = {
  opacity: 0.5,
  transform: "scale(0.86)",
};
const SIDEBAR_TOGGLE_SETTLE_MS = 120;

export function useShellSidebar(
  settings: Pick<JobFinderSettings, "collapseSideMenuWithAssistant">,
  assistant: ReturnType<typeof useAssistant>,
) {
  const sidebar = useWorkspaceSidebar(SIDEBAR_COLLAPSED_STORAGE_KEY);
  const { collapsed: isSidebarCollapsed, setCollapsed: setIsSidebarCollapsed } =
    sidebar;
  // Fold the side menu while the assistant is docked beside the page; the
  // person's own toggle (button or shortcut) always wins and is what is saved.
  const { notePersonToggledSideMenu } = useAssistantSideMenuCollapse({
    assistantOpen: assistant?.open ?? false,
    assistantWidth: assistant?.width ?? 0,
    enabled: collapsesSideMenuWithAssistant(settings),
    isSideMenuCollapsed: isSidebarCollapsed,
    setSideMenuCollapsed: setIsSidebarCollapsed,
  });
  return { ...sidebar, notePersonToggledSideMenu };
}

export function useShellSidebarFeedback(
  displayedScreen: JobFinderScreen,
  isSidebarCollapsed: boolean,
) {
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

  return { sidebarRef, sidebarToggledByPersonRef };
}

export function useSidebarPortalInset(isRail: boolean) {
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
}

export function toggleSidebarPreference(
  sidebar: ReturnType<typeof useShellSidebar>,
  sidebarToggledByPersonRef: { current: boolean },
) {
  const { notePersonToggledSideMenu, setCollapsed: setIsSidebarCollapsed } =
    sidebar;
  sidebarToggledByPersonRef.current = true;
  notePersonToggledSideMenu();
  setIsSidebarCollapsed((current) => {
    const next = !current;
    try {
      window.localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, String(next));
    } catch {
      // The layout still works when persistence is unavailable.
    }
    return next;
  });
}
