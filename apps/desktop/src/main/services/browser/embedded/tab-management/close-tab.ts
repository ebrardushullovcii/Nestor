import type { BrowserState } from "../embedded-browser-state";
import { emit } from "../window/published-state";
import { flushPreparedFormsForTab } from "../application-forms/prepared-form-saves";
import { layout } from "../window/page-placement";
import { closePage } from "../page-lifecycle/close-page";
import { setPresentation } from "../window/presentation";
import { takeTabByPerson } from "../window/person-input";
import { close } from "../page-lifecycle/closing";

/** Closes a tab the person no longer wants, and the panel with the last one. */
export async function closeTab(
  state: BrowserState,
  tabId: string,
): Promise<void> {
  await flushPreparedFormsForTab(state, tabId);
  // The closed page leaves pageMap only when Electron destroys it, after
  // this returns; decide from the other tabs, so closing the last one
  // hides the panel instead of leaving the empty browser over the app.
  const othersOpen = [...state.pageMap.values()].some(
    (page) =>
      page.id !== tabId &&
      !state.closingTabs.has(page.id) &&
      !page.contents.isDestroyed(),
  );
  takeTabByPerson(state, tabId, false, true);
  closePage(state, tabId);
  if (!othersOpen) {
    setPresentation(state, "minimized");
    await close(state, "idle");
  }
}

/** The same, from the keyboard while the page has the focus. */
export async function closeTabFromKey(
  state: BrowserState,
  tabId: string,
): Promise<void> {
  if (state.closing) return;
  await closeTab(state, tabId);
  layout(state);
  emit(state);
}
