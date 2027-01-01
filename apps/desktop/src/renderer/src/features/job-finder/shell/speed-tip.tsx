import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Gauge, X } from "lucide-react";
import { hasCustomSpeedLimits, speedLevelOf } from "@nestor/contracts";
import { JOB_FINDER_ROUTE_PATHS } from "../shared/navigation/job-finder-route-hrefs";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@renderer/components/ui/tooltip";
import { afterFirstScreen } from "../shared/layout/after-first-screen";

const SPEED_TIP_SEEN_KEY = "nestor.speed-tip-seen-v1";
// Windows reports a 16 GB PC as about 15.8 GB, so 15 counts as 16.
const STRONG_MEMORY_GB = 15;
const STRONG_CORES = 8;
const SHOW_AFTER_MS = 4000;
/** Shown once, briefly: it goes by itself unless the person is on it. */
const SHOWN_FOR_MS = 12_000;
const SPEED_TIP_TITLE = "Run more at once";
const SPEED_TIP_ACTION = "Speed setting";
/** The note's height on the icon rail and in the full sidebar, with its gap. */
const RAIL_TIP_ROOM_PX = 44;
const LIST_TIP_ROOM_PX = 64;

/**
 * Room left under the last sidebar destination, in the box the note shares
 * with the destinations. Unmeasured layouts (tests) report no box at all and
 * count as having room.
 */
function roomBelowDestinations(region: HTMLElement | null): number {
  const box = region?.parentElement;
  const last = box?.querySelector(
    "[data-job-finder-sidebar-scroll-region] > section",
  );
  if (!box || !last) return Number.POSITIVE_INFINITY;
  const boxRect = box.getBoundingClientRect();
  if (boxRect.height === 0) return Number.POSITIVE_INFINITY;
  return boxRect.bottom - last.getBoundingClientRect().bottom;
}

/** A computer that runs Faster comfortably: 16 GB of memory and 8 cores. */
function isStrongComputer(device: {
  memoryGb?: number | undefined;
  cores?: number | undefined;
}): boolean {
  return (
    (device.memoryGb ?? 0) >= STRONG_MEMORY_GB &&
    (device.cores ?? 0) >= STRONG_CORES
  );
}

function tipSeen(): boolean {
  try {
    return localStorage.getItem(SPEED_TIP_SEEN_KEY) === "1";
  } catch {
    return true;
  }
}

function markTipSeen(): void {
  try {
    localStorage.setItem(SPEED_TIP_SEEN_KEY, "1");
  } catch {
    // Without storage the tip simply shows again next time.
  }
}

/**
 * Once, on a strong computer still on Standard, after the first search has
 * found jobs (a first run has its own next step): a short note that this
 * computer can run more at once, with a link to the Speed setting.
 *
 * It is a side note, never the screen's main action, so it sits in the
 * sidebar's own free space above Settings: never over the title bar, a
 * list's rows or a page's work, and it stays where it is while the person
 * moves between screens instead of reappearing over each one. On the icon
 * rail it is one small icon with its words in a tooltip. It goes by itself
 * after twelve seconds unless the pointer or focus is on it, and never comes
 * back once it has shown. It appears without motion and is laid over that
 * free space rather than taking room from the destinations, so its arrival
 * moves nothing and never shortens the sidebar's list. Where the window is
 * too short to leave room under the destinations, it waits for another
 * launch rather than cover one.
 */
