/**
 * One shared way to reach a Settings section, used by the sticky section nav
 * and by the sticky unsaved-changes bar. Both must land on the same element
 * and move focus there, so a keyboard user who follows either affordance ends
 * up in the same place.
 *
 * Returns whether a target was found. Movement is best effort: an environment
 * without `scrollIntoView` still gets focus, and a missing target never
 * throws out of a click handler and takes the rest of the interaction with it.
 */

/** Marks the sticky section nav so the landing can measure it directly. */
export const SETTINGS_SUBNAV_DATA_ATTRIBUTE = "data-settings-subnav";

/**
 * Space kept between the sticky nav's bottom edge and the section heading a
 * jump lands on, so the heading and its first description line sit clearly
 * below the band instead of grazing it.
 */
export const SETTINGS_SECTION_LANDING_GAP_PX = 16;

/**
 * Cards above a target can still settle after the jump (provider status,
 * spend totals, saved-answer lists load after the route mounts and can come
 * in shorter than their placeholders). The landing is re-applied on these
 * delays and whenever the page's content resizes within the settle window,
 * so a late height change above cannot slide the heading back under the
 * sticky nav. Any scroll input from the person ends the window at once.
 */
const SETTINGS_SECTION_SETTLE_DELAYS_MS = [0, 120, 360] as const;
const SETTINGS_SECTION_SETTLE_WINDOW_MS = 1500;
const SETTINGS_SECTION_SETTLE_CANCEL_EVENTS = [
  "wheel",
  "touchstart",
  "pointerdown",
  "keydown",
] as const;

let cancelPendingSettle: (() => void) | null = null;

function landSection(scrollOwner: HTMLElement, target: HTMLElement): void {
  if (target.hasAttribute("data-settings-first-section")) {
    // The first section starts immediately after the page title and nav.
    // Aligning the section itself clips the title on short windows.
    scrollOwner.scrollTop = 0;
    return;
  }
  // scrollIntoView also scrolls the outer document, even with overflow:hidden.
  // That moves the entire shell behind its fixed header and exposes a bottom gap.
  //
  // The clearance is the larger of the target's own scroll margin and the
  // sticky nav's measured height plus a breathing gap. A target nested inside
  // a section (a deep link to one group) has no scroll margin of its own, and
  // a scroll margin read before the nav's first measurement can be stale; the
  // nav itself is the thing the heading must clear.
  const marginClearance =
    Number.parseFloat(getComputedStyle(target).scrollMarginTop) || 0;
  const subnav = scrollOwner.querySelector<HTMLElement>(
    `[${SETTINGS_SUBNAV_DATA_ATTRIBUTE}]`,
  );
  const subnavHeight = subnav ? subnav.getBoundingClientRect().height : 0;
  const clearance = Math.max(
    marginClearance,
    subnavHeight > 0 ? subnavHeight + SETTINGS_SECTION_LANDING_GAP_PX : 0,
  );
  const topPadding =
    Number.parseFloat(getComputedStyle(scrollOwner).paddingTop) || 0;
  const delta =
    target.getBoundingClientRect().top -
    scrollOwner.getBoundingClientRect().top -
    scrollOwner.clientTop -
    clearance -
    topPadding;
  // Sub-pixel drift is not worth a scroll event.
  if (Math.abs(delta) >= 1) scrollOwner.scrollTop += delta;
}

export function focusSettingsSection(sectionId: string): boolean {
  if (typeof document === "undefined") {
    return false;
  }

  const target = document.getElementById(sectionId);
  if (!target) {
    return false;
  }

  cancelPendingSettle?.();
  cancelPendingSettle = null;

  const scrollOwner = target.closest<HTMLElement>("main.screen-scroll-area");
  if (scrollOwner) {
    landSection(scrollOwner, target);
    const timers: number[] = [];
    let resized: ResizeObserver | null = null;
    const cancel = () => {
      for (const timer of timers) window.clearTimeout(timer);
      resized?.disconnect();
      for (const type of SETTINGS_SECTION_SETTLE_CANCEL_EVENTS)
        scrollOwner.removeEventListener(type, cancel);
      if (cancelPendingSettle === cancel) cancelPendingSettle = null;
    };
    const reland = () => {
      // Settings stays mounted as a kept route when the person navigates away
      // to Home, Profile, or Needs you. Never re-apply a Settings scroll jump
      // onto another screen once Settings is hidden.
      if (
        !target.isConnected ||
        Boolean(target.closest('[data-kept-route="hidden"], [inert]'))
      ) {
        cancel();
        return;
      }
      landSection(scrollOwner, target);
    };
    resized =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(reland);
    for (const type of SETTINGS_SECTION_SETTLE_CANCEL_EVENTS)
      scrollOwner.addEventListener(type, cancel, { passive: true });
    for (const delay of SETTINGS_SECTION_SETTLE_DELAYS_MS)
      timers.push(window.setTimeout(reland, delay));
    timers.push(window.setTimeout(cancel, SETTINGS_SECTION_SETTLE_WINDOW_MS));
    const content = scrollOwner.firstElementChild;
    if (content) resized?.observe(content);
    cancelPendingSettle = cancel;
  } else if (typeof target.scrollIntoView === "function") {
    target.scrollIntoView({ block: "start" });
  }
  if (typeof target.focus === "function") {
    target.focus({ preventScroll: true });
  }
  return true;
}
