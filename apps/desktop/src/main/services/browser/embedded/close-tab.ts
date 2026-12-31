import type { BrowserState } from "./state";
import { emit } from "./published-state";
import { flushPreparedFormsForTab } from "./prepared-form-saves";
import { layout } from "./page-placement";
import { closePage } from "./close-page";
import { setPresentation } from "./presentation";
import { takeTabByPerson } from "./person-input";
import { close } from "./closing";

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