export function SpeedTip({ collapsed = false }: { collapsed?: boolean }) {
  const navigate = useNavigate();
  const location = useLocation();
  const inSetup = location.pathname.startsWith("/job-finder/profile/setup");
  const [shown, setShown] = useState(false);
  const [held, setHeld] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const collapsedRef = useRef(collapsed);
  collapsedRef.current = collapsed;
  const fits = useCallback(
    () =>
      roomBelowDestinations(rootRef.current) >=
      (collapsedRef.current ? RAIL_TIP_ROOM_PX : LIST_TIP_ROOM_PX),
    [],
  );

  useSpeedTipEligibility({ fits, inSetup, setShown });

  // A window made shorter, or a sidebar opened or folded, while the note is
  // up: it leaves rather than sit over a destination.
  useEffect(() => {
    if (!shown) return undefined;
    const check = () => {
      if (!fits()) setShown(false);
    };
    check();
    window.addEventListener("resize", check);
    return () => window.removeEventListener("resize", check);
  }, [collapsed, fits, shown]);

  // Twelve seconds on screen, counted again from when the person leaves it.
  useEffect(() => {
    if (!shown || held) return;
    const timer = setTimeout(() => setShown(false), SHOWN_FOR_MS);
    return () => clearTimeout(timer);
  }, [held, shown]);

  // Guided setup is its own task: the tip never sits beside it.
  useEffect(() => {
    if (inSetup) setShown(false);
  }, [inSetup]);

  const openSpeedSetting = useCallback(() => {
    setShown(false);
    void navigate(`${JOB_FINDER_ROUTE_PATHS.settings}#settings-speed`);
  }, [navigate]);

  const leave = (related: EventTarget | null) => {
    if (related instanceof Node && rootRef.current?.contains(related)) return;
    setHeld(false);
  };

  const visible = shown && !inSetup;

  return (
    // The live region is always there so the note is announced when it
    // arrives. It lies over the free space at the foot of the destinations'
    // box, so neither its arrival nor its leaving moves anything.
    <div
      aria-live="polite"
      className="absolute inset-x-0 bottom-0 min-w-0"
      data-speed-tip-region
      onBlur={(event) => leave(event.relatedTarget)}
      onFocus={() => setHeld(true)}
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={() => setHeld(false)}
      ref={rootRef}
    >
      {!visible ? null : collapsed ? (
        <div className="flex justify-center pb-1" data-speed-tip>
          <Tooltip delayDuration={0}>
            <TooltipTrigger asChild>
              <button
                aria-label={`${SPEED_TIP_TITLE}: open the ${SPEED_TIP_ACTION}`}
                className="inline-flex size-9 items-center justify-center rounded-(--radius-button) text-primary outline-none hover:bg-accent active:bg-pressed focus-ring"
                onClick={openSpeedSetting}
                type="button"
              >
                <Gauge aria-hidden="true" className="size-4 shrink-0" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right">
              {`${SPEED_TIP_TITLE} · ${SPEED_TIP_ACTION}`}
            </TooltipContent>
          </Tooltip>
        </div>
      ) : (
        <div
          className="mb-1 flex min-w-0 items-start gap-2 rounded-(--radius-button) border border-(--border-subtle) bg-(--surface-panel) py-1.5 pl-2.5 pr-1 text-xs leading-5"
          data-speed-tip
        >
          <Gauge
            aria-hidden="true"
            className="mt-0.5 size-4 shrink-0 text-primary"
          />
          <p className="min-w-0 flex-1 text-foreground-soft">
            <span className="text-foreground">{SPEED_TIP_TITLE}</span>{" "}
            <button
              className="rounded-(--radius-small) font-medium text-primary underline-offset-2 outline-none hover:underline focus-ring"
              onClick={openSpeedSetting}
              type="button"
            >
              {SPEED_TIP_ACTION}
            </button>
          </p>
          <button
            aria-label="Dismiss"
            className="inline-flex size-5 shrink-0 items-center justify-center rounded-(--radius-small) text-muted-foreground outline-none hover:bg-accent hover:text-foreground active:bg-pressed focus-ring"
            onClick={(event) => {
              // A keyboard dismissal keeps its place: focus goes on to the
              // sidebar control after the note, not back to the page's top.
              if (event.currentTarget === document.activeElement) {
                rootRef.current
                  ?.closest("[data-job-finder-sidebar]")
                  ?.querySelector<HTMLElement>(
                    "[data-job-finder-sidebar-footer] button",
                  )
                  ?.focus({ preventScroll: true });
              }
              setShown(false);
            }}
            title="Dismiss"
            type="button"
          >
            <X aria-hidden="true" className="size-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}

function useSpeedTipEligibility({
  fits,
  inSetup,
  setShown,
}: {
  fits: () => boolean;
  inSetup: boolean;
  setShown: (shown: boolean) => void;
}) {
  useEffect(() => {
    if (tipSeen() || inSetup) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopListening: (() => void) | undefined;
    const check = () => {
      // Hosts without the bridge (tests of other screens) show no tip.
      if (!window.nestor?.ping || !window.nestor.jobs?.run) return;
      void Promise.all([
        window.nestor.ping(),
        window.nestor.jobs.run("get_settings", {}),
        window.nestor.jobs.run("stage_counts", {}),
      ]).then(
        ([device, settings, counts]) => {
          if (
            !live ||
            tipSeen() ||
            !isStrongComputer(device) ||
            speedLevelOf(settings) !== "standard" ||
            hasCustomSpeedLimits(settings)
          )
            return;
          const searched =
            counts.found +
              counts.hidden +
              counts.shortlisted +
              counts.resume +
              counts.applied >
            0;
          if (!searched) {
            // Before the first search: wait for jobs to arrive.
            stopListening ??= window.nestor.jobs.onChange?.((change) => {
              if (!change.stages.includes("found")) return;
              stopListening?.();
              stopListening = undefined;
              timer = setTimeout(check, SHOW_AFTER_MS);
            });
            return;
          }
          // Not over a destination: a window this short shows it another time.
          if (!fits()) return;
          // Seen once shown: it never comes back.
          markTipSeen();
          setShown(true);
        },
        () => undefined,
      );
    };
    afterFirstScreen(() => {
      timer = setTimeout(check, SHOW_AFTER_MS);
    });
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
      stopListening?.();
    };
  }, [fits, inSetup]);
}
