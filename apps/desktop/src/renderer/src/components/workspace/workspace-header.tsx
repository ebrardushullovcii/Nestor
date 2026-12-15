import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import type {
  DesktopWindowControlsState,
  SuiteModule,
} from "@nestor/contracts";
import { Minus, Square, X } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { WorkspaceBrand } from "@renderer/components/brand/workspace-brand";
import type { DesktopPlatform } from "./platform";

// The main window is frameless on Windows (`frame: !(isMac || isWindows)` in
// main/setup/window-shell.ts) and this header paints its own caption buttons,
// so there is no Window Controls Overlay and no `env(titlebar-area-*)` to read.
// The reserved width is therefore the exact width of the buttons rendered
// below: minimize (w-11) + maximize (w-11) + close (w-12) = 8.5rem.
const WINDOWS_CAPTION_CONTROLS_INSET = "8.5rem";
// macOS uses `titleBarStyle: "hiddenInset"`, so the native traffic lights are
// painted over the left edge of this header outside native fullscreen.
const MACOS_TRAFFIC_LIGHT_INSET = "5.5rem";
export const SHELL_HEADER_CLASS =
  "@container/shell-header relative z-50 h-12 shrink-0 overflow-visible border-b border-(--border-subtle) bg-(--shell-header-bg) sm:fixed sm:inset-x-0 sm:top-0";
const SHELL_HEADER_GRID_CLASS =
  "workspace-shell-grid grid h-12 grid-rows-[3rem] items-center overflow-visible pl-2 pr-2 sm:pl-3 sm:pr-3";
const SHELL_BRAND_ROW_CLASS =
  "col-start-1 row-start-1 flex h-12 min-w-0 items-center";

const dragRegionStyle = { WebkitAppRegion: "drag" } as CSSProperties;
const noDragRegionStyle = { WebkitAppRegion: "no-drag" } as CSSProperties;

function useWindowControls() {
  const [windowControlsState, setWindowControlsState] =
    useState<DesktopWindowControlsState>({
      isClosable: true,
      isFullScreen: false,
      isMaximized: false,
      isMinimizable: true,
    });
  useEffect(() => {
    let cancelled = false;

    const unsubscribe = window.nestor.window.onControlsStateChange(
      (controlsState) => {
        if (!cancelled) {
          setWindowControlsState(controlsState);
        }
      },
    );

    void window.nestor.window
      .getControlsState()
      .then((controlsState) => {
        if (!cancelled) {
          setWindowControlsState(controlsState);
        }
      })
      .catch(() => {
        // Keep the initial fallback state when the window bridge is unavailable.
      });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  async function runWindowAction(
    action: () => Promise<DesktopWindowControlsState>,
  ): Promise<void> {
    try {
      const nextControlsState = await action();
      setWindowControlsState(nextControlsState);
    } catch {
      // Keep the current controls state if the desktop action fails.
    }
  }

  function minimizeWindow() {
    void runWindowAction(() => window.nestor.window.minimize());
  }

  function toggleWindowExpand() {
    void runWindowAction(() => window.nestor.window.toggleMaximize());
  }

  function closeWindow() {
    void window.nestor.window.close();
  }

  return {
    windowControlsState,
    minimizeWindow,
    toggleWindowExpand,
    closeWindow,
  };
}

function WindowControls({
  windowControlsState,
  minimizeWindow,
  toggleWindowExpand,
  closeWindow,
}: ReturnType<typeof useWindowControls>) {
  return (
    <div
      className="absolute right-0 top-0 z-40 flex h-12 items-stretch"
      role="group"
      aria-label="Window controls"
      style={noDragRegionStyle}
    >
      <Button
        aria-label="Minimize window"
        className="h-full w-11 rounded-none border-0 bg-transparent p-0 text-muted-foreground shadow-none hover:bg-accent hover:text-foreground"
        disabled={!windowControlsState.isMinimizable}
        onClick={minimizeWindow}
        size="icon-xs"
        type="button"
        variant="ghost"
      >
        <Minus className="size-3.5" />
      </Button>
      <Button
        aria-label={
          windowControlsState.isMaximized ? "Restore window" : "Maximize window"
        }
        className="h-full w-11 rounded-none border-0 bg-transparent p-0 text-muted-foreground shadow-none hover:bg-accent hover:text-foreground"
        onClick={toggleWindowExpand}
        size="icon-xs"
        type="button"
        variant="ghost"
      >
        <Square className="size-3.5" />
      </Button>
      <Button
        aria-label="Close window"
        className="h-full w-12 rounded-none border-0 bg-transparent p-0 text-muted-foreground shadow-none hover:bg-(--button-close-hover) hover:text-primary-fill-foreground"
        disabled={!windowControlsState.isClosable}
        onClick={closeWindow}
        size="icon-xs"
        type="button"
        variant="ghost"
      >
        <X className="size-3.5" />
      </Button>
    </div>
  );
}

export function WorkspaceHeader(props: {
  platform: DesktopPlatform;
  activeModule: SuiteModule;
  onSelectModule: (module: SuiteModule) => void;
  renderTools?: (inset: string | undefined) => ReactNode;
}) {
  const controls = useWindowControls();
  const isWindows = props.platform === "win32";
  const inset =
    props.platform === "darwin" && !controls.windowControlsState.isFullScreen
      ? MACOS_TRAFFIC_LIGHT_INSET
      : undefined;
  return (
    <header
      data-workspace-header
      data-job-finder-shell-header={
        props.activeModule === "job-finder" ? true : undefined
      }
      className={SHELL_HEADER_CLASS}
      style={dragRegionStyle}
    >
      <div className={SHELL_HEADER_GRID_CLASS}>
        <div
          className={SHELL_BRAND_ROW_CLASS}
          data-desktop-brand
          style={{ ...dragRegionStyle, paddingInlineStart: inset }}
        >
          <div className="flex min-w-0 items-center" data-desktop-brand-region>
            <WorkspaceBrand
              moduleSwitch={{
                activeModule: props.activeModule,
                onSelectModule: props.onSelectModule,
                style: noDragRegionStyle,
              }}
            />
          </div>
        </div>
        {props.renderTools ? (
          <div
            aria-label="Notifications and actions"
            // Above the brand row: in a window narrower than the app's
            // own minimum (zoomed text), the brand's words can run under
            // the tools, and the tools must still take the click.
            className="relative z-10 col-start-2 row-start-1 flex h-12 min-w-0 items-center justify-end gap-1"
            data-header-tools
            role="group"
            style={{
              ...noDragRegionStyle,
              // 8px between the last tool and the window's edge.
              marginInlineEnd: isWindows
                ? WINDOWS_CAPTION_CONTROLS_INSET
                : "0.5rem",
            }}
          >
            {props.renderTools(inset)}
          </div>
        ) : null}
        {isWindows ? <WindowControls {...controls} /> : null}
      </div>
    </header>
  );
}
