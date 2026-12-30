interface JobFinderRevealView {
  innerWidth: number;
  getComputedStyle: (element: Element) => CSSStyleDeclaration;
  matchMedia?: (query: string) => Pick<MediaQueryList, "matches">;
}

// Shell header geometry mirrors `job-finder-shell`: below the sm breakpoint
// the page header scrolls in flow; from sm up it is one fixed 48px row
// (`sm:fixed sm:inset-x-0 sm:top-0`, content padded by `sm:pt-12`) at every
// width. The sidebar sits beside the page and never adds to the header.
const JOB_FINDER_SM_MIN_VIEWPORT_WIDTH_PX = 640;
const JOB_FINDER_WIDE_SHELL_MIN_VIEWPORT_WIDTH_PX = 1280;
const JOB_FINDER_FIXED_HEADER_HEIGHT_PX = 48;
const JOB_FINDER_WIDE_HEADER_HEIGHT_PX = 48;
// Shared breathing gap between a revealed target and whatever sits above it.
const JOB_FINDER_REVEAL_TOP_GAP_PX = 16;

// Tailwind scale: `scroll-mt-4` = 16px gap; from sm up the fixed header adds
// 48px (48px + 16px = 64px = `scroll-mt-16`) at every width. Consumers must
// render these exact tokens so native `scrollIntoView` reveals cannot drift
// from this geometry.
export const JOB_FINDER_REVEAL_SCROLL_MARGIN_CLASSES = {
  base: "scroll-mt-4",
  fixedHeader: "sm:scroll-mt-[4rem]",
  wideFixedHeader: "xl:scroll-mt-[4rem]",
} as const;

type JobFinderRevealChromeMode =
  | "static-header"
  | "fixed-header"
  | "wide-fixed-header";

export function resolveJobFinderRevealChromeMode(
  viewportWidthPx: number,
): JobFinderRevealChromeMode {
  if (viewportWidthPx < JOB_FINDER_SM_MIN_VIEWPORT_WIDTH_PX) {
    return "static-header";
  }

  return viewportWidthPx >= JOB_FINDER_WIDE_SHELL_MIN_VIEWPORT_WIDTH_PX
    ? "wide-fixed-header"
    : "fixed-header";
}

export function resolveJobFinderRevealClearancePx(
  mode: JobFinderRevealChromeMode,
): number {
  switch (mode) {
    case "fixed-header":
      return JOB_FINDER_FIXED_HEADER_HEIGHT_PX + JOB_FINDER_REVEAL_TOP_GAP_PX;
    case "wide-fixed-header":
      return JOB_FINDER_WIDE_HEADER_HEIGHT_PX + JOB_FINDER_REVEAL_TOP_GAP_PX;
    default:
      return JOB_FINDER_REVEAL_TOP_GAP_PX;
  }
}

function isVerticalScrollport(
  element: Element,
  view: JobFinderRevealView,
): element is HTMLElement {
  if (!(element instanceof HTMLElement)) {
    return false;
  }

  const overflowY = view.getComputedStyle(element).overflowY;

  return (
    (overflowY === "auto" || overflowY === "scroll") &&
    element.scrollHeight > element.clientHeight
  );
}

/**
 * Nearest ancestor (excluding `start`) that actually scrolls vertically.
 * Starts searching at `from` so a pinned scrollport can be skipped by passing
 * its parent on the next attempt.
 */
function findNearestVerticalScrollportFrom(
  start: Element | null,
  view: JobFinderRevealView,
): HTMLElement | null {
  let node: Element | null = start?.parentElement ?? null;

  while (node) {
    if (isVerticalScrollport(node, view)) {
      return node;
    }

    node = node.parentElement;
  }

  return null;
}

/**
 * Contained reveal: aligns `target` so its viewport top clears the shell
 * header plus the shared breathing gap, using only explicit scroller
 * adjustments. Never animates, never delegates scrolling to the browser, and
 * never scrolls an inner scroller that is pinned at its boundary — pinned
 * levels hand the remaining correction to the next outer scroller instead,
 * which is what lets a stacked page-level reveal clear the fixed header.
 */
export function revealBelowShellHeader(
  target: HTMLElement,
  view: JobFinderRevealView,
  maxAttempts = 6,
): void {
  const clearancePx = resolveJobFinderRevealClearancePx(
    resolveJobFinderRevealChromeMode(view.innerWidth),
  );
  let searchFrom: Element | null = target;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const errorPx = target.getBoundingClientRect().top - clearancePx;

    if (errorPx >= 0) {
      return;
    }

    const scrollport = findNearestVerticalScrollportFrom(searchFrom, view);

    if (!scrollport) {
      return;
    }

    const previousScrollTop = scrollport.scrollTop;
    scrollport.scrollTop = Math.max(0, previousScrollTop + errorPx);

    if (scrollport.scrollTop === previousScrollTop) {
      searchFrom = scrollport;
      continue;
    }
  }
}
