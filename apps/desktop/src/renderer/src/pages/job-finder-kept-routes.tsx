import { isAssistantNavigationRequest } from "@nestor/contracts";
import {
  createContext,
  Suspense,
  useContext,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
} from "react";
import type { ContextType, ReactElement, ReactNode } from "react";
import {
  UNSAFE_LocationContext as LocationContext,
  useLocation,
  useOutlet,
} from "react-router-dom";
import {
  createKeptRouteVisibility,
  KeptRouteVisibilityContext,
} from "@renderer/features/job-finder/lib/kept-route-visibility";

/**
 * The high-frequency screens a person jumps between all day. Mounting them
 * again on every visit rebuilt hundreds of DOM nodes and refetched store
 * data, so they stay mounted once opened and are only hidden while another
 * screen shows. Settings resets cleanly via RetryKeptRoute if the person
 * leaves with unsaved changes. Profile stays unkept for its autosave/tab forms.
 */
export const KEPT_ROUTE_PATHS: readonly string[] = [
  "/job-finder/home",
  "/job-finder/discovery",
  "/job-finder/review-queue",
  "/job-finder/applications",
  "/job-finder/schedule",
  "/job-finder/settings",
];

/**
 * High-frequency virtualized screens stay painted off-layer while hidden
 * (`visibility: hidden; opacity: 0; z-index: -1; pointer-events: none`) so
 * Blink never evicts their compositor tiles and switching back lands on
 * Frame 0 without re-rasterizing the list or resume iframe. Settings keeps
 * `content-visibility: hidden` since its tall form tree stays idle off-screen.
 */
const KEEP_PAINTED_ROUTE_PATHS: readonly string[] = [
  "/job-finder/home",
  "/job-finder/discovery",
  "/job-finder/review-queue",
  "/job-finder/applications",
  "/job-finder/schedule",
];

/**
 * Locked-layout kept screens always occupy `[data-shell-screen-slot]` at
 * `position: absolute; inset: 0` whether shown or hidden — switching between
 * Find jobs, Shortlisted, and Applications flips only composited visibility,
 * opacity, stacking, pointer-events, and `inert`, eliminating Blink layout and
 * compositor layer teardown. Other screens (Home, Schedule, Settings) remain
 * in-flow when shown and `position: fixed` when hidden so they never clip or
 * add to `<main>`'s scrollHeight.
 */
const LOCKED_KEEP_PAINTED_ROUTE_PATHS: readonly string[] = [
  "/job-finder/discovery",
  "/job-finder/review-queue",
  "/job-finder/applications",
];

type LocationContextValue = ContextType<typeof LocationContext>;

export const RetryKeptRoute = createContext<(() => void) | null>(null);

interface KeptRoute {
  context: unknown;
  /** Stable per path, so hiding or showing re-renders nothing in the screen. */
  visibility: ReturnType<typeof createKeptRouteVisibility>;
  element: ReactElement;
  location: LocationContextValue;
}

