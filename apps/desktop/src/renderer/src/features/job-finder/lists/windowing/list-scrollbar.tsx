import { memo, useEffect, useRef, type RefObject } from "react";

const MIN_THUMB_HEIGHT_PX = 28;
const OVERFLOW_EPSILON_PX = 1;

interface ScrollMetrics {
  maxScroll: number;
  trackHeight: number;
  thumbHeight: number;
  maxThumbY: number;
  scrollable: boolean;
}

interface ScrollbarProps {
  scrollRef: RefObject<HTMLDivElement | null>;
  contentRef: RefObject<HTMLUListElement | null>;
  /** Changes when the list mounts or unmounts. */
  observeKey: string;
  /** Changes when list contents change height without resizing the pane. */
  syncKey: string;
}

/**
 * Overlay scrollbar for `ListPane`'s native scroll container.
 *
 * The list container itself keeps native `overflow-y: auto` scrolling (wheel,
 * trackpad momentum, touch, keyboard, virtualizer) while
 * hiding Chromium's classic layout-consuming scrollbar gutter so row fills,
 * dividers and column headers reach the panel's right edge on both short and
 * long lists and on both overlay and non-overlay platforms.
 *
 * All scroll-position updates write `transform` directly to the thumb element
 * from cached `ResizeObserver` metrics — no React re-renders, no layout reads
 * during scroll, and no polling.
 */
export const ListScrollbar = memo(function ListScrollbar(
  props: ScrollbarProps,
) {
  const { scrollRef } = props;
  const { trackRef, thumbRef, metricsRef, syncMetrics, syncPosition } =
    useScrollbarMetrics(props);
  const dragRef = useRef<{
    pointerId: number;
    startY: number;
    startScrollTop: number;
  } | null>(null);

  const endDrag = (pointerId?: number) => {
    const drag = dragRef.current;
    if (!drag || (pointerId !== undefined && drag.pointerId !== pointerId)) {
      return;
    }
    dragRef.current = null;
    const track = trackRef.current;
    if (track) {
      track.removeAttribute("data-dragging");
      if (
        typeof track.hasPointerCapture === "function" &&
        track.hasPointerCapture(drag.pointerId)
      ) {
        track.releasePointerCapture(drag.pointerId);
      }
    }
  };

  return (
    <div
      aria-hidden="true"
      data-list-scrollbar=""
      data-scrollable="false"
      onLostPointerCapture={(event) => endDrag(event.pointerId)}
      onPointerCancel={(event) => endDrag(event.pointerId)}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        const scroller = scrollRef.current;
        const track = trackRef.current;
        const thumb = thumbRef.current;
        if (!scroller || !track || !thumb) return;
        syncMetrics();
        const { maxScroll, maxThumbY, thumbHeight, scrollable } =
          metricsRef.current;
        if (!scrollable || maxScroll <= 0) return;

        // Keep keyboard focus on the active list row, matching native scrollbars.
        event.preventDefault();

        // Clicking the track outside the thumb jumps so the thumb centers there.
        if (event.target !== thumb && maxThumbY > 0) {
          const rect = track.getBoundingClientRect();
          const targetY = Math.min(
            maxThumbY,
            Math.max(0, event.clientY - rect.top - thumbHeight / 2),
          );
          scroller.scrollTop = (targetY / maxThumbY) * maxScroll;
          syncPosition();
        }

        dragRef.current = {
          pointerId: event.pointerId,
          startY: event.clientY,
          startScrollTop: scroller.scrollTop,
        };
        track.setAttribute("data-dragging", "true");
        if (typeof track.setPointerCapture === "function") {
          track.setPointerCapture(event.pointerId);
        }
      }}
      onPointerMove={(event) => {
        const drag = dragRef.current;
        const scroller = scrollRef.current;
        if (!drag || drag.pointerId !== event.pointerId || !scroller) return;
        const { maxScroll, maxThumbY } = metricsRef.current;
        if (maxThumbY <= 0 || maxScroll <= 0) return;
        const deltaY = event.clientY - drag.startY;
        scroller.scrollTop = Math.min(
          maxScroll,
          Math.max(0, drag.startScrollTop + (deltaY / maxThumbY) * maxScroll),
        );
      }}
      onPointerUp={(event) => endDrag(event.pointerId)}
      onWheel={(event) => {
        const scroller = scrollRef.current;
        if (!scroller) return;
        scroller.scrollTop += event.deltaY;
      }}
      ref={trackRef}
    >
      <div data-list-scrollbar-thumb="" ref={thumbRef} />
    </div>
  );
});

