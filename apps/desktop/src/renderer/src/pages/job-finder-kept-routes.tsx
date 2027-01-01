import { isAssistantNavigationRequest } from "@nestor/contracts";
import {
  createContext,
  Suspense,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
} from "react";
import type { ContextType, ReactElement, ReactNode } from "react";
import {
  UNSAFE_DataRouterContext as DataRouterContext,
  UNSAFE_LocationContext as LocationContext,
  useOutlet,
  type Location,
} from "react-router-dom";
import { HomeScreen } from "@renderer/features/job-finder/home/home-screen";
import { markGuidedSetupAutoOpenSpent } from "@renderer/features/job-finder/setup/guided-setup-auto-open";
import { JOB_FINDER_ROUTE_PATHS } from "@renderer/features/job-finder/shared/navigation/job-finder-route-hrefs";
import {
  createKeptRouteVisibility,
  KeptRouteVisibilityContext,
} from "@renderer/features/job-finder/shared/layout/kept-route-visibility";

import { KeptRouteFrame } from "./job-finder-kept-route-frame";
export { RetryKeptRoute } from "./job-finder-kept-route-frame";
/**
 * The high-frequency screens a person jumps between all day. Mounting them
 * again on every visit rebuilt hundreds of DOM nodes and refetched store
 * data, so they stay mounted once opened and are only hidden while another
 * screen shows. Profile stays unkept for its autosave/tab forms. Settings is
 * a popup over whichever of these screens was showing, never one of them.
 */
const KEPT_ROUTE_PATHS: readonly string[] = [
  "/job-finder/home",
  "/job-finder/discovery",
  "/job-finder/review-queue",
  "/job-finder/applications",
  "/job-finder/schedule",
];

/**
 * High-frequency virtualized screens stay painted off-layer while hidden
 * (`visibility: hidden; opacity: 0; z-index: -1; pointer-events: none`) so
 * Blink never evicts their compositor tiles and switching back lands on
 * Frame 0 without re-rasterizing the list or resume iframe.
 *
 * Locked-layout kept screens always occupy `[data-shell-screen-slot]` at
 * `position: absolute; inset: 0` whether shown or hidden — switching between
 * Find jobs, Shortlisted, and Applications flips only composited visibility,
 * opacity, stacking, pointer-events, and `inert`, eliminating Blink layout and
 * compositor layer teardown. Other screens (Home, Schedule) remain
 * in-flow when shown and `position: fixed` when hidden so they never clip or
 * add to `<main>`'s scrollHeight.
 */
const LOCKED_KEEP_PAINTED_ROUTE_PATHS: readonly string[] = [
  "/job-finder/discovery",
  "/job-finder/review-queue",
  "/job-finder/applications",
];

const HOME_PATH = "/job-finder/home";
const SETTINGS_PATH: string = JOB_FINDER_ROUTE_PATHS.settings;

type LocationContextValue = ContextType<typeof LocationContext>;

/** The page the Settings popup is open over, and goes back to when it closes. */
export const SettingsUnderlayContext = createContext<
  Pick<Location, "pathname" | "search" | "hash">
>({ pathname: HOME_PATH, search: "", hash: "" });

/**
 * Marks the navigation that closes the Settings popup. The page under it
 * never left, so its URL coming back is not a new request to it: a `?job=`
 * link must not open that job a second time.
 */
export const SETTINGS_RETURN_STATE = { settingsReturn: true } as const;

function isSettingsReturn(location: Location): boolean {
  const state: unknown = location.state;
  return (
    typeof state === "object" && state !== null && "settingsReturn" in state
  );
}

interface KeptRoute {
  context: unknown;
  /** Stable per path, so hiding or showing re-renders nothing in the screen. */
  visibility: ReturnType<typeof createKeptRouteVisibility>;
  element: ReactElement;
  location: LocationContextValue;
  /** Home drawn under a Settings launch: it keeps its element once visited. */
  ownElement?: boolean;
}

/** The shown screen that is not kept, such as Profile or Needs you. */
interface OpenPage {
  path: string;
  generation: number;
  element: ReactElement | null;
  location: LocationContextValue;
  /** Its edits were settled in the leave dialog on the way to Settings. */
  leftThroughDialog: boolean;
}

function sameLocation(left: LocationContextValue, right: LocationContextValue) {
  return (
    left.location.pathname === right.location.pathname &&
    left.location.search === right.location.search &&
    left.location.hash === right.location.hash &&
    (isSettingsReturn(right.location) ||
      !(
        Boolean(right.location.search) ||
        Boolean(right.location.hash) ||
        isAssistantNavigationRequest(right.location.state)
      ) ||
      left.location.key === right.location.key)
  );
}

/**
 * Whether the person got past an unsaved-changes dialog on the way to the
 * page now opening. Discard leaves the old edits in the page's form with
 * their autosave switched off, so that page must not come back as it was.
 */
function usePassedLeaveDialog() {
  const router = useContext(DataRouterContext)?.router;
  const passed = useRef(false);
  useEffect(
    () =>
      router?.subscribe((state) => {
        for (const blocker of state.blockers.values())
          if (blocker.state === "proceeding") passed.current = true;
      }),
    [router],
  );
  return passed;
}

