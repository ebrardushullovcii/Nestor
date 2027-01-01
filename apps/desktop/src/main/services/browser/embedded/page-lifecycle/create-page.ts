import type { DeferredPagePhases } from "../automation/automation-page-stagger";
import { randomUUID } from "node:crypto";
import {
  WebContentsView,
  type BrowserWindowConstructorOptions,
} from "electron";
import {
  isBrowserNavigationAllowed,
  normalizeBrowserNavigation,
} from "./browser-navigation";
import type { BrowserState } from "../embedded-browser-state";
import { type BrowserPage } from "../embedded-browser-state";
import { scheduleCoalescedEmit, emit } from "../window/published-state";
import { clearIdleAutomationCloseTimer } from "../automation/idle-close";
import { parkedFlowTabs } from "../tab-management/tab-facts";
import { hasTabCapacity, reportTabLimit } from "../tab-management/tab-counts";
import { getSession } from "../session";
import {
  syncTabLifecycle,
  noteAutomationCommand,
} from "../tab-management/tab-sleep";
import { schedulePreparedFormSyncForTab } from "../application-forms/prepared-form-saves";
import {
  isBackstageOnlyState,
  placeBackgroundPage,
  layout,
} from "../window/page-placement";
import { closePage } from "./close-page";
import { observePageSends } from "../application-forms/page-send-watch";
import { watchPageNavigation } from "./page-navigation-watch";
import { watchPersonInput } from "./page-input-watch";
import { forgetPage } from "./forget-page";

interface CreatePageOptions {
  openerId?: string;
  popupOptions?: BrowserWindowConstructorOptions;
  beforeAnnounce?: (id: string) => void;
  fixedId?: string;
  selectOnCreate?: boolean;
  /** Filled in instead of announcing and loading the page at once. */
  deferred?: {
    destination?: string;
    announce?: () => void;
    finish?: () => void;
  };
}

