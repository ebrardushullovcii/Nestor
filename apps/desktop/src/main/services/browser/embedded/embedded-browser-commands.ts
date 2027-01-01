import { shell } from "electron";
import {
  resolveBrowserAddress,
  type DesktopBrowserState,
  type DesktopBrowserCommand,
} from "@nestor/contracts";
import {
  browserDisplayUrl,
  isSameBrowserNavigation,
  normalizeBrowserNavigation,
} from "./page-lifecycle/browser-navigation";
import type { BrowserState } from "./embedded-browser-state";
import { isPausedForPerson, getState, emit } from "./window/published-state";
import {
  clearIdleAutomationCloseTimer,
  scheduleIdleAutomationClose,
} from "./automation/idle-close";
import { hasRetainedPages } from "./tab-management/tab-facts";
import { closeTabForAutomation } from "./tab-management/tab-handover";
import { requestAttention } from "./window/attention";
import {
  ownersForTab,
  clearPreparedFormSyncTimer,
  flushPreparedFormsForTab,
} from "./application-forms/prepared-form-saves";
import { layout, focusApp } from "./window/page-placement";
import { selectPage, closeIdleFinishedTabs } from "./page-lifecycle/close-page";
import { setPresentation } from "./window/presentation";
import { takeTabByPerson } from "./window/person-input";
import { clearPersonPause } from "./automation/pausing";
import { close } from "./page-lifecycle/closing";
import { closeTab } from "./tab-management/close-tab";
import { createPage } from "./page-lifecycle/create-page";

function closeFinishedTabs(state: BrowserState): void {
  const closed = closeIdleFinishedTabs(state, { keepActive: false });
  if (closed === 0)
    requestAttention(state, {
      kind: "error",
      title: "No finished tabs to close",
      detail:
        "The open tabs are still in use or belong to you. Close a tab you no longer need to free space.",
    });
}