/**
 * Opening and closing Settings changes the URL, and the shell answers every
 * new URL by scrolling the page to its top, once at commit and once in the
 * next frame. The page under the popup never left, so its scroll position is
 * put back in that same frame, after the shell's reset and before it paints.
 */
function useScrollHeldUnderSettings(open: boolean, returned: boolean) {
  const top = useRef(0);
  const wasOpen = useRef(false);
  useLayoutEffect(() => {
    if (open === wasOpen.current) return;
    wasOpen.current = open;
    const main = document.querySelector<HTMLElement>(
      "[data-job-finder-shell-content] > main",
    );
    if (!main) return;
    if (open) top.current = main.scrollTop;
    if (top.current === 0 || (!open && !returned)) return;
    queueMicrotask(() =>
      requestAnimationFrame(() => {
        main.scrollTop = top.current;
      }),
    );
  }, [open, returned]);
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
 *
 * Settings is a popup: the screen that was showing stays mounted and painted
 * behind it, with the URL it had, whether it is a kept one or not. Launched
 * straight into Settings, that screen is Home.
 */
export function JobFinderKeptRoutesOutlet(props: {
  context: unknown;
  /** The opening surface while a screen's code loads. */
  fallback: ReactNode;
  /** Marks the shown screen's first meaningful paint. */
  readyMarker: ReactNode;
}) {
  const outlet = useOutlet(props.context);
  const location = useContext(LocationContext);
  const { pathname } = location.location;
  const settingsOpen = pathname === SETTINGS_PATH;
  const settingsWasOpen = useRef(false);
  const passedLeaveDialog = usePassedLeaveDialog();
  const kept = useRef(new Map<string, KeptRoute>());
  const page = useRef<OpenPage | null>(null);
  const screenPath = useRef<string | null>(null);

  if (settingsOpen) {
    if (screenPath.current === null) {
      // Home under a Settings launch must not send the person to guided setup.
      markGuidedSetupAutoOpenSpent();
      screenPath.current = HOME_PATH;
      kept.current.set(HOME_PATH, {
        visibility: createKeptRouteVisibility(false),
        context: props.context,
        element: <HomeScreen />,
        location: {
          ...location,
          location: {
            ...location.location,
            pathname: HOME_PATH,
            search: "",
            hash: "",
            state: null,
            key: "default",
          },
        },
        ownElement: true,
      });
    } else if (!settingsWasOpen.current && page.current) {
      page.current.leftThroughDialog = passedLeaveDialog.current;
    }
  } else {
    screenPath.current = pathname;
    if (KEPT_ROUTE_PATHS.includes(pathname)) {
      page.current = null;
      const previous = kept.current.get(pathname);
      if (
        outlet &&
        (!previous ||
          previous.context !== props.context ||
          !sameLocation(previous.location, location))
      ) {
        kept.current.set(pathname, {
          visibility: previous?.visibility ?? createKeptRouteVisibility(false),
          context: props.context,
          element: previous?.ownElement ? previous.element : outlet,
          location,
          ...(previous?.ownElement ? { ownElement: true } : {}),
        });
      }
    } else {
      const previous =
        page.current?.path === pathname ? page.current : undefined;
      const returned =
        previous &&
        isSettingsReturn(location.location) &&
        sameLocation(previous.location, location);
      const generation = previous
        ? previous.generation + (previous.leftThroughDialog ? 1 : 0)
        : 0;
      page.current = returned
        ? { ...previous, generation, leftThroughDialog: false }
        : {
            path: pathname,
            generation,
            element: outlet,
            location,
            leftThroughDialog: false,
          };
    }
  }
  settingsWasOpen.current = settingsOpen;
  useEffect(() => {
    passedLeaveDialog.current = false;
  }, [location, passedLeaveDialog]);
  useScrollHeldUnderSettings(settingsOpen, isSettingsReturn(location.location));

  const shownPath = screenPath.current;
  const shownPage = page.current;
  const underlay =
    shownPage?.location ??
    (shownPath ? kept.current.get(shownPath)?.location : undefined) ??
    location;

  return (
    <>
      {[...kept.current].map(([path, route]) => {
        const hidden = path !== shownPath;
        return (
          <KeptRouteFrame
            covered={settingsOpen && !hidden}
            hidden={hidden}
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
              {path === pathname ? props.readyMarker : null}
            </Suspense>
          </KeptRouteFrame>
        );
      })}
      {shownPage ? (
        <div
          className="contents"
          data-settings-underlay={settingsOpen || undefined}
          inert={settingsOpen}
          key={`${shownPage.path}:${shownPage.generation}`}
        >
          <Suspense fallback={props.fallback}>
            <LocationContext.Provider value={shownPage.location}>
              {shownPage.element}
            </LocationContext.Provider>
            {settingsOpen ? null : props.readyMarker}
          </Suspense>
        </div>
      ) : null}
      {settingsOpen ? (
        // The popup draws in a portal, so this box stays empty (and gone)
        // unless Settings fails: then its error page shows over the screen.
        // Last, so its unsaved-changes blocker outranks the page's own.
        <div className="absolute inset-0 z-10 overflow-y-auto bg-background empty:hidden">
          <Suspense fallback={null}>
            <SettingsUnderlayContext.Provider value={underlay.location}>
              {outlet}
            </SettingsUnderlayContext.Provider>
            {props.readyMarker}
          </Suspense>
        </div>
      ) : null}
    </>
  );
}
