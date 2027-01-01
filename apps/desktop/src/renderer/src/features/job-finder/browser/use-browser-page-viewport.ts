import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { type DesktopBrowserState } from "@nestor/contracts";

import { subscribeToJobFinderOverlays } from "../shared/navigation/job-finder-overlay-ownership";

import type { BrowserBridge, BrowserPeekRefs } from "./browser-peek-types";
import type { BrowserTab } from "./browser-peek-state";

function hostOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return "";
  }
}

export function useBrowserPageLoading(
  active: BrowserTab | undefined,
  blank: boolean,
) {
  // A page's first load paints white until its content arrives. Until a tab
  // has finished loading its site once (or 4 s pass), the native page stays
  // hidden and the viewport shows the host and a page-shaped skeleton.
  const pageHost = active && !blank ? hostOf(active.url) : "";
  const loadKey = active ? `${active.id}|${pageHost}` : "";
  const loadedPages = useRef(new Set<string>());
  const [slowPage, setSlowPage] = useState<string | null>(null);
  if (active && !blank && !active.loading) loadedPages.current.add(loadKey);
  const firstLoad =
    !!active &&
    !blank &&
    active.loading &&
    !loadedPages.current.has(loadKey) &&
    slowPage !== loadKey;
  useEffect(() => {
    if (!firstLoad) return undefined;
    const timer = setTimeout(() => setSlowPage(loadKey), 4000);
    return () => clearTimeout(timer);
  }, [firstLoad, loadKey]);
  return { firstLoad, pageHost };
}

export function useBrowserPageCover() {
  // App chrome cannot paint above the native page view, so while a menu or
  // picker is open the page is hidden behind a still of itself (Arc-style).
  const [pageHidden, setPageHidden] = useState(false);
  const [snapshot, setSnapshot] = useState<string | null>(null);
  return { pageHidden, setPageHidden, snapshot, setSnapshot };
}

export function useBrowserViewport({
  bridge,
  shown,
  blank,
  pageUnavailable,
  firstLoad,
  state,
  isTopmost,
  overlayRequested,
  cover,
  refs,
}: {
  bridge: BrowserBridge | undefined;
  shown: boolean;
  blank: boolean;
  pageUnavailable: boolean;
  firstLoad: boolean;
  state: DesktopBrowserState;
  isTopmost: () => boolean;
  overlayRequested: boolean;
  cover: ReturnType<typeof useBrowserPageCover>;
  refs: BrowserPeekRefs;
}) {
  const { dialogRef, viewportRef } = refs;
  const { pageHidden, setPageHidden, setSnapshot } = cover;
  useLayoutEffect(() => {
    if (!bridge || !shown) return;
    const dialog = dialogRef.current;
    const viewport = viewportRef.current;
    if (!dialog || !viewport) return;
    const measure = () => {
      const rect = viewport.getBoundingClientRect();
      // The native view cannot follow the panel's opening transform.
      const animating = dialog
        .getAnimations?.()
        .some(
          (animation) => animation.pending || animation.playState === "running",
        );
      void bridge
        .setViewport({
          x: Math.max(0, rect.x),
          y: Math.max(0, rect.y),
          width: Math.max(0, rect.right - Math.max(0, rect.x)),
          height: Math.max(0, rect.bottom - Math.max(0, rect.y)),
          visible:
            isTopmost() &&
            !animating &&
            !blank &&
            !pageUnavailable &&
            !pageHidden &&
            !firstLoad,
        })
        .catch(() => undefined);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    if (dialog.parentElement) observer.observe(dialog.parentElement);
    dialog.addEventListener("animationend", measure);
    dialog.addEventListener("animationcancel", measure);
    const unsubscribe = subscribeToJobFinderOverlays(measure);
    window.addEventListener("resize", measure);
    const frame = requestAnimationFrame(measure);
    return () => {
      observer.disconnect();
      unsubscribe();
      cancelAnimationFrame(frame);
      dialog.removeEventListener("animationend", measure);
      dialog.removeEventListener("animationcancel", measure);
      window.removeEventListener("resize", measure);
      void bridge
        .setViewport({ x: 0, y: 0, width: 0, height: 0, visible: false })
        .catch(() => undefined);
    };
  }, [
    bridge,
    shown,
    blank,
    pageUnavailable,
    pageHidden,
    firstLoad,
    state.presentation,
    isTopmost,
  ]);
  useEffect(() => {
    if (!bridge || !shown) return;
    if (!overlayRequested) {
      setPageHidden(false);
      setSnapshot(null);
      return;
    }
    if (blank || pageUnavailable) {
      setSnapshot(null);
      setPageHidden(true);
      return;
    }
    let cancelled = false;
    void bridge
      .captureActivePage()
      .then((still) => {
        if (cancelled) return;
        setSnapshot(still.dataUrl);
        setPageHidden(true);
      })
      .catch(() => {
        if (!cancelled) setPageHidden(true);
      });
    return () => {
      cancelled = true;
    };
  }, [bridge, shown, blank, pageUnavailable, overlayRequested]);
}
