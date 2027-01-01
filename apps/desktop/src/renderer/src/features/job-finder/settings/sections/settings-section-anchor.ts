import {
  JOB_FINDER_SETTINGS_SECTIONS,
  JOB_FINDER_SETTINGS_SECTION_IDS,
  settingsSectionElementId,
  type JobFinderSettingsSection,
} from "@nestor/contracts";
import {
  SETTINGS_AI_JOB_SEARCH_ANCHOR_ID,
  SETTINGS_RESUME_LEVEL_ANCHOR_ID,
} from "../../shared/navigation/job-finder-route-hrefs";
import { SETTINGS_SPEED_ANCHOR } from "../workflow/settings-speed-control";

export type SettingsPaneId = ReturnType<typeof settingsSectionElementId>;

function paneOf(section: JobFinderSettingsSection): SettingsPaneId {
  const entry = JOB_FINDER_SETTINGS_SECTIONS[section];
  return settingsSectionElementId("within" in entry ? entry.within : section);
}

/** Which pane of the popup shows each place a link can name. */
const PANE_BY_ANCHOR: ReadonlyMap<string, SettingsPaneId> = new Map([
  ...JOB_FINDER_SETTINGS_SECTION_IDS.map(
    (section) => [settingsSectionElementId(section), paneOf(section)] as const,
  ),
  ["settings-ai-provider", paneOf("ai-behavior")] as const,
  [SETTINGS_AI_JOB_SEARCH_ANCHOR_ID, paneOf("ai-behavior")] as const,
  [SETTINGS_RESUME_LEVEL_ANCHOR_ID, paneOf("application-defaults")] as const,
  [SETTINGS_SPEED_ANCHOR, paneOf("app-device")] as const,
]);

/** The pane that holds an anchor, or null for one Settings does not have. */
export function settingsPaneOf(anchorId: string): SettingsPaneId | null {
  return PANE_BY_ANCHOR.get(anchorId) ?? null;
}

/**
 * Cards above a target can still settle after the jump (provider status,
 * spend totals, saved-answer lists load after the popup opens and can come
 * in shorter than their placeholders). The landing is re-applied on these
 * delays and whenever the pane resizes within the settle window, so a late
 * height change above cannot move the heading away. Any scroll input from the
 * person ends the window at once.
 */
const SETTLE_DELAYS_MS = [0, 120, 360] as const;
const SETTLE_WINDOW_MS = 1500;
const SETTLE_CANCEL_EVENTS = [
  "wheel",
  "touchstart",
  "pointerdown",
  "keydown",
] as const;

let cancelPendingSettle: (() => void) | null = null;

/** Stops a jump still settling, so the pane stays where it is put next. */
export function cancelSettingsLanding(): void {
  cancelPendingSettle?.();
}

/** Puts the target's top at the top of the pane, below its padding. */
function land(scroller: HTMLElement, target: HTMLElement): void {
  const padding = Number.parseFloat(getComputedStyle(scroller).paddingTop) || 0;
  const delta =
    target.getBoundingClientRect().top -
    scroller.getBoundingClientRect().top -
    padding;
  // Sub-pixel drift is not worth a scroll event.
  if (Math.abs(delta) >= 1) scroller.scrollTop += delta;
}

/**
 * Scrolls a place in the shown pane to its top and focuses it, so a keyboard
 * user who follows a link or Review ends up there too. A missing or hidden
 * target does nothing.
 */
export function focusSettingsSection(anchorId: string): void {
  cancelSettingsLanding();
  const target = document.getElementById(anchorId);
  const scroller = target?.closest<HTMLElement>("[data-settings-modal-scroll]");
  if (!target || !scroller || target.closest("[hidden]")) return;

  const timers: number[] = [];
  const cancel = () => {
    for (const timer of timers) window.clearTimeout(timer);
    resized.disconnect();
    for (const type of SETTLE_CANCEL_EVENTS)
      window.removeEventListener(type, cancel, true);
    if (cancelPendingSettle === cancel) cancelPendingSettle = null;
  };
  const reland = () => {
    if (target.isConnected && !target.closest("[hidden]"))
      land(scroller, target);
    else cancel();
  };
  const resized = new ResizeObserver(reland);
  cancelPendingSettle = cancel;
  for (const type of SETTLE_CANCEL_EVENTS)
    window.addEventListener(type, cancel, { capture: true, passive: true });
  for (const delay of SETTLE_DELAYS_MS)
    timers.push(window.setTimeout(reland, delay));
  timers.push(window.setTimeout(cancel, SETTLE_WINDOW_MS));
  for (const pane of scroller.children) resized.observe(pane);

  land(scroller, target);
  target.focus({ preventScroll: true });
}
