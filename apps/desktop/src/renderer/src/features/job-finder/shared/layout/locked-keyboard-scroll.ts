import type { LockedScrollOwner } from "./locked-scroll-targets";
import {
  LOCKED_PANE_BREAKPOINT,
  SCROLL_BOUNDARY_TOLERANCE,
  getLockedHeaderWheelTarget,
  getNestedPaneWheelTarget,
  getScrollRange,
} from "./locked-scroll-targets";

const INTERACTIVE_KEYBOARD_TARGET_SELECTOR = [
  "button",
  "a[href]",
  "input",
  "textarea",
  "select",
  "summary",
  '[contenteditable="true"]',
  '[role="button"]',
  '[role="checkbox"]',
  '[role="combobox"]',
  '[role="link"]',
  '[role="listbox"]',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
  '[role="option"]',
  '[role="radio"]',
  '[role="searchbox"]',
  '[role="slider"]',
  '[role="spinbutton"]',
  '[role="switch"]',
  '[role="tab"]',
  '[role="textbox"]',
  '[role="treeitem"]',
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

export function scrollLockedContentByKey(
  event: KeyboardEvent,
  owner: LockedScrollOwner,
) {
  const { content, scrollArea, lockTopContent } = owner;
  if (
    !lockTopContent ||
    window.innerWidth < LOCKED_PANE_BREAKPOINT ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey
  ) {
    return;
  }

  const eventTarget = keyboardScrollTarget(event, content);
  if (!eventTarget) return;
  const nestedScrollPane = eventTarget.closest<HTMLElement>(
    "[data-locked-pane-scroll-region]",
  );

  // A focusable nested pane owns scrolling only while the pane itself has
  // focus. Descendant controls retain their native keyboard behavior.
  if (nestedScrollPane && eventTarget !== nestedScrollPane) {
    return;
  }

  // Leave keyboard ownership with controls and other interactive
  // descendants. In particular, Space must still activate buttons,
  // links, summaries, and custom role=button elements.
  if (
    eventTarget !== nestedScrollPane &&
    eventTarget.closest<HTMLElement>(INTERACTIVE_KEYBOARD_TARGET_SELECTOR)
  ) {
    return;
  }

  if (event.key === "Home" || event.key === "End") {
    const atStart = event.key === "Home";
    if (
      nestedScrollPane &&
      content.contains(nestedScrollPane) &&
      scrollToBoundary(event, nestedScrollPane, atStart)
    )
      return;
    scrollToBoundary(event, scrollArea, atStart);
    return;
  }
  const deltaY = keyScrollDelta(event, nestedScrollPane, scrollArea);
  if (deltaY === null) return;
  scrollByDelta(event, owner, nestedScrollPane, deltaY);
}

function scrollToBoundary(
  event: KeyboardEvent,
  scrollArea: HTMLElement,
  atStart: boolean,
) {
  const target = atStart ? 0 : getScrollRange(scrollArea);
  const canMove = atStart
    ? scrollArea.scrollTop > SCROLL_BOUNDARY_TOLERANCE
    : scrollArea.scrollTop < target - SCROLL_BOUNDARY_TOLERANCE;
  if (!canMove) return false;
  event.preventDefault();
  scrollArea.scrollTop = target;
  return true;
}

function keyScrollDelta(
  event: KeyboardEvent,
  nestedScrollPane: HTMLElement | null,
  scrollArea: HTMLElement,
) {
  switch (event.key) {
    case "ArrowDown":
      return 40;
    case "ArrowUp":
      return -40;
    case "PageDown":
      return (
        (nestedScrollPane?.clientHeight ?? scrollArea.clientHeight) ||
        window.innerHeight * 0.85
      );
    case "PageUp":
      return -(
        (nestedScrollPane?.clientHeight ?? scrollArea.clientHeight) ||
        window.innerHeight * 0.85
      );
    case " ":
    case "Space":
    case "Spacebar": {
      const size =
        (nestedScrollPane?.clientHeight ?? scrollArea.clientHeight) ||
        window.innerHeight * 0.85;
      return event.shiftKey ? -size : size;
    }
    default:
      return null;
  }
}

function scrollByDelta(
  event: KeyboardEvent,
  { scrollArea, content, readTopHeight }: LockedScrollOwner,
  nestedScrollPane: HTMLElement | null,
  deltaY: number,
) {
  let remainingDeltaY = deltaY;
  const initialOuterScrollTop = scrollArea.scrollTop;
  let nextOuterScrollTop = initialOuterScrollTop;
  let nextNestedScrollTop: number | null = null;

  const topHeight = readTopHeight();
  const consumeLockedHeader = () => {
    const headerTarget = getLockedHeaderWheelTarget({
      deltaY: remainingDeltaY,
      maxScrollTop: getScrollRange(scrollArea),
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
  };

  const consumeNestedPane = () => {
    if (!nestedScrollPane || !content.contains(nestedScrollPane)) {
      return;
    }

    const paneStart = nestedScrollPane.scrollTop;
    const paneTarget = getNestedPaneWheelTarget({
      clientHeight: nestedScrollPane.clientHeight,
      deltaMode: 0,
      deltaY: remainingDeltaY,
      scrollHeight: nestedScrollPane.scrollHeight,
      scrollTop: paneStart,
    });
    if (paneTarget === null) {
      return;
    }

    nextNestedScrollTop = paneTarget;
    remainingDeltaY -= paneTarget - paneStart;
  };

  if (remainingDeltaY > 0) {
    consumeLockedHeader();
    consumeNestedPane();
  } else {
    consumeNestedPane();
    if (remainingDeltaY < 0) {
      consumeLockedHeader();
    }
  }

  if (remainingDeltaY !== 0) {
    const maxOuterScrollTop = Math.max(
      0,
      scrollArea.scrollHeight - scrollArea.clientHeight,
    );
    const candidateOuterScrollTop = Math.max(
      0,
      nextOuterScrollTop + remainingDeltaY,
    );
    nextOuterScrollTop = Math.min(maxOuterScrollTop, candidateOuterScrollTop);
  }

  const outerMoved = nextOuterScrollTop !== initialOuterScrollTop;
  const paneMoved =
    nextNestedScrollTop !== null &&
    nextNestedScrollTop !== nestedScrollPane?.scrollTop;
  if (!outerMoved && !paneMoved) {
    return;
  }

  event.preventDefault();
  if (outerMoved) {
    scrollArea.scrollTop = nextOuterScrollTop;
  }
  const nestedTarget = nextNestedScrollTop;
  if (paneMoved && nestedScrollPane && nestedTarget !== null) {
    nestedScrollPane.scrollTop = nestedTarget;
  }
}

function keyboardScrollTarget(
  event: KeyboardEvent,
  content: HTMLElement,
): HTMLElement | null {
  const target = event.target instanceof HTMLElement ? event.target : null;
  if (
    target &&
    (target.isContentEditable ||
      target.tagName === "INPUT" ||
      target.tagName === "TEXTAREA" ||
      target.tagName === "SELECT")
  ) {
    return null;
  }

  const eventTarget = target instanceof Element ? target : null;
  if (!eventTarget || !content.contains(eventTarget)) {
    return null;
  }

  return eventTarget;
}
