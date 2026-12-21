import {
  useEffect,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import type { SuiteModule } from "@nestor/contracts";
import { cn } from "@renderer/lib/cn";
import { installScrollActivity } from "@renderer/lib/scroll-activity";
import {
  SIDEBAR_RAIL_WIDTH,
  SIDEBAR_EXPANDED_WIDTH,
} from "./use-workspace-sidebar";
import type { DesktopPlatform } from "./platform";

const SHELL_ROOT_CLASS =
  "flex h-dvh min-h-0 flex-col overflow-hidden text-foreground";
export const SHELL_CONTENT_CLASS =
  "flex min-h-0 min-w-0 flex-1 flex-col transition-[padding] duration-(--duration-base) ease-(--ease-standard) sm:pt-12 pl-(--workspace-side-width)";

export function WorkspaceFrame({
  activeModule,
  platform,
  rail,
  children,
  mainRef,
}: {
  activeModule: SuiteModule;
  platform: DesktopPlatform;
  rail: boolean;
  mainRef: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  useEffect(() => installScrollActivity(), []);
  const job = activeModule === "job-finder";
  return (
    <div
      data-job-finder-shell={job ? true : undefined}
      data-live-assistant-shell={!job ? true : undefined}
      data-sidebar-collapsed={rail ? "true" : "false"}
      className={cn(SHELL_ROOT_CLASS, "bg-background", "platform-" + platform)}
      style={
        {
          // Live Assistant's list rows carry a date beside the company, so
          // its expanded sidebar grows with the window, up to 17rem.
          ...(job
            ? {}
            : { "--expanded-sidebar-width": "clamp(15rem, 27vw, 17rem)" }),
          "--workspace-side-width": rail
            ? SIDEBAR_RAIL_WIDTH
            : SIDEBAR_EXPANDED_WIDTH,
        } as CSSProperties
      }
    >
      {/* The first thing Tab reaches, and the only way past the chrome
          without walking it. Visible only while focused. */}
      <button
        className="sr-only z-[100] rounded-(--radius-button) bg-popover px-4 py-2 text-(length:--text-small) font-medium text-foreground shadow-lg outline-none focus-ring focus-visible:not-sr-only focus-visible:fixed focus-visible:left-3 focus-visible:top-3"
        data-job-finder-skip-to-content={job ? true : undefined}
        onClick={() => {
          const main = mainRef.current;
          if (!main) return;
          main.focus();
          main.scrollTo?.({ top: 0 });
        }}
        type="button"
      >
        Skip to the page
      </button>

      {children}
    </div>
  );
}
