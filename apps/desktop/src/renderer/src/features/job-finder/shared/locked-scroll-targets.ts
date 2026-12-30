export const LOCKED_PANE_BREAKPOINT = 1280;
export const SCROLL_BOUNDARY_TOLERANCE = 1;
const WHEEL_DELTA_LINE = 1;
const WHEEL_DELTA_PAGE = 2;
export function normalizeWheelDeltaY(
  deltaY: number,
  deltaMode: number,
  pageSize: number,
): number {
  if (deltaMode === WHEEL_DELTA_LINE) {
    return deltaY * 16;
  }
  if (deltaMode === WHEEL_DELTA_PAGE) {
    return deltaY * pageSize;
  }
  return deltaY;
}

/**
 * The real scroll range of an owner. Never `undefined`: an owner that cannot
 * scroll has a range of exactly `0`, and callers must say so. Reporting
 * "unknown" for a non-scrollable owner let the header helpers fall back to
 * `topHeight`, so a route whose outer owner had no range still had
 * `topHeight` pixels subtracted from every wheel delta and written into a
 * scroller the browser immediately clamped back — the delta was destroyed.
 */
export function getScrollRange(element: HTMLElement): number {
  return Math.max(0, element.scrollHeight - element.clientHeight);
}

export function getLockedHeaderWheelTarget(input: {
  deltaY: number;
  maxScrollTop?: number | undefined;
  scrollTop: number;
  topHeight: number;
  viewportWidth: number;
}): number | null {
  const headerBoundary = Math.min(
    input.topHeight,
    Math.max(0, input.maxScrollTop ?? input.topHeight),
  );

  if (
    input.viewportWidth < LOCKED_PANE_BREAKPOINT ||
    input.deltaY === 0 ||
    headerBoundary <= 0 ||
    (input.deltaY > 0 &&
      input.scrollTop >= headerBoundary - SCROLL_BOUNDARY_TOLERANCE) ||
    (input.deltaY < 0 && input.scrollTop <= SCROLL_BOUNDARY_TOLERANCE)
  ) {
    return null;
  }

  return Math.max(0, Math.min(headerBoundary, input.scrollTop + input.deltaY));
}

/**
 * Where the route scroll owner must come to rest so the page header is never
 * left half-scrolled under the fixed shell — a resting position inside the
 * header band clips the H1 mid-glyph. Returns `null` when the current position
 * is already fully in (top) or fully out (past the header), or when there is no
 * header band to resolve.
 *
 * This only normalizes the resting position after a gesture settles: per-event
 * wheel ownership and residual hand-off are unchanged, so a pane still receives
 * exactly the delta the header did not consume.
 */
export function getLockedHeaderSettleScrollTop(input: {
  direction?: "up" | "down" | null;
  maxScrollTop?: number | undefined;
  scrollTop: number;
  topHeight: number;
}): number | null {
  const headerBoundary = Math.min(
    input.topHeight,
    Math.max(0, input.maxScrollTop ?? input.topHeight),
  );

  if (headerBoundary <= SCROLL_BOUNDARY_TOLERANCE) {
    return null;
  }

  if (
    input.scrollTop <= SCROLL_BOUNDARY_TOLERANCE ||
    input.scrollTop >= headerBoundary - SCROLL_BOUNDARY_TOLERANCE
  ) {
    return null;
  }

  if (input.direction === "down") {
    return headerBoundary;
  }

  if (input.direction === "up") {
    return 0;
  }

  return input.scrollTop * 2 >= headerBoundary ? headerBoundary : 0;
}

export function canNestedPaneConsumeWheel(input: {
  clientHeight: number;
  deltaY: number;
  scrollHeight: number;
  scrollTop: number;
}): boolean {
  if (input.deltaY > 0) {
    return input.scrollTop + input.clientHeight < input.scrollHeight - 1;
  }
  if (input.deltaY < 0) {
    return input.scrollTop > 1;
  }
  return false;
}

export function getNestedPaneWheelTarget(input: {
  clientHeight: number;
  deltaMode: number;
  deltaY: number;
  scrollHeight: number;
  scrollTop: number;
}): number | null {
  if (!canNestedPaneConsumeWheel(input)) {
    return null;
  }

  const pixelDelta = normalizeWheelDeltaY(
    input.deltaY,
    input.deltaMode,
    input.clientHeight,
  );
  const maxScrollTop = Math.max(0, input.scrollHeight - input.clientHeight);

  return Math.max(0, Math.min(maxScrollTop, input.scrollTop + pixelDelta));
}

function isNativeWheelOwnerElement(element: HTMLElement): boolean {
  return (
    element.isContentEditable ||
    element.hasAttribute("contenteditable") ||
    element.tagName === "INPUT" ||
    element.tagName === "SELECT" ||
    element.tagName === "TEXTAREA"
  );
}

function isVerticallyScrollableElement(element: HTMLElement): boolean {
  const overflowY = window.getComputedStyle(element).overflowY;

  if (overflowY !== "auto" && overflowY !== "scroll") {
    return false;
  }

  return (
    element.scrollHeight > element.clientHeight + SCROLL_BOUNDARY_TOLERANCE
  );
}

/**
 * Walks ancestors from the wheel target up to the layout content root and
 * collects the vertical scroll owners under the pointer, deepest first. The
 * nearest marked pane ends the chain; everything above it stays owned by the
 * header and outer page. Returns null when the pointer is over a text control
 * so the browser keeps native ownership of the event, including chaining.
 */
export function collectLockedWheelScrollChain(input: {
  contentRoot: Element;
  target: Element;
}): HTMLElement[] | null {
  const chain: HTMLElement[] = [];
  let node: Element | null = input.target;

  while (node && node !== input.contentRoot) {
    if (node instanceof HTMLElement) {
      if (isNativeWheelOwnerElement(node)) {
        return null;
      }
      if (node.dataset.lockedPaneScrollRegion !== undefined) {
        chain.push(node);
        return chain;
      }
      if (isVerticallyScrollableElement(node)) {
        chain.push(node);
      }
    }
    node = node.parentElement;
  }

  return chain;
}

export interface LockedScrollOwner {
  content: HTMLElement;
  scrollArea: HTMLElement;
  lockTopContent: boolean;
  readTopHeight: () => number;
}