export function createPage(
  state: BrowserState,
  url: string,
  {
    openerId,
    popupOptions,
    beforeAnnounce,
    fixedId,
    selectOnCreate = true,
    deferred,
  }: CreatePageOptions = {},
): BrowserPage {
  if (state.closing)
    throw new Error(
      "The browser is closing. Open it again when it has finished.",
    );
  if (!state.window || state.window.isDestroyed())
    throw new Error("The app window is not available.");
  if (!hasTabCapacity(state)) {
    reportTabLimit(state);
    throw new Error("The browser is full. Close an unused tab to continue.");
  }
  clearIdleAutomationCloseTimer(state);
  const destination = normalizeBrowserNavigation(url);
  const view = new WebContentsView({
    ...popupOptions,
    webPreferences: {
      ...popupOptions?.webPreferences,
      session: getSession(state),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      backgroundThrottling: true,
      spellcheck: true,
      // A job page's alert, confirm or prompt never opens a Windows box;
      // what it said is shown in the app's own banner below.
      disableDialogs: true,
      navigateOnDragDrop: false,
    },
  });
  const page: BrowserPage = {
    id: fixedId && !state.pageMap.has(fixedId) ? fixedId : randomUUID(),
    contents: view.webContents,
    view,
    createdAt: Date.now(),
    host: null,
    ...(openerId ? { openerId } : {}),
  };
  state.pageMap.set(page.id, page);
  // Let navigation and CDP initialization finish before freezing a new
  // about:blank target; freezing it here can strand context.newPage().
  void noteAutomationCommand(state, page.id, false);
  beforeAnnounce?.(page.id);
  state.closed = false;
  const selected = state.activeTabId
    ? state.pageMap.get(state.activeTabId)
    : undefined;
  const replacesPlaceholder =
    selected?.id === state.automationPlaceholderTabId &&
    (selected.contents.getURL() === "about:blank" ||
      selected.contents.getURL() === "") &&
    !state.heldTabs.has(selected.id) &&
    !state.parkedTabs.has(selected.id) &&
    !state.personTabs.has(selected.id) &&
    ![...state.operationClaims.values()].some((claim) =>
      claim.tabs.has(selected.id),
    );
  // Show the first useful page, then keep the person's selected tab stable
  // while other application pages open in the background.
  if (selectOnCreate || !state.activeTabId || replacesPlaceholder)
    state.activeTabId = page.id;
  const update = () => {
    if (!page.contents.isDestroyed()) {
      syncTabLifecycle(state, page);
      if (state.presentation === "minimized" || page.id !== state.activeTabId) {
        scheduleCoalescedEmit(state);
      } else {
        emit(state);
      }
    }
  };
  page.contents.on("did-start-loading", update);
  page.contents.on("did-stop-loading", () => {
    update();
    schedulePreparedFormSyncForTab(state, page.id);
  });
  observePageSends(state, page);
  watchPageNavigation(state, page, update);
  watchPersonInput(state, page);
  // Return a WebContentsView directly: popups remain in this window and session.
  // No app-level CDP auto-attach pauses Electron's synchronous createWindow path.
  page.contents.setWindowOpenHandler((details) => {
    if (
      !state.closing &&
      isBrowserNavigationAllowed(details.url) &&
      !hasTabCapacity(state)
    )
      reportTabLimit(state);
    if (
      !isBrowserNavigationAllowed(details.url) ||
      !hasTabCapacity(state) ||
      state.closing
    )
      return { action: "deny" };
    return {
      action: "allow",
      createWindow: (options) => {
        const popup = createPage(state, "about:blank", {
          openerId: page.id,
          popupOptions: options,
        });
        // A sign-in popup may open after the discovery run has returned.
        if (parkedFlowTabs(state).has(popup.id))
          state.finishedTabs.add(popup.id);
        for (const claim of state.operationClaims.values())
          if (claim.tabs.has(page.id)) claim.tabs.add(popup.id);
        for (const tabs of state.ownedTabs.values())
          if (tabs.has(page.id)) tabs.add(popup.id);
        return popup.contents;
      },
    };
  });
  page.contents.once("destroyed", () => forgetPage(state, page));
  if (isBackstageOnlyState(state) || page.id !== state.activeTabId) {
    placeBackgroundPage(state, page);
  } else {
    layout(state);
  }
  const announce = () => {
    if (page.contents.isDestroyed()) return;
    for (const listener of state.pageListeners) listener(page);
  };
  const finish = () => {
    if (page.contents.isDestroyed()) return;
    if (replacesPlaceholder && selected) {
      state.automationPlaceholderTabId = null;
      closePage(state, selected.id, { scheduleIdleClose: false });
    }
    if (state.presentation === "minimized" || page.id !== state.activeTabId) {
      scheduleCoalescedEmit(state);
    } else {
      emit(state);
    }
    if (!openerId) {
      void page.contents.loadURL(destination).catch(() => undefined);
    }
  };
  if (deferred) {
    deferred.destination = destination;
    deferred.announce = announce;
    deferred.finish = finish;
    return page;
  }
  // Attaching Debugger inside Electron's synchronous popup factory deadlocks
  // the opener. Wait until createWindow has returned before attaching a popup.
  if (openerId) setImmediate(announce);
  else announce();
  finish();
  return page;
}

/**
 * Serialize and stagger backstage automation tab creation across event-loop
 * turns so concurrent Search/Apply startup never piles multiple
 * WebContentsView allocations, addChildView calls, initial loads, and CDP
 * attachments into one blocking main-process tick. User-initiated tabs call
 * `createPage()` directly and stay instant.
 */
export function createAutomationPage(
  state: BrowserState,
  url: string,
  generation: number,
): Promise<BrowserPage> {
  const ensureOpen = () => {
    if (state.closing)
      throw new Error(
        "The browser is closing. Open it again when it has finished.",
      );
    if (generation !== state.connectionGeneration)
      throw new Error("Browser activity was stopped while opening a page.");
  };
  return state.automationPageStagger.enqueue({
    ensureOpen,
    isStillValid: (page) =>
      !state.closing &&
      generation === state.connectionGeneration &&
      !page.contents.isDestroyed(),
    create: (deferred: DeferredPagePhases) =>
      createPage(state, url, { selectOnCreate: false, deferred }),
    cleanupOnAbort: (page) => {
      if (!page.contents.isDestroyed()) {
        closePage(state, page.id, { scheduleIdleClose: false });
      }
    },
  });
}
