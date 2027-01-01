import { ipcMain } from "electron";
import type { BrowserPasswordFieldTarget } from "@nestor/contracts";
import { BrowserPasswords } from "../passwords/browser-passwords";
import type { BrowserState } from "./embedded-browser-state";
import { emit } from "./window/published-state";
import { requestAttention } from "./window/attention";

export function passwords(state: BrowserState): BrowserPasswords {
  if (!state.passwordManager) {
    state.passwordManager = new BrowserPasswords({
      pages: () => [...state.pageMap.values()],
      changed: () => emit(state),
      chooseAccount: (tabId) =>
        requestAttention(
          state,
          {
            kind: "sign_in",
            title: "Choose a saved login",
            detail:
              "More than one account is saved for this site. Open Saved passwords in the browser toolbar and choose Fill for the account you want.",
          },
          tabId,
        ),
    });
    state.passwordManager.attach(ipcMain);
  }
  return state.passwordManager;
}

/** Explicit browser/workspace reset also removes the encrypted saved accounts. */
export function clearSavedPasswords(state: BrowserState): void {
  passwords(state).clear();
}

/** Main-only: settings and exact form/origin binding are checked on each use. */
export function prepareAgentCredentials(
  state: BrowserState,
  tabId: string,
): Promise<boolean> {
  return passwords(state).prepareAgentCredentials(tabId);
}

export function listAgentCredentials(state: BrowserState, tabId: string) {
  return passwords(state).list(tabId);
}

export function listAccountDrafts(state: BrowserState, tabId: string) {
  return passwords(state).listAccountDrafts(tabId);
}

export function fillAccountDraft(
  state: BrowserState,
  tabId: string,
  credentialId: string,
  target: BrowserPasswordFieldTarget,
) {
  return passwords(state).fillAccountDraft(tabId, credentialId, target);
}

export function fillAgentCredential(
  state: BrowserState,
  tabId: string,
  credentialId: string,
  target: BrowserPasswordFieldTarget,
): Promise<boolean> {
  return passwords(state).autofill(tabId, credentialId, true, target);
}

export function generateAccountCredential(
  state: BrowserState,
  tabId: string,
  username: string,
  targets: BrowserPasswordFieldTarget[],
) {
  return passwords(state).generateAccountCredential(tabId, username, targets);
}

export function resolveAccountCredential(
  state: BrowserState,
  tabId: string,
  input: Parameters<BrowserPasswords["resolveAccountCredential"]>[1],
) {
  return passwords(state).resolveAccountCredential(tabId, input);
}