function sameLocation(left: LocationContextValue, right: LocationContextValue) {
  return (
    left.location.pathname === right.location.pathname &&
    left.location.search === right.location.search &&
    left.location.hash === right.location.hash &&
    (!(
      Boolean(right.location.search) ||
      Boolean(right.location.hash) ||
      isAssistantNavigationRequest(right.location.state)
    ) ||
      left.location.key === right.location.key)
  );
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
 * Fixed, a tall screen (Settings, ~3,500px) adds 0px to the shared scroll
 * area's `scrollHeight`/`scrollWidth`.
 */
function KeptRouteFrame(props: {
  hidden: boolean;
  keepPainted: boolean;
  lockedOverlay: boolean;
  visibility: KeptRoute["visibility"];
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const box = useRef<{
    width: number;
    height: number;
    top: number;
    left: number;
  } | null>(null);
  const { hidden, lockedOverlay, visibility } = props;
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
    if (!node || props.hidden || lockedOverlay) return undefined;
    // Where and how big the shown screen is, so hidden it keeps exactly
    // that box: shown again, nothing in it moves (a hidden screen pinned to
    // the corner of the scroll area measured as a layout shift on arrival).
    // Let ResizeObserver populate the box right after layout instead of
    // forcing a synchronous layout flush on launch/mount.
    const measure = () => {
      box.current = measureKeptRouteBox(node);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [props.hidden, lockedOverlay]);
  // Fallback for environments where ResizeObserver does not fire on observe
  // (e.g. jsdom mocks): capture the box post-paint if still unmeasured.
  useEffect(() => {
    const node = ref.current;
    if (!node || props.hidden || lockedOverlay || box.current !== null) return;
    box.current = measureKeptRouteBox(node);
  }, [props.hidden, lockedOverlay]);
  const hiddenBox = box.current;
  return (
    <div
      aria-hidden={props.hidden || undefined}
      className={
        lockedOverlay ? "min-h-0" : props.hidden ? undefined : "h-full min-h-0"
      }
      data-kept-route={props.hidden ? "hidden" : "shown"}
      inert={props.hidden}
      ref={ref}
      style={
        lockedOverlay
          ? {
              // Always identical positioning inside the `relative` locked slot
              // so warm switches flip only composited layer visibility/opacity.
              position: "absolute",
              inset: 0,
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
                ...(props.keepPainted
                  ? {
                      opacity: 0,
                      zIndex: -1,
                      willChange: "opacity",
                    }
                  : { contentVisibility: "hidden" as const }),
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

/**
 * The matched route, with Find jobs and Shortlisted kept alive between
 * visits. A hidden one keeps its state (open job, page, filters, scroll) and
 * the page context and location it was last shown with, so it does no work
 * while another screen changes the URL or the workspace. Coming back to the
 * same URL with nothing changed re-renders nothing at all. An explicit query,
 * hash, or marked Assistant request passes its new key even when the URL
 * repeats. Every other route
 * mounts fresh per path, as before, in its own Suspense boundary so a screen
 * still loading shows its opening surface rather than the previous page.
 */
export function JobFinderKeptRoutesOutlet(props: {
  context: unknown;
  /** The opening surface while a screen's code loads. */
  fallback: ReactNode;
  /** Marks the shown screen's first meaningful paint. */
  readyMarker: ReactNode;
}) {
  const outlet = useOutlet(props.context);
  const { pathname } = useLocation();
  const location = useContext(LocationContext);
  const kept = useRef(new Map<string, KeptRoute>());
  const activeKeptPath = KEPT_ROUTE_PATHS.includes(pathname) ? pathname : null;
  if (activeKeptPath && outlet) {
    const previous = kept.current.get(activeKeptPath);
    if (
      !previous ||
      previous.context !== props.context ||
      !sameLocation(previous.location, location)
    ) {
      kept.current.set(activeKeptPath, {
        visibility: previous?.visibility ?? createKeptRouteVisibility(false),
        context: props.context,
        element: outlet,
        location,
      });
    }
  }

  return (
    <>
      {[...kept.current].map(([path, route]) => {
        const hidden = path !== activeKeptPath;
        return (
          <KeptRouteFrame
            hidden={hidden}
            keepPainted={KEEP_PAINTED_ROUTE_PATHS.includes(path)}
            key={path}
            lockedOverlay={LOCKED_KEEP_PAINTED_ROUTE_PATHS.includes(path)}
            visibility={route.visibility}
          >
            <Suspense fallback={props.fallback}>
              <KeptRouteVisibilityContext.Provider value={route.visibility}>
                <LocationContext.Provider value={route.location}>
                  {route.element}
                </LocationContext.Provider>
              </KeptRouteVisibilityContext.Provider>
              {hidden ? null : props.readyMarker}
            </Suspense>
          </KeptRouteFrame>
        );
      })}
      {activeKeptPath ? null : (
        <Suspense fallback={props.fallback} key={pathname}>
          {outlet}
          {props.readyMarker}
        </Suspense>
      )}
    </>
  );
}
