/**
 * Scrolls only the detail's own scroll region (never the locked screen
 * around it) so the whole of `node` is in view, its top first when it is
 * taller than the region.
 */
export function revealInDetail(node: HTMLElement) {
  const scroller = node.closest<HTMLElement>(
    "[data-locked-pane-scroll-region]",
  );
  if (!scroller) return;
  const gap = 16;
  const box = node.getBoundingClientRect();
  const view = scroller.getBoundingClientRect();
  let delta = 0;
  if (box.bottom > view.bottom - gap) delta = box.bottom - view.bottom + gap;
  if (box.top - delta < view.top + gap) delta = box.top - view.top - gap;
  if (delta !== 0) scroller.scrollTop += delta;
}