function useScrollbarMetrics(props: ScrollbarProps) {
  const { scrollRef, contentRef, observeKey, syncKey } = props;
  const trackRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);
  const metricsRef = useRef<ScrollMetrics>({
    maxScroll: 0,
    trackHeight: 0,
    thumbHeight: 0,
    maxThumbY: 0,
    scrollable: false,
  });
  const syncFrameRef = useRef<number | undefined>(undefined);

  const syncPosition = (knownScrollTop?: number) => {
    const scroller = scrollRef.current;
    const thumb = thumbRef.current;
    const { maxScroll, maxThumbY, scrollable } = metricsRef.current;
    if (!scroller || !thumb || !scrollable) return;
    const scrollTop = knownScrollTop ?? scroller.scrollTop;
    const ratio =
      maxScroll > 0 ? Math.min(1, Math.max(0, scrollTop / maxScroll)) : 0;
    const thumbY = Math.round(ratio * maxThumbY);
    thumb.style.transform = `translate3d(0, ${thumbY}px, 0)`;
  };

  const syncMetrics = () => {
    if (syncFrameRef.current !== undefined) {
      window.cancelAnimationFrame(syncFrameRef.current);
      syncFrameRef.current = undefined;
    }
    const scroller = scrollRef.current;
    const track = trackRef.current;
    const thumb = thumbRef.current;
    if (!scroller || !track || !thumb) return;

    // Batch all layout reads before any DOM writes so `syncPosition` never
    // triggers a second forced reflow after writing `thumb.style.height`.
    const clientHeight = scroller.clientHeight;
    const scrollHeight = scroller.scrollHeight;
    const scrollTop = scroller.scrollTop;

    const maxScroll = Math.max(0, scrollHeight - clientHeight);
    const scrollable = clientHeight > 0 && maxScroll > OVERFLOW_EPSILON_PX;
    const scrollableAttr = scrollable ? "true" : "false";
    if (track.getAttribute("data-scrollable") !== scrollableAttr) {
      track.setAttribute("data-scrollable", scrollableAttr);
    }
    const frame = track.parentElement;
    if (frame && frame.getAttribute("data-scrollable") !== scrollableAttr) {
      frame.setAttribute("data-scrollable", scrollableAttr);
    }

    if (!scrollable) {
      metricsRef.current = {
        maxScroll: 0,
        trackHeight: 0,
        thumbHeight: 0,
        maxThumbY: 0,
        scrollable: false,
      };
      return;
    }

    const trackHeight = clientHeight;
    const thumbHeight = Math.min(
      trackHeight,
      Math.max(
        MIN_THUMB_HEIGHT_PX,
        Math.round((clientHeight / scrollHeight) * trackHeight),
      ),
    );
    const heightValue = `${thumbHeight}px`;
    if (thumb.style.height !== heightValue) {
      thumb.style.height = heightValue;
    }
    metricsRef.current = {
      maxScroll,
      trackHeight,
      thumbHeight,
      maxThumbY: Math.max(0, trackHeight - thumbHeight),
      scrollable: true,
    };
    syncPosition(scrollTop);
  };

  // In a real browser, `ResizeObserver` already calls `syncMetrics()` right
  // after natural layout before paint whenever the scroller or list changes
  // size. Schedule the `syncKey` fallback on the next animation frame so row
  // additions/removals never force a synchronous layout flush inside discrete
  // keydown commits (while keeping synchronous measurement in jsdom tests
  // where `ResizeObserver` is absent).
  useEffect(() => {
    if (typeof ResizeObserver === "undefined") {
      syncMetrics();
      return undefined;
    }
    if (syncFrameRef.current !== undefined) {
      window.cancelAnimationFrame(syncFrameRef.current);
    }
    syncFrameRef.current = window.requestAnimationFrame(() => {
      syncFrameRef.current = undefined;
      syncMetrics();
    });
    return () => {
      if (syncFrameRef.current !== undefined) {
        window.cancelAnimationFrame(syncFrameRef.current);
        syncFrameRef.current = undefined;
      }
    };
  }, [syncKey]);

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return undefined;

    const onScroll = () => syncPosition();
    scroller.addEventListener("scroll", onScroll, { passive: true });

    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => syncMetrics())
        : null;
    if (observer) {
      observer.observe(scroller);
      if (contentRef.current) observer.observe(contentRef.current);
    }

    return () => {
      scroller.removeEventListener("scroll", onScroll);
      observer?.disconnect();
    };
  }, [scrollRef, contentRef, observeKey]);

  return { trackRef, thumbRef, metricsRef, syncMetrics, syncPosition };
}
