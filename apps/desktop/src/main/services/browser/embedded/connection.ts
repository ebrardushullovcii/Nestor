import type { Browser } from "playwright";
import { BrowserCdpBridge } from "../cdp-bridge/browser-cdp-bridge";
import type { BrowserState } from "./embedded-browser-state";
import {
  clearIdleAutomationCloseTimer,
  scheduleIdleAutomationClose,
} from "./automation/idle-close";
import { parkedFlowTabs } from "./tab-management/tab-facts";
import { disconnectAutomation } from "./automation/stop-automation";
import { getSession } from "./session";
import { noteAutomationCommandFast } from "./tab-management/tab-sleep";
import {
  selectPage,
  closePageForAutomation,
} from "./page-lifecycle/close-page";
import { automationRefused } from "./automation/pausing";
import { createPage, createAutomationPage } from "./page-lifecycle/create-page";

export async function getOpenBrowser(
  state: BrowserState,
): Promise<Browser | null> {
  if (state.pageMap.size === 0 || state.closing) return null;
  return connectInternal(state, true);
}

export async function connect(state: BrowserState): Promise<Browser> {
  clearIdleAutomationCloseTimer(state);
  while (state.closePromise && !state.activityPaused && !state.closedByPerson)
    await state.closePromise;
  return connectInternal(state, false);
}

/**
 * Ensures any in-flight close settles and the embedded browser's CDP bridge
 * and default browsing context are ready before startup auto-resume claims
 * an application.
 */
export async function waitUntilReady(state: BrowserState): Promise<void> {
  clearIdleAutomationCloseTimer(state);
  while (state.closePromise && !state.activityPaused && !state.closedByPerson)
    await state.closePromise;
  const browser = await connectInternal(state, false);
  if (!browser.isConnected() || browser.contexts().length === 0) {
    throw new Error("The embedded browser is not ready for automation yet.");
  }
  if (state.operations.size === 0) scheduleIdleAutomationClose(state);
}

async function connectInternal(
  state: BrowserState,
  observationOnly: boolean,
): Promise<Browser> {
  if (!observationOnly) clearIdleAutomationCloseTimer(state);
  if ((!observationOnly && automationRefused(state)) || state.closing)
    throw new Error(
      "Browser activity is paused. Resume it from the browser toolbar.",
    );
  if (state.connection) return state.connection;
  const generation = state.connectionGeneration;
  const creation = (async () => {
    if (state.pageMap.size === 0) {
      state.automationPlaceholderTabId = createPage(state, "about:blank").id;
      state.automationPageStagger.noteCreated();
    }
    const bridge = new BrowserCdpBridge({
      // Tabs the person holds and parked tabs stay out of automation.
      pages: () => {
        const parked = parkedFlowTabs(state);
        return [...state.pageMap.values()].filter(
          (page) =>
            state.lentTabs.has(page.id) ||
            (!state.heldTabs.has(page.id) &&
              !parked.has(page.id) &&
              !state.personTabs.has(page.id)),
        );
      },
      createPage: (url) => createAutomationPage(state, url, generation),
      closePage: (id) => closePageForAutomation(state, id),
      selectPage: (id) => selectPage(state, id),
      onPageCreated: (listener) => {
        state.pageListeners.add(listener);
        return () => state.pageListeners.delete(listener);
      },
      userAgent: () => getSession(state).getUserAgent(),
      emulateFocus: (pageId) =>
        Boolean(
          pageId &&
          (state.focusedAutomationCommands.has(pageId) ||
            state.focusEmulationDesired.get(pageId)),
        ) && !automationRefused(state),
      onAutomationInput: (pageId, input) => {
        if (input?.pointerDown) state.agentPresses.notePress(pageId);
        if (input?.keyDown) state.agentPresses.noteKey(pageId, input.keyDown);
      },
      onAutomationCommand: (pageId, active, needsFocus) =>
        noteAutomationCommandFast(state, pageId, active, needsFocus, true),
    });
    state.bridge = bridge;
    const transport = await bridge.start();
    // Playwright loads here, on the first automation, not with the app.
    const { chromium } = await import("playwright");
    const browser = await chromium.connectOverCDP(transport.endpoint, {
      headers: transport.headers,
      noDefaults: true,
      timeout: 15_000,
    });
    if (
      generation !== state.connectionGeneration ||
      (!observationOnly && automationRefused(state)) ||
      state.closing
    ) {
      bridge.close();
      throw new Error("Browser activity was stopped while connecting.");
    }
    browser.once("disconnected", () => {
      if (state.bridge === bridge) disconnectAutomation(state);
    });
    return browser;
  })();
  state.connection = creation;
  void creation.catch(() => {
    if (state.connection === creation) disconnectAutomation(state);
    if (state.operations.size === 0) scheduleIdleAutomationClose(state);
  });
  return creation;
}
