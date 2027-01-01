import type { BrowserState } from "../embedded-browser-state";

/**
 * Opens a prepare-only guard a run left in a page. Runs in the page's own
 * world; a page without the guard is untouched.
 */
export const OPEN_PREPARE_ONLY_GUARD_FOR_PERSON = `(() => {
  const state = window.__nestorPrepareOnlyMutationGuardV1;
  if (state) state.finalActionAllowed = true;
})();`;

/**
 * The person stepped into one tab. Exactly the runs working there stop,
 * the tab stays open and is taken away from automation until it is handed
 * back, and every other run keeps its tabs and its connection.
 */
/**
 * A tab handed to the person is theirs to finish: the prepare-only guard a
 * run left in the page must not cancel their own "Save and continue" or
 * send (ADR 0024, ADR 0033). The run is detached from the tab, so the guard
 * is opened here, in every frame (an embedded ATS form has its own).
 */
export function openTabForPerson(state: BrowserState, tabId: string): void {
  const page = state.pageMap.get(tabId);
  if (!page || page.contents.isDestroyed()) return;
  for (const frame of page.contents.mainFrame.framesInSubtree) {
    void frame
      .executeJavaScript(OPEN_PREPARE_ONLY_GUARD_FOR_PERSON)
      .catch(() => undefined);
  }
}

export async function closeTabForAutomation(
  state: BrowserState,
  tabId: string,
  preserveSendEvidence = false,
): Promise<void> {
  const page = state.pageMap.get(tabId);
  if (!page || page.contents.isDestroyed()) return;
  await Promise.all(
    page.contents.mainFrame.framesInSubtree.map((frame) =>
      frame
        .executeJavaScript(
          `(() => {
              const state = window.__nestorPrepareOnlyMutationGuardV1;
              if (state) {
                state.finalActionAllowed = false;
                state.authorizedFormActionWindow = null;
              }
            })()`,
        )
        .catch(() => undefined),
    ),
  );
  // Keep native input attribution until the guard has actually closed.
  // A press arriving during getOpenBrowser or this await must survive.
  if (preserveSendEvidence) return;
  state.personInputTabs.delete(tabId);
  state.personInputAt.delete(tabId);
  state.personSendPressedAt.delete(tabId);
  state.personSendContext.delete(tabId);
}