export async function command(
  state: BrowserState,
  command: DesktopBrowserCommand,
): Promise<DesktopBrowserState> {
  if (command.type === "close") {
    await close(state, "requested");
    return getState(state);
  }
  if (state.closing) return getState(state);
  if (command.type === "open_in_browser") {
    const page = state.activeTabId
      ? state.pageMap.get(state.activeTabId)
      : undefined;
    if (page && !page.contents.isDestroyed()) {
      // Export only the address already shown to the person, never OAuth
      // query/fragment tokens, cookies, or a prepared form's answers.
      const url = browserDisplayUrl(page.contents.getURL());
      if (url && url !== "about:blank") {
        takeTabByPerson(state, page.id, true);
        await shell.openExternal(normalizeBrowserNavigation(url));
      }
    }
    return getState(state);
  }
  if (command.type === "open") {
    clearIdleAutomationCloseTimer(state);
    state.closed = false;
    setPresentation(state, "peek");
    if (command.url) {
      const requestedUrl = command.url;
      const existingPage = [...state.pageMap.values()].find(
        (page) =>
          !page.contents.isDestroyed() &&
          isSameBrowserNavigation(page.contents.getURL(), requestedUrl),
      );
      if (existingPage) selectPage(state, existingPage.id);
      else createPage(state, requestedUrl);
    }
    clearIdleAutomationCloseTimer(state);
  } else if (command.type === "minimize") {
    if (state.activeTabId)
      void flushPreparedFormsForTab(state, state.activeTabId);
    setPresentation(state, "minimized");
    if (
      state.releasePending &&
      state.operations.size === 0 &&
      !isPausedForPerson(state) &&
      !hasRetainedPages(state)
    ) {
      layout(state);
      await close(state, "idle");
      return getState(state);
    }
    scheduleIdleAutomationClose(state);
  } else if (command.type === "expand") {
    clearIdleAutomationCloseTimer(state);
    setPresentation(state, command.expanded ? "expanded" : "peek");
  } else if (command.type === "take_control") {
    clearIdleAutomationCloseTimer(state);
    if (state.activeTabId) takeTabByPerson(state, state.activeTabId, true);
  } else if (command.type === "resume") {
    await state.handoverPromise;
    await state.closePromise;
    await state.activityHooks?.resume();
    // A task-specific check transfers its own page when the worker claims
    // it. Leave the other forms (and their native input records) alone.
    if (command.preserveHeldTabs) {
      clearPersonPause(state);
      return getState(state);
    }
    const handedBack = [...state.heldTabs.entries()];
    state.heldTabs.clear();
    for (const [tabId] of handedBack) {
      for (const owner of ownersForTab(state, tabId))
        clearPreparedFormSyncTimer(state, owner);
      const page = state.pageMap.get(tabId);
      await closeTabForAutomation(state, tabId);
      if (page && state.bridge) await state.bridge.reclaimPage(page);
    }
    state.closedByPerson = false;
    state.attention = null;
    state.attentionTabId = null;
    for (const [tabId, attention] of state.parkedTabs)
      if (!attention?.handoff) state.parkedTabs.set(tabId, null);
    for (const [tabId, attention] of [...state.tabAttentions])
      if (!attention.handoff) state.tabAttentions.delete(tabId);
    focusApp(state);
    const owners = handedBack.flatMap(([, tabOwners]) => tabOwners);
    if (owners.length > 0 && state.activityHooks?.handback)
      void state.activityHooks.handback(owners).catch(() => undefined);
    scheduleIdleAutomationClose(state);
  } else if (command.type === "select_tab") {
    clearIdleAutomationCloseTimer(state);
    selectPage(state, command.tabId);
  } else if (command.type === "close_finished_tabs") closeFinishedTabs(state);
  else if (command.type === "new_tab") openPersonTab(state, "about:blank");
  else if (command.type === "close_tab") {
    await closeTab(state, command.tabId);
  } else {
    clearIdleAutomationCloseTimer(state);
    if (state.activeTabId) takeTabByPerson(state, state.activeTabId, false);
    const page = state.activeTabId
      ? state.pageMap.get(state.activeTabId)
      : undefined;
    if (state.attentionTabId === state.activeTabId) {
      state.attention = null;
      state.attentionTabId = null;
    }
    if (
      state.activeTabId &&
      state.tabAttentions.has(state.activeTabId) &&
      !state.tabAttentions.get(state.activeTabId)?.handoff
    )
      state.tabAttentions.delete(state.activeTabId);
    if (command.type === "navigate") {
      // Typed input follows browser rules: an address opens, anything else
      // becomes a search. Agent and app navigation ("open") stays strict.
      const url = normalizeBrowserNavigation(
        resolveBrowserAddress(command.url)?.url ?? command.url,
      );
      if (!page) openPersonTab(state, url);
      else void page.contents.loadURL(url).catch(() => undefined);
    }
    if (page && !page.contents.isDestroyed()) {
      if (
        command.type === "back" &&
        page.contents.navigationHistory.canGoBack()
      )
        page.contents.navigationHistory.goBack();
      if (
        command.type === "forward" &&
        page.contents.navigationHistory.canGoForward()
      )
        page.contents.navigationHistory.goForward();
      if (command.type === "reload") page.contents.reload();
      if (command.type === "retry_verification") {
        const url = normalizeBrowserNavigation(page.contents.getURL());
        if (url !== "about:blank") {
          // Start a fresh GET rather than replaying a previous form POST,
          // preserving the session's clean Chrome identity instead of
          // reverting to Electron's raw user-agent.
          void page.contents.loadURL(url).catch(() => undefined);
        }
      }
      if (command.type === "stop") page.contents.stop();
    }
  }
  layout(state);
  emit(state);
  return getState(state);
}

/** A tab the person opens is theirs: no run reuses, navigates or closes it. */
function openPersonTab(state: BrowserState, url: string): void {
  clearIdleAutomationCloseTimer(state);
  const page = createPage(state, url, {
    beforeAnnounce: (id) => state.personTabs.add(id),
  });
  state.bridge?.releasePage(page.id);
}
