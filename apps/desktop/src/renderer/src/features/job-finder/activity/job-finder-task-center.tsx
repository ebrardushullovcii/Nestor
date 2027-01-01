import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { ListChecks, X } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/cn";
import {
  HEADER_TOOL_ACTIVE_CLASS,
  HEADER_TOOL_CLASS,
  HEADER_TOOL_CORNER_COUNT_END_PAD_CLASS,
  HEADER_TOOL_ICON_CLASS,
  HEADER_TOOL_LABEL_CLASS,
} from "../shared/tools/header-tool";
import { HeaderToolCount } from "../shared/tools/header-tool-count";
import { isImeComposingEvent } from "../shared/navigation/job-finder-shortcuts";
import { useJobFinderOverlayOwnership } from "../shared/navigation/job-finder-overlay-ownership";
import { readActivityFeedNow, useActivityFeed } from "./use-activity-feed";
import { useDeviceOffline } from "../shared/notices/use-device-offline";
import { listedRunningCount } from "./activity-running";

const ActivityPanel = lazy(async () => ({
  default: (await import("./activity-panel")).ActivityPanel,
}));

interface JobFinderTaskCenterProps {
  onNavigate?: ((path: string) => void | Promise<void>) | undefined;
}

/**
 * The header's Activity button and panel: what Job Finder is doing and what
 * it just finished, from the job store. It only reports; anything for the
 * person to do is in Needs you.
 */
export function JobFinderTaskCenter(props: JobFinderTaskCenterProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  // The panel is React-controlled so the overlay ownership stack always knows
  // whether the Task Center is open, regardless of how the last toggle
  // happened (trigger click, Escape, outside press, or task navigation).
  const [isPanelOpen, setIsPanelOpen] = useState(false);
  const [hintOpen, setHintOpen] = useState(false);
  const { feed, failed } = useActivityFeed();
  // On disconnect, receipt checks wait immediately for the connection;
  // the connection's own events re-render this, with no extra read.
  const offline = useDeviceOffline();
  // What the panel lists under Running now, so the badge never says "1"
  // over "Nothing is running" (see `listedRunningCount`).
  const running = listedRunningCount(feed, offline);
  const [openError, setOpenError] = useState<string | null>(null);

  const closePanel = useCallback((restoreFocus: boolean) => {
    setIsPanelOpen(false);
    if (restoreFocus) {
      triggerRef.current?.focus();
    }
  }, []);

  const { isTopmost: isPanelTopmost } = useJobFinderOverlayOwnership({
    active: isPanelOpen,
    close: () => closePanel(true),
  });

  useEffect(() => {
    if (!isPanelOpen) {
      return undefined;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      // Inner controls and higher overlays keep first claim on Escape.
      if (event.defaultPrevented || isImeComposingEvent(event)) {
        return;
      }
      if (event.key !== "Escape" || !isPanelTopmost()) {
        return;
      }
      event.preventDefault();
      closePanel(true);
    };
    const handlePointerDown = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !rootRef.current?.contains(event.target)
      ) {
        closePanel(false);
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("pointerdown", handlePointerDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("pointerdown", handlePointerDown);
    };
  }, [closePanel, isPanelOpen, isPanelTopmost]);

  async function openWork(href: string) {
    setOpenError(null);
    try {
      if (!props.onNavigate) throw new Error("Navigation is unavailable");
      await props.onNavigate(href);
      setIsPanelOpen(false);
    } catch {
      setOpenError("That page could not open. Try again.");
    }
  }

  const countLabel = running > 0 ? `${running} running` : null;

  return (
    // A named button that says whether its panel is open (was a native
    // <details>, whose summary read as a disclosure of page content).
    <div className="group relative z-40 shrink-0" ref={rootRef}>
      <Tooltip open={hintOpen && !isPanelOpen} onOpenChange={setHintOpen}>
        <TooltipTrigger asChild>
          <button
            aria-controls={panelId}
            aria-expanded={isPanelOpen}
            aria-label={countLabel ? `Activity: ${countLabel}` : "Activity"}
            data-hint-trigger="true"
            className={cn(
              HEADER_TOOL_CLASS,
              // One width at every count: room for the corner pill past the
              // label's "y" whether or not anything is running.
              "cursor-pointer",
              HEADER_TOOL_CORNER_COUNT_END_PAD_CLASS,
              isPanelOpen && HEADER_TOOL_ACTIVE_CLASS,
            )}
            onClick={() => {
              setHintOpen(false);
              readActivityFeedNow();
              setIsPanelOpen((open) => !open);
            }}
            ref={triggerRef}
            type="button"
          >
            <span className={HEADER_TOOL_ICON_CLASS}>
              <ListChecks aria-hidden="true" className="size-4 shrink-0" />
            </span>
            {/* One name at every width. "Tasks" read as a to-do list for the
              person, which is what Needs you is; this panel is what Job Finder
              itself is doing, so it is named for that. */}
            <span className={HEADER_TOOL_LABEL_CLASS}>Activity</span>
            <HeaderToolCount
              count={running}
              placement="corner"
              tone="neutral"
            />
          </button>
        </TooltipTrigger>
        <TooltipContent side="bottom">
          {countLabel
            ? `Activity · ${countLabel} in the background`
            : "Activity · What Job Finder is doing and recently finished"}
        </TooltipContent>
      </Tooltip>

      {/* Anchored under its own trigger at every width. As a `fixed` sheet it
          resolved against the header — the header paints a backdrop filter,
          which makes it the containing block — so at the minimum window size
          the panel opened upward over the title bar, clipped its own heading
          off the top of the window, and swallowed clicks on the toolbar. */}
      {isPanelOpen ? (
        <ActivityDrawer
          panelId={panelId}
          failed={failed}
          feed={feed}
          closePanel={closePanel}
          openWork={openWork}
          openError={openError}
        />
      ) : null}
    </div>
  );
}

