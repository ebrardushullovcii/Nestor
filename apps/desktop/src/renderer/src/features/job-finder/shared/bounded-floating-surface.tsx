import type { RefObject } from "react";
import { useCallback, useEffect, useState } from "react";

import type {
  BoundedFloatingSurfaceAlignment,
  BoundedFloatingSurfacePlacement,
  BoundedFloatingSurfaceSide,
} from "./floating-surface-placement";
import { resolveBoundedFloatingSurfacePlacement } from "./floating-surface-placement";

/**
 * Shared floating-surface layer. Every popover, menu, dropdown and floating
 * panel in Job Finder goes through this so the bound is applied once instead of
 * being re-derived per call site: collision avoidance (flip and shift), a
 * viewport-derived max height, and an internal scroll region whose edge
 * indicators sit at the edge they describe.
 *
 * Exported for other surfaces (the Studio Assistant panel, search history) so
 * they inherit the same behaviour without copying the measurement code.
 */

interface UseBoundedFloatingSurfaceOptions {
  alignment?: BoundedFloatingSurfaceAlignment;
  /**
   * Height the surface wants when nothing constrains it. Supplying it keeps a
   * comfortably-fitting surface on its preferred side instead of flipping just
   * because the other side happens to be a few pixels roomier.
   */
  desiredHeight?: number;
  gap?: number;
  margin?: number;
  minWidth?: number;
  open: boolean;
  preferredWidth: number;
  side?: BoundedFloatingSurfaceSide;
  /** Resolves the current trigger; sidebar and compact triggers can differ. */
  triggerRef: RefObject<HTMLElement | null> | (() => HTMLElement | null);
}

function readViewport(): { height: number; width: number } {
  // `visualViewport` first (it is the only source that reports a pinch-zoom or
  // an on-screen keyboard), then the document box, which excludes the
  // scrollbar gutter. A zero-sized document box is not a viewport, so
  // `innerWidth`/`innerHeight` are the last resort rather than a silent zero.
  // The document box is read only when needed: reading it forces a layout.
  const visual = window.visualViewport;
  if (visual?.height && visual.width) {
    return { height: visual.height, width: visual.width };
  }
  const documentRect = document.documentElement.getBoundingClientRect();
  return {
    height: visual?.height || documentRect.height || window.innerHeight,
    width: visual?.width || documentRect.width || window.innerWidth,
  };
}

/** How long a page may take to settle after the window changes size. */
const RESIZE_SETTLE_MS = 400;

/**
 * Measure the trigger and keep one bounded placement in sync with the window.
 * Returns `null` until the first measurement lands so callers never paint an
 * unbounded surface for a frame.
 */
export function useBoundedFloatingSurface(
  options: UseBoundedFloatingSurfaceOptions,
): BoundedFloatingSurfacePlacement | null {
  const {
    alignment,
    desiredHeight,
    gap,
    margin,
    minWidth,
    open,
    preferredWidth,
    side,
    triggerRef,
  } = options;
  const [placement, setPlacement] =
    useState<BoundedFloatingSurfacePlacement | null>(null);

  const resolveTrigger = useCallback((): HTMLElement | null => {
    if (typeof triggerRef === "function") {
      return triggerRef();
    }
    return triggerRef.current;
  }, [triggerRef]);

  useEffect(() => {
    if (!open) {
      setPlacement(null);
      return undefined;
    }

    const update = () => {
      const trigger = resolveTrigger();
      if (!trigger) {
        return;
      }
      const anchor = trigger.getBoundingClientRect();
      const next = resolveBoundedFloatingSurfacePlacement({
        anchor,
        viewport: readViewport(),
        preferredWidth,
        ...(alignment === undefined ? {} : { alignment }),
        ...(desiredHeight === undefined ? {} : { desiredHeight }),
        ...(gap === undefined ? {} : { gap }),
        ...(margin === undefined ? {} : { margin }),
        ...(minWidth === undefined ? {} : { minWidth }),
        ...(side === undefined ? {} : { side }),
      });
      setPlacement((current) =>
        current &&
        current.bottom === next.bottom &&
        current.left === next.left &&
        current.maxHeight === next.maxHeight &&
        current.side === next.side &&
        current.top === next.top &&
        current.width === next.width
          ? current
          : next,
      );
    };

    // A resize can also change the page's layout (two columns to one), which
    // lands after the event, so the trigger is followed until it has settled.
    let frame = 0;
    const onResize = () => {
      const settledBy = performance.now() + RESIZE_SETTLE_MS;
      const follow = () => {
        update();
        if (performance.now() < settledBy)
          frame = requestAnimationFrame(follow);
      };
      cancelAnimationFrame(frame);
      follow();
    };

    update();
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", update, true);
    window.visualViewport?.addEventListener("resize", onResize);
    window.visualViewport?.addEventListener("scroll", update);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", update, true);
      window.visualViewport?.removeEventListener("resize", onResize);
      window.visualViewport?.removeEventListener("scroll", update);
    };
  }, [
    alignment,
    desiredHeight,
    gap,
    margin,
    minWidth,
    open,
    preferredWidth,
    resolveTrigger,
    side,
  ]);

  return placement;
}
