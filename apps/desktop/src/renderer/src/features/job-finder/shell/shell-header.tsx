import { type CSSProperties } from "react";

import { BrowserPeek } from "../browser/browser-peek";
import { itemDetailsRoute } from "../shared/triage-format";

import { AssistantToggle } from "../assistant/assistant-toggle";

import { BellRing, Search } from "lucide-react";

import type { SuiteModule } from "@nestor/contracts";

import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/cn";

import { JOB_FINDER_GLOBAL_SEARCH_LABEL } from "../search/search-entries";

import { JobFinderTaskCenter } from "../activity/job-finder-task-center";

import {
  formatJobFinderShortcutCombo,
  getJobFinderShortcutKeycaps,
  getJobFinderAriaKeyshortcuts,
} from "../shared/navigation/job-finder-shortcuts";

import { WorkspaceBrand } from "@renderer/components/brand/workspace-brand";

import {
  HEADER_TOOL_ACTIVE_CLASS,
  HEADER_TOOL_CLASS,
  HEADER_TOOL_ICON_CLASS,
  HEADER_TOOL_LABEL_CLASS,
} from "../shared/tools/header-tool";
import { HeaderToolCount } from "../shared/tools/header-tool-count";

import type { NavigateFunction, Location } from "react-router-dom";

import type { DesktopPlatform } from "@renderer/components/workspace/platform";

import { SHELL_HEADER_CLASS } from "@renderer/components/workspace/workspace-header";
import {
  noDragRegionStyle,
  type useShellWindowControls,
} from "./shell-window-controls";
import type { useShellDestinations } from "./shell-destinations";
// The main window is frameless on Windows (`frame: !(isMac || isWindows)` in
// main/setup/window-shell.ts) and this header paints its own caption buttons,
// so there is no Window Controls Overlay and no `env(titlebar-area-*)` to read.
// The reserved width is therefore the exact width of the buttons rendered
// below: minimize (w-11) + maximize (w-11) + close (w-12) = 8.5rem.
const WINDOWS_CAPTION_CONTROLS_INSET = "8.5rem";
// macOS uses `titleBarStyle: "hiddenInset"`, so the native traffic lights are
// painted over the left edge of this header outside native fullscreen.
const MACOS_TRAFFIC_LIGHT_INSET = "5.5rem";
const SHELL_HEADER_GRID_CLASS =
  "job-finder-shell-grid grid h-12 grid-rows-[3rem] items-center overflow-visible pl-2 pr-2 sm:pl-3 sm:pr-3";
const SHELL_BRAND_ROW_CLASS =
  "col-start-1 row-start-1 flex h-12 min-w-0 items-center";

const dragRegionStyle = { WebkitAppRegion: "drag" } as CSSProperties;

type HeaderProps = {
  platform: DesktopPlatform;
  location: Location;
  navigate: NavigateFunction;
  onNavigate: ((path: string) => void) | undefined;
  openGlobalSearch: () => void;
  handleScreenChange: (screen: string) => void;
  handleModuleSelect: (module: SuiteModule) => void;
  needsYou: {
    count: number;
    blocked: number | null;
    active: boolean;
    destination: ReturnType<typeof useShellDestinations>["actionScreen"];
  };
  controls: ReturnType<typeof useShellWindowControls>;
};

export function ShellHeader(props: HeaderProps) {
  const { platform, handleModuleSelect, controls } = props;
  const { windowControlsState } = controls;
  const isMac = platform === "darwin";
  return (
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
          <div className="flex min-w-0 items-center" data-desktop-brand-region>
            <WorkspaceBrand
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
        <ShellHeaderTools {...props} />
      </div>
    </header>
  );
}

function ShellHeaderTools({
  platform,
  location,
  navigate,
  onNavigate,
  openGlobalSearch,
  handleScreenChange,
  needsYou,
  controls,
}: HeaderProps) {
  const { windowControlsState } = controls;
  const isMac = platform === "darwin";
  const isWindows = platform === "win32";
  const {
    count: needsYouCount,
    blocked: needsYouBlocked,
    active: needsYouActive,
    destination: actionScreen,
  } = needsYou;
  const needsYouBadge = actionScreen?.count ?? 0;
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
        marginInlineEnd: isWindows ? WINDOWS_CAPTION_CONTROLS_INSET : "0.5rem",
      }}
    >
      <ShellSearchButton
        platform={platform}
        openGlobalSearch={openGlobalSearch}
      />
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
  );
}

function ShellSearchButton({
  platform,
  openGlobalSearch,
}: {
  platform: DesktopPlatform;
  openGlobalSearch: () => void;
}) {
  const isMac = platform === "darwin";
  return (
    <HintTip
      content={JOB_FINDER_GLOBAL_SEARCH_LABEL}
      shortcut={isMac ? "⌘ K" : formatJobFinderShortcutCombo("mod+k", platform)}
      side="bottom"
    >
      <button
        aria-keyshortcuts={getJobFinderAriaKeyshortcuts("mod+k", platform)}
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
              <span className="inline-flex items-center gap-0.5" key={keycap}>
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
  );
}