function ActivityDrawer({
  panelId,
  failed,
  feed,
  closePanel,
  openWork,
  openError,
}: {
  panelId: string;
  failed: boolean;
  feed: ReturnType<typeof useActivityFeed>["feed"];
  closePanel: (restoreFocus: boolean) => void;
  openWork: (href: string) => Promise<void>;
  openError: string | null;
}) {
  return (
    <section
      aria-label="Activity"
      // Toasts wait while it is open over their place (toast.tsx).
      data-overlay-panel
      id={panelId}
      // The heading stays put; only the rows scroll, inside their own
      // region with room below the last row and a soft fade at its
      // bottom edge, so a row is never sliced flat at the panel's edge (S6).
      className="absolute right-0 top-10 flex max-h-[min(38rem,calc(100vh-8rem))] w-[min(34rem,calc(100vw-2rem))] flex-col gap-3 overflow-hidden rounded-(--radius-panel) border border-(--surface-panel-border) bg-card px-4 pt-4 shadow-(--modal-shadow) motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-top-1 motion-safe:duration-150"
    >
      <div className="flex shrink-0 items-start justify-between gap-3">
        <div className="grid gap-1">
          <h2 className="font-display text-(--text-headline)">Activity</h2>
          <p className="text-(length:--text-small) leading-5 text-foreground-soft">
            What Job Finder is doing now and what it just finished.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            aria-label="Close Activity"
            className="shrink-0"
            onClick={() => closePanel(true)}
            size="icon"
            type="button"
            variant="ghost"
          >
            <X aria-hidden="true" className="size-4" />
          </Button>
        </div>
      </div>

      <div
        className="-mx-4 min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-4 pb-6 [mask-image:linear-gradient(to_bottom,black_calc(100%-1.5rem),transparent)]"
        data-activity-scroll
      >
        <Suspense
          fallback={
            <p className="px-1 text-(length:--text-small) text-foreground-soft">
              Loading activity…
            </p>
          }
        >
          <ActivityPanel
            failed={failed}
            feed={feed}
            onOpen={(href) => void openWork(href)}
          />
        </Suspense>
        {openError ? (
          <p
            className="mt-3 flex items-baseline gap-2 rounded-(--radius-field) bg-(--surface-well) px-3 py-2 text-(length:--text-small) leading-5 text-foreground"
            role="status"
          >
            <span
              aria-hidden
              className="size-1.5 shrink-0 self-center rounded-full bg-(--warning-text)"
            />
            {openError}
          </p>
        ) : null}
      </div>
    </section>
  );
}
