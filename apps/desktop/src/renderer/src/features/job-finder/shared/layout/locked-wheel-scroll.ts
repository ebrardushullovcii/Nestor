import type { LockedScrollOwner } from "./locked-scroll-targets";
import {
  canNestedPaneConsumeWheel,
  collectLockedWheelScrollChain,
  getLockedHeaderWheelTarget,
  getNestedPaneWheelTarget,
  getScrollRange,
  LOCKED_PANE_BREAKPOINT,
  normalizeWheelDeltaY,
} from "./locked-scroll-targets";

export function handOffLockedWheel(
  event: WheelEvent,
  owner: LockedScrollOwner,
) {
  const { content, scrollArea, lockTopContent } = owner;
  if (
    !lockTopContent ||
    window.innerWidth < LOCKED_PANE_BREAKPOINT ||
    event.ctrlKey ||
    event.metaKey
  ) {
    return;
  }

  const eventTarget = event.target instanceof Element ? event.target : null;
  if (!eventTarget || !content.contains(eventTarget)) {
    return;
  }

  const scrollChain = collectLockedWheelScrollChain({
    contentRoot: content,
    target: eventTarget,
  });
  if (!scrollChain) {
    return;
  }

  const pageSize =
    (scrollChain[0]?.clientHeight ?? scrollArea.clientHeight) ||
    window.innerHeight * 0.85;
  const remainingDeltaY = normalizeWheelDeltaY(
    event.deltaY,
    event.deltaMode,
    pageSize,
  );
  if (remainingDeltaY === 0) {
    return;
  }

  // Native ownership first. While any scroller under the pointer still has
  // range in this direction, the browser scrolls it on the compositor with
  // real momentum and we do not intervene at all — no `preventDefault`, no
  // manual `scrollTop` write, no per-event arbitration. Custom hand-off is
  // permitted only at a true boundary, where the pointed-at chain is
  // exhausted in the wheel's direction and the outer route owner has to
  // take over. Forwarding deltas by hand made every wheel event a
  // main-thread, blocking event and silently ate `topHeight` pixels of it.
  if (
    scrollChain.some((scrollable) =>
      canNestedPaneConsumeWheel({
        clientHeight: scrollable.clientHeight,
        deltaY: remainingDeltaY,
        scrollHeight: scrollable.scrollHeight,
        scrollTop: scrollable.scrollTop,
      }),
    )
  ) {
    return;
  }

  handOffExhaustedChain(event, owner, scrollChain, remainingDeltaY);
}
function handOffExhaustedChain(
  event: WheelEvent,
  { scrollArea, readTopHeight }: LockedScrollOwner,
  scrollChain: HTMLElement[],
  remainingDeltaY: number,
) {
  const initialOuterScrollTop = scrollArea.scrollTop;
  let nextOuterScrollTop = initialOuterScrollTop;
  const maxOuterScrollTop = getScrollRange(scrollArea);
  const paneTargets = new Map<HTMLElement, number>();
  let didManualConsumption = false;

  const topHeight = readTopHeight();
  const consumeLockedHeader = () => {
    const headerTarget = getLockedHeaderWheelTarget({
      deltaY: remainingDeltaY,
      maxScrollTop: maxOuterScrollTop,
      scrollTop: nextOuterScrollTop,
      topHeight,
      viewportWidth: window.innerWidth,
    });
    if (headerTarget === null) {
      return;
    }

    const consumedDeltaY = headerTarget - nextOuterScrollTop;
    nextOuterScrollTop = headerTarget;
    remainingDeltaY -= consumedDeltaY;
    didManualConsumption ||= consumedDeltaY !== 0;
  };

  // The chain is ordered deepest first: an unmarked inner well consumes
  // before its marked pane, and the marked pane consumes before the
  // outer page.
  const consumeChainScroller = (scrollable: HTMLElement) => {
    const paneStart = scrollable.scrollTop;
    const paneTarget = getNestedPaneWheelTarget({
      clientHeight: scrollable.clientHeight,
      deltaMode: 0,
      deltaY: remainingDeltaY,
      scrollHeight: scrollable.scrollHeight,
      scrollTop: paneStart,
    });
    if (paneTarget === null) {
      return;
    }

    paneTargets.set(scrollable, paneTarget);
    remainingDeltaY -= paneTarget - paneStart;
    didManualConsumption ||= paneTarget !== paneStart;
  };

  if (remainingDeltaY > 0) {
    consumeLockedHeader();
    scrollChain.forEach(consumeChainScroller);
  } else {
    scrollChain.forEach(consumeChainScroller);
    if (remainingDeltaY < 0) {
      consumeLockedHeader();
    }
  }

  // If a scroller or the header reached its boundary during this event, let
  // any remaining delta continue through the outer scroll owner. Setting
  // scrollTop keeps the handoff deterministic while the browser still
  // clamps to the outer element's real scroll range.
  if (didManualConsumption && remainingDeltaY !== 0) {
    nextOuterScrollTop = Math.min(
      maxOuterScrollTop,
      Math.max(0, nextOuterScrollTop + remainingDeltaY),
    );
  }

  const outerMoved = nextOuterScrollTop !== initialOuterScrollTop;
  const movedPaneTargets: Array<[HTMLElement, number]> = [];
  for (const [scrollable, paneTarget] of paneTargets) {
    if (scrollable.scrollTop !== paneTarget) {
      movedPaneTargets.push([scrollable, paneTarget]);
    }
  }
  if (!outerMoved && movedPaneTargets.length === 0) {
    return;
  }

  event.preventDefault();
  if (outerMoved) {
    scrollArea.scrollTop = nextOuterScrollTop;
  }
  for (const [scrollable, paneTarget] of movedPaneTargets) {
    scrollable.scrollTop = paneTarget;
  }
}
