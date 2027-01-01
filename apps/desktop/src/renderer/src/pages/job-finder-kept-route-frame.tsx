import {
  createContext,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
} from "react";
import type { ReactNode } from "react";

import type { createKeptRouteVisibility } from "@renderer/features/job-finder/shared/layout/kept-route-visibility";

export const RetryKeptRoute = createContext<(() => void) | null>(null);

/** How far each edge of a shown screen is from the same edge of the window. */
interface WindowGaps {
  top: number;
  left: number;
  right: number;
  bottom: number;
}

function measureWindowGaps(node: HTMLDivElement): WindowGaps {
  const rect = node.getBoundingClientRect();
  const page = document.documentElement;
  return {
    top: rect.top,
    left: rect.left,
    right: page.clientWidth - rect.right,
    bottom: page.clientHeight - rect.bottom,
  };
}

/** Where the shown screen sits in the window, and its size. */
function measureKeptRouteBox(node: HTMLDivElement) {
  const rect = node.getBoundingClientRect();
  // The spot it shows at with the scroll area at rest, so a screen measured
  // while scrolled does not park its hidden box above the window.
  const scroller = node.closest("main");
  return {
    width: node.offsetWidth,
    height: node.offsetHeight,
    top: rect.top + (scroller?.scrollTop ?? 0),
    left: rect.left + (scroller?.scrollLeft ?? 0),
  };
}

/**
 * The box a kept screen lives in. Shown, it is an ordinary full-height block.
 * Hidden, it keeps its last size out of the flow at `position: fixed` with
 * `visibility: hidden`, `opacity: 0`, and `z-index: -1`: omitting
 * `content-visibility: hidden` keeps Blink from evicting compositor tiles for
 * `<iframe srcDoc>` (which explicitly carries `visibility: visible`), so
 * returning to Shortlisted paints on Frame 0 with zero blank white flash,
 * while `visibility: hidden` + `inert` + `pointer-events: none` keep hidden
 * controls out of focus, hit-testing, find-in-page, and `:visible` queries.
 * Fixed, a tall screen adds 0px to the shared scroll area's
 * `scrollHeight`/`scrollWidth`.
 *
 * Under the Settings popup (`covered`) it stays painted where it was, inert.
 * The shell lays itself out for a scrolling route while the URL is Settings,
 * which takes away the slot a locked screen fills, so that screen holds its
 * last place in the window instead.
 */
export function KeptRouteFrame(props: {
  hidden: boolean;
  covered: boolean;
  lockedOverlay: boolean;
  visibility: ReturnType<typeof createKeptRouteVisibility>;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const box = useRef<{
    width: number;
    height: number;
    top: number;
    left: number;
  } | null>(null);
  const gaps = useRef<WindowGaps | null>(null);
  const { covered, hidden, lockedOverlay, visibility } = props;
  // A cached outlet includes the router's error boundary. Remount only that
  // failed screen, without changing the URL or evicting the other list.
  const [attempt, retry] = useReducer((n: number) => n + 1, 0);
  // Notify kept-route visibility subscribers right after Frame 0 paints so
  // outgoing/incoming `useEffectWhileKeptRouteShown` hooks (IPC refreshes,
  // scroll reveals, focus) never block the route-switch frame.
  useEffect(() => {
    visibility.setHidden(hidden);
  }, [hidden, visibility]);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node || props.hidden || (lockedOverlay && covered)) return undefined;
    // Where and how big the shown screen is, so hidden it keeps exactly
    // that box: shown again, nothing in it moves (a hidden screen pinned to
    // the corner of the scroll area measured as a layout shift on arrival).
    // Let ResizeObserver populate the box right after layout instead of
    // forcing a synchronous layout flush on launch/mount.
    const measure = () => {
      if (lockedOverlay) gaps.current = measureWindowGaps(node);
      else box.current = measureKeptRouteBox(node);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [props.hidden, lockedOverlay, covered]);
  // Fallback for environments where ResizeObserver does not fire on observe
  // (e.g. jsdom mocks): capture the box post-paint if still unmeasured.
  useEffect(() => {
    const node = ref.current;
    if (!node || props.hidden || lockedOverlay || box.current !== null) return;
    box.current = measureKeptRouteBox(node);
  }, [props.hidden, lockedOverlay]);
  const hiddenBox = box.current;
  const heldGaps = covered ? gaps.current : null;
  return (
    <div
      aria-hidden={props.hidden || undefined}
      className={
        lockedOverlay ? "min-h-0" : props.hidden ? undefined : "h-full min-h-0"
      }
      data-kept-route={props.hidden ? "hidden" : "shown"}
      data-settings-underlay={covered || undefined}
      inert={props.hidden || covered}
      ref={ref}
      style={
        lockedOverlay
          ? {
              // Always identical positioning inside the `relative` locked slot
              // so warm switches flip only composited layer visibility/opacity.
              ...(heldGaps
                ? {
                    position: "fixed",
                    top: heldGaps.top,
                    left: heldGaps.left,
                    width: `calc(100vw - ${heldGaps.left + heldGaps.right}px)`,
                    height: `calc(100dvh - ${heldGaps.top + heldGaps.bottom}px)`,
                  }
                : { position: "absolute", inset: 0 }),
              opacity: props.hidden ? 0 : 1,
              visibility: props.hidden ? "hidden" : "visible",
              zIndex: props.hidden ? -1 : 0,
              pointerEvents: props.hidden ? "none" : "auto",
              willChange: "opacity",
            }
          : props.hidden
            ? {
                // Fixed, so it sits outside the shared scroll area entirely and
                // adds 0px to its scrollHeight/scrollWidth.
                position: "fixed",
                top: hiddenBox ? `${hiddenBox.top}px` : 0,
                left: hiddenBox ? `${hiddenBox.left}px` : 0,
                width: hiddenBox ? `${hiddenBox.width}px` : "100%",
                // Never wider than the window: after it narrows, a box kept at
                // its old width must not reach past the edge.
                maxWidth: hiddenBox
                  ? `calc(100vw - ${hiddenBox.left}px)`
                  : "100vw",
                height: hiddenBox ? `${hiddenBox.height}px` : "100%",
                opacity: 0,
                zIndex: -1,
                willChange: "opacity",
                visibility: "hidden",
                pointerEvents: "none",
              }
            : undefined
      }
    >
      <RetryKeptRoute.Provider key={attempt} value={retry}>
        {props.children}
      </RetryKeptRoute.Provider>
    </div>
  );
}
