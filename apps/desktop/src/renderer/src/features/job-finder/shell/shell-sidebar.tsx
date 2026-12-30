import { type ReactNode } from "react";

import { SpeedTip } from "./speed-tip";

import { Keyboard, PanelLeftClose, PanelLeftOpen } from "lucide-react";

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/cn";

import {
  formatJobFinderShortcutCombo,
  getJobFinderAriaKeyshortcuts,
} from "../shared/job-finder-shortcuts";

import { JOB_FINDER_SHORTCUTS_DIALOG_LABEL } from "./job-finder-shortcuts-dialog";

import type { DesktopPlatform } from "@renderer/components/workspace/platform";

import { SIDEBAR_EXPANDED_WIDTH } from "@renderer/components/workspace/use-workspace-sidebar";
import {
  ShellDestination,
  SHELL_SIDEBAR_ROW_CLASS,
  SHELL_SIDEBAR_ROW_COLLAPSED_CLASS,
  SHELL_SIDEBAR_SHORTCUTS_BUTTON_CLASS,
  SHELL_SIDEBAR_ROW_INACTIVE_CLASS,
} from "./shell-destination";
import type { useShellDestinations } from "./shell-destinations";
import type {
  useShellSidebar,
  useShellSidebarFeedback,
} from "./use-shell-sidebar";
const SHELL_SIDEBAR_CLASS =
  "fixed bottom-0 left-0 top-12 z-40 hidden w-(--workspace-side-width) overflow-hidden border-r border-(--border-subtle) bg-(--sidebar-bg) sm:block";

type SidebarProps = {
  platform: DesktopPlatform;
  sidebar: ReturnType<typeof useShellSidebar>;
  sidebarRef: ReturnType<typeof useShellSidebarFeedback>["sidebarRef"];
  toggleSidebar: () => void;
  destinations: ReturnType<typeof useShellDestinations>;
  displayedScreen: string;
  handleScreenChange: (screen: string) => void;
  openShortcutsDialog: () => void;
};

export function ShellSidebar(props: SidebarProps) {
  const {
    sidebar,
    sidebarRef,
    destinations,
    displayedScreen,
    handleScreenChange,
  } = props;
  const { rail: isRail } = sidebar;
  const { primaryScreens, settingsScreen } = destinations;
  const sidebarGroups = [
    {
      label: "Your job search",
      screens: primaryScreens,
    },
  ];

  return (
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
                {group.screens.map((screen) => (
                  <ShellDestination
                    key={screen.id}
                    screen={screen}
                    selected={displayedScreen === screen.id}
                    isRail={isRail}
                    handleScreenChange={handleScreenChange}
                  />
                ))}
              </section>
            ))}
          </nav>
          <SpeedTip collapsed={isRail} />
        </div>

        <ShellSidebarFooter {...props}>
          {settingsScreen ? (
            <ShellDestination
              screen={settingsScreen}
              selected={displayedScreen === settingsScreen.id}
              isRail={isRail}
              handleScreenChange={handleScreenChange}
            />
          ) : null}
        </ShellSidebarFooter>
      </div>
    </aside>
  );
}

function ShellSidebarFooter({
  platform,
  sidebar,
  toggleSidebar,
  openShortcutsDialog,
  children,
}: Pick<
  SidebarProps,
  "platform" | "sidebar" | "toggleSidebar" | "openShortcutsDialog"
> & { children: ReactNode }) {
  const {
    rail: isRail,
    narrow: isNarrowWindow,
    collapsed: isSidebarCollapsed,
  } = sidebar;
  return (
    <div
      aria-label="Workspace"
      className={cn(
        "mt-2 flex min-w-0 shrink-0 border-t border-(--border-subtle) pt-2",
        isRail ? "flex-col gap-0.5" : "items-center gap-0.5",
      )}
      data-job-finder-sidebar-footer
      role="group"
    >
      <div className={cn("min-w-0", !isRail && "flex-1")}>{children}</div>
      <Tooltip delayDuration={0}>
        <TooltipTrigger asChild>
          <button
            aria-keyshortcuts={getJobFinderAriaKeyshortcuts("?", platform)}
            aria-label={JOB_FINDER_SHORTCUTS_DIALOG_LABEL}
            className={cn(
              isRail
                ? cn(SHELL_SIDEBAR_ROW_CLASS, SHELL_SIDEBAR_ROW_COLLAPSED_CLASS)
                : SHELL_SIDEBAR_SHORTCUTS_BUTTON_CLASS,
              SHELL_SIDEBAR_ROW_INACTIVE_CLASS,
            )}
            data-job-finder-sidebar-shortcuts-entry
            onClick={openShortcutsDialog}
            type="button"
          >
            <Keyboard aria-hidden="true" className="size-4 shrink-0" />
            <span className="sr-only">{JOB_FINDER_SHORTCUTS_DIALOG_LABEL}</span>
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
                <PanelLeftOpen aria-hidden="true" className="size-4 shrink-0" />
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
  );
}
