import type { RefObject } from "react";
import { useEffectWhileKeptRouteShown } from "@renderer/features/job-finder/lib/kept-route-visibility";

/**
 * Applications is a locked screen: its list and its details scroll inside
 * their own panes, and the boxes around them (the shell's `main`, the
 * locked content box) are `overflow: hidden` frames that must never move.
 * A frame that is hidden can still be scrolled from script or by the
 * browser revealing something (`scrollIntoView` with `block: "start"`, a
 * find, the assistant pointing at a section): the panes then slid up out
 * of the window and left ~450px of empty page under them, with no
 * scrollbar to bring them back. Any scroll of such a frame is undone as
 * it happens. The panes and the screen's own scroll owner (`overflow:
 * auto`) are untouched.
 *
 * `anchor` is an element in the screen's header, inside every frame.
 */
export function useLockedFrameUnscrolled(
  anchor: RefObject<HTMLElement | null>,
): void {
  // Only while Applications is the screen shown: a kept, hidden screen
  // leaves the shared frames to the screen in front.
  useEffectWhileKeptRouteShown(() => {
    const onScroll = (event: Event) => {
      const frame = event.target;
      const node = anchor.current;
      if (!(frame instanceof HTMLElement) || !node) return;
      if (frame.scrollTop === 0 && frame.scrollLeft === 0) return;
      // The frames around the header, and the content box right after it.
      const around = frame !== node && frame.contains(node);
      const content = frame.previousElementSibling?.contains(node) ?? false;
      if (!around && !content) return;
      const style = getComputedStyle(frame);
      const overflowY = style.overflowY || style.overflow;
      if (overflowY !== "hidden" && overflowY !== "clip") return;
      frame.scrollTop = 0;
      frame.scrollLeft = 0;
    };
    // Scroll events do not bubble; the capture phase sees every one.
    document.addEventListener("scroll", onScroll, true);
    return () => document.removeEventListener("scroll", onScroll, true);
  }, [anchor]);
}
