import { useEffect, useLayoutEffect, useRef } from "react";
import { getJobFinderScrollBehavior } from "../navigation/job-finder-scroll-behavior";
import { scrollLockedContentByKey } from "./locked-keyboard-scroll";
import {
  getLockedHeaderSettleScrollTop,
  getScrollRange,
} from "./locked-scroll-targets";
import { handOffLockedWheel } from "./locked-wheel-scroll";

// Long enough to cover one continuous wheel or trackpad gesture, short enough
// that the header never rests half-visible while the user reads the page.
const HEADER_SETTLE_DELAY_MS = 140;

export function useLockedScreenScroll(
  lockTopContent: boolean,
  scrollResetKey?: string | number,
) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const topRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const scrollResetKeyRef = useRef(scrollResetKey);
  // The header height is read when a wheel, key or scroll needs it, when
  // layout is already up to date. Measuring it on mount forced a full layout
  // of the new screen before its first paint and rendered the layout twice.
  const readTopHeight = () =>
    Math.round(topRef.current?.getBoundingClientRect().height ?? 0);

  // `main` is intentionally overflow-hidden for locked routes, so this
  // nested element is the route's scroll owner. Reset it before paint when
  // the caller changes the route/view identity; otherwise route reuse can
  // leave the route header underneath the fixed shell. A freshly mounted
  // owner already starts at the top, and writing its scroll position forced
  // a layout of the whole new screen, so mount only turns anchoring off.
  // Disable CSS scroll anchoring on this owner: status rows and first-result
  // hydration may change the header height after entry, but must not invent
  // a partial scroll position. Explicit wheel/keyboard/first-result writes
  // still own later scrolling.
  useLayoutEffect(() => {
    const scrollArea = scrollRef.current;
    const topContentNode = topRef.current;
    if (!scrollArea || !lockTopContent) {
      return undefined;
    }

    scrollArea.style.overflowAnchor = "none";
    if (topContentNode) {
      topContentNode.style.overflowAnchor = "none";
    }
    if (scrollResetKeyRef.current === scrollResetKey) {
      return undefined;
    }
    scrollResetKeyRef.current = scrollResetKey;

    scrollArea.scrollLeft = 0;
    scrollArea.scrollTop = 0;
    if (topContentNode) {
      topContentNode.scrollLeft = 0;
      topContentNode.scrollTop = 0;
    }

    return undefined;
  }, [lockTopContent, scrollResetKey]);

  // Snap the route header fully in or fully out once scrolling settles. Any
  // input source can otherwise leave the header band half-scrolled under the
  // fixed shell, which paints a title clipped through the middle of its
  // glyphs. Per-event wheel/keyboard ownership is untouched: this only
  // normalizes where the outer owner comes to rest.
  useEffect(() => {
    const scrollArea = scrollRef.current;

    if (!scrollArea || !lockTopContent) {
      return undefined;
    }

    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    let lastScrollTop = scrollArea.scrollTop;

    const settleHeaderBoundary = (direction: "up" | "down" | null) => {
      const settleTarget = getLockedHeaderSettleScrollTop({
        direction,
        maxScrollTop: getScrollRange(scrollArea),
        scrollTop: scrollArea.scrollTop,
        topHeight: readTopHeight(),
      });

      if (settleTarget === null) {
        return;
      }

      lastScrollTop = settleTarget;
      scrollArea.scrollTo({
        behavior: getJobFinderScrollBehavior(),
        top: settleTarget,
      });
    };

    const handleScroll = () => {
      const currentScrollTop = scrollArea.scrollTop;
      const direction =
        currentScrollTop === lastScrollTop
          ? null
          : currentScrollTop > lastScrollTop
            ? "down"
            : "up";
      lastScrollTop = currentScrollTop;

      if (settleTimer !== null) {
        clearTimeout(settleTimer);
      }

      settleTimer = setTimeout(() => {
        settleTimer = null;
        settleHeaderBoundary(direction);
      }, HEADER_SETTLE_DELAY_MS);
    };

    scrollArea.addEventListener("scroll", handleScroll, { passive: true });

    return () => {
      if (settleTimer !== null) {
        clearTimeout(settleTimer);
      }
      scrollArea.removeEventListener("scroll", handleScroll);
    };
  }, [lockTopContent]);

  useEffect(() => {
    const content = contentRef.current;
    const scrollArea = scrollRef.current;

    if (!content || !scrollArea) {
      return undefined;
    }

    const owner = { content, scrollArea, lockTopContent, readTopHeight };
    const handleContentWheel = (event: WheelEvent) =>
      handOffLockedWheel(event, owner);
    const handleContentKeyDown = (event: KeyboardEvent) =>
      scrollLockedContentByKey(event, owner);
    content.addEventListener("wheel", handleContentWheel, {
      capture: true,
      passive: false,
    });
    content.addEventListener("keydown", handleContentKeyDown, {
      capture: true,
    });

    return () => {
      content.removeEventListener("wheel", handleContentWheel, {
        capture: true,
      });
      content.removeEventListener("keydown", handleContentKeyDown, {
        capture: true,
      });
    };
  }, [lockTopContent]);

  return { scrollRef, topRef, contentRef };
}
