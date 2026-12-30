import { useLayoutEffect, useRef } from "react";

import type { Location } from "react-router-dom";
import type { RefObject } from "react";

export function useShellRouteRefs() {
  const mainRef = useRef<HTMLElement | null>(null);
  // Whether the person left the page scrolled. Writing a scroll position
  // forces a layout of the new screen, so a page already at the top is left
  // alone; scroll events land before the next frame's callbacks.
  const isMainScrolledRef = useRef(false);
  const routeContainerRef = useRef<HTMLDivElement | null>(null);
  // The live region is written directly: as state, the announcement re-rendered
  // the whole shell twice on every navigation.
  const routeAnnouncementRef = useRef<HTMLSpanElement | null>(null);
  return {
    mainRef,
    isMainScrolledRef,
    routeContainerRef,
    routeAnnouncementRef,
  };
}

export function useShellRouteFocus({
  activeScreenLabel,
  location,
  refs,
  feedbackMarkedPathRef,
}: {
  activeScreenLabel: string;
  location: Location;
  refs: ReturnType<typeof useShellRouteRefs>;
  feedbackMarkedPathRef: RefObject<string | null>;
}) {
  const { mainRef, isMainScrolledRef, routeAnnouncementRef } = refs;
  useLayoutEffect(() => {
    const main = mainRef.current;
    // A destination section owns its focus and scroll position. Resetting the
    // shell after it mounts would send an anchored Settings link back to top.
    const hasDestinationAnchor = Boolean(location.hash);
    document.title = `${activeScreenLabel} | Job Finder | Nestor`;
    const announcement = routeAnnouncementRef.current;
    if (announcement) announcement.textContent = "";
    if (
      !hasDestinationAnchor &&
      main &&
      (isMainScrolledRef.current || main.scrollTop > 0)
    ) {
      main.scrollTop = 0;
      main.scrollTo({ top: 0, behavior: "instant" });
      isMainScrolledRef.current = false;
    }

    // Focus and narrow-viewport reflow run inside the next animation frame
    // rather than forcing a synchronous full-document layout flush before the
    // new route paints.
    const frame = window.requestAnimationFrame(() => {
      if (!hasDestinationAnchor) {
        if (main && (isMainScrolledRef.current || main.scrollTop > 0)) {
          main.scrollTop = 0;
          main.scrollTo({ top: 0, behavior: "instant" });
          isMainScrolledRef.current = false;
        }
        focusRouteMain(main);
        const usesNarrowShellReflow =
          window.matchMedia?.("(max-width: 639px)").matches ?? false;
        if (usesNarrowShellReflow) {
          main?.scrollIntoView({ block: "start" });
        }
      }
      if (feedbackMarkedPathRef.current === location.pathname) {
        feedbackMarkedPathRef.current = null;
      } else {
        try {
          globalThis.performance?.mark?.(
            `job-finder:route:${location.pathname}:feedback-committed`,
          );
        } catch {
          // Navigation timing is diagnostic only and must never block routing.
        }
      }
      if (announcement)
        announcement.textContent = `${activeScreenLabel} opened.`;
    });

    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [activeScreenLabel, location.hash, location.pathname]);
}

function focusRouteMain(main: HTMLElement | null) {
  const focused = document.activeElement;
  const focusInShownMain =
    focused instanceof HTMLElement &&
    focused !== main &&
    Boolean(main?.contains(focused)) &&
    !focused.closest('[data-kept-route="hidden"]');
  const focusInDialog =
    focused instanceof HTMLElement &&
    Boolean(focused.closest('[aria-modal="true"], [role="dialog"]'));
  if (!focusInShownMain && !focusInDialog) {
    main?.focus({ preventScroll: true });
  }
}
