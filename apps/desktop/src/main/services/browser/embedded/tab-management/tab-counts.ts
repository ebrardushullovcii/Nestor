import { reportSelfLimitHit } from "@nestor/core";
import {
  EMBEDDED_BROWSER_MAX_WORKING_TABS,
  EMBEDDED_BROWSER_MAX_TOTAL_TABS,
} from "@nestor/contracts";
import type { BrowserState } from "../embedded-browser-state";

const MAX_TABS = EMBEDDED_BROWSER_MAX_WORKING_TABS;

export const MAX_TOTAL_TABS = EMBEDDED_BROWSER_MAX_TOTAL_TABS;

/** Every open tab, the person's own included; the limit counts them all. */
export function openTabCount(state: BrowserState): number {
  return [...state.pageMap.values()].filter(
    (page) => !page.contents.isDestroyed(),
  ).length;
}

/** Waiting forms keep their renderers and attachments but release working capacity. */
export function workingTabCount(state: BrowserState): number {
  const working = new Set(
    [...state.operationClaims.values()].flatMap((claim) => [...claim.tabs]),
  );
  const waiting = new Set(
    [...state.ownedTabs.values()].flatMap((tabs) => [...tabs]),
  );
  return [...state.pageMap.values()].filter(
    (page) =>
      !page.contents.isDestroyed() &&
      (working.has(page.id) ||
        (!state.parkedTabs.has(page.id) &&
          !waiting.has(page.id) &&
          !state.personTabs.has(page.id) &&
          !state.heldTabs.has(page.id))),
  ).length;
}

export function hasTabCapacity(state: BrowserState, reservedTabs = 0): boolean {
  return (
    openTabCount(state) + reservedTabs < MAX_TOTAL_TABS &&
    workingTabCount(state) + reservedTabs < MAX_TABS
  );
}

export function reportTabLimit(state: BrowserState): void {
  if (openTabCount(state) >= MAX_TOTAL_TABS)
    reportSelfLimitHit({
      limit: "browser_total_tabs",
      kind: "concurrency",
      value: MAX_TOTAL_TABS,
      where: "desktop/EmbeddedBrowser/hasTabCapacity",
    });
  if (workingTabCount(state) >= MAX_TABS)
    reportSelfLimitHit({
      limit: "browser_working_tabs",
      kind: "concurrency",
      value: MAX_TABS,
      where: "desktop/EmbeddedBrowser/hasTabCapacity",
    });
}
