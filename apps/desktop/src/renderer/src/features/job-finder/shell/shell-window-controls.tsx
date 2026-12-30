import { type CSSProperties } from "react";
import { createPortal } from "react-dom";

import { useEffect, useState } from "react";
import { Minus, Square, X } from "lucide-react";

import type { DesktopWindowControlsState } from "@nestor/contracts";

import { Button } from "@renderer/components/ui/button";

export const noDragRegionStyle = {
  WebkitAppRegion: "no-drag",
} as CSSProperties;
export function useShellWindowControls() {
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

// Windows caption controls must stay usable above the Browser Peek and
// Assistant portals, even when the app root is inert.
export function ShellWindowControls({
  controls,
  isWindows,
}: {
  controls: ReturnType<typeof useShellWindowControls>;
  isWindows: boolean;
}) {
  const {
    windowControlsState,
    minimizeWindow,
    toggleWindowExpand,
    closeWindow,
  } = controls;
  return isWindows && typeof document !== "undefined"
    ? createPortal(
        <div
          className="fixed right-0 top-0 z-[150] flex h-12 items-stretch"
          data-window-controls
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
              windowControlsState.isMaximized
                ? "Restore window"
                : "Maximize window"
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
        </div>,
        document.body,
      )
    : null;
}
