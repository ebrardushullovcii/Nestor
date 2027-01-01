import { isVerificationMailboxUrl } from "@nestor/core/run-trace";
import { BaseWindow, screen, type WebContents } from "electron";
import type { DesktopBrowserSnapshot } from "@nestor/contracts";

import type { BrowserState } from "../embedded-browser-state";
import { type BrowserPage } from "../embedded-browser-state";
import {
  syncTabLifecycle,
  noteAutomationCommand,
} from "../tab-management/tab-sleep";
import { readVisibleVerificationInputs } from "@nestor/browser-runtime/apply-page";
import { isVerificationCodeControl } from "@nestor/contracts";

/**
 * Automation pages must not pull the app to the front. On macOS almost
 * anything Chromium does to a page inside the app window can activate the
 * app when that window is not focused: a navigation committing, a popup,
 * a full-page screenshot, emulated focus. Every one of them switched the
 * user out of whatever full-screen app they were in. A hidden
 * non-activating panel window is immune to all of them, so whenever the app
 * window is not focused the pages live there. Background tabs also live
 * there so the main window only hosts the displayed page.
 */
function getBackstage(
  state: BrowserState,
  { width, height }: ViewRect,
): BaseWindow {
  if (!state.backstage || state.backstage.isDestroyed()) {
    state.backstage = new BaseWindow({
      show: false,
      ...(process.platform === "darwin"
        ? { type: "panel" }
        : { skipTaskbar: true }),
      focusable: false,
      width,
      height,
    });
  }
  const [currentWidth, currentHeight] = state.backstage.getContentSize();
  if (width !== currentWidth || height !== currentHeight)
    state.backstage.setContentSize(width, height);
  return state.backstage;
}

function placePage(
  state: BrowserState,
  page: BrowserPage,
  host: BaseWindow,
  bounds: ViewRect,
  visible: boolean,
): void {
  if (
    state.closingTabs.has(page.id) ||
    host.isDestroyed() ||
    page.contents.isDestroyed()
  ) {
    return;
  }
  const moving = page.host !== host;
  const boundsChanged =
    !page.lastBounds ||
    page.lastBounds.x !== bounds.x ||
    page.lastBounds.y !== bounds.y ||
    page.lastBounds.width !== bounds.width ||
    page.lastBounds.height !== bounds.height;
  const visibilityChanged = page.lastVisible !== visible;
  if (!moving && !boundsChanged && !visibilityChanged) return;
  if (moving || (!visible && visibilityChanged)) {
    try {
      page.view.setVisible(false);
    } catch {
      /* Native view may already be torn down. */
    }
    page.lastVisible = false;
  }
  if (moving && page.host) {
    const previousHost = page.host;
    page.host = null;
    if (!previousHost.isDestroyed()) {
      try {
        previousHost.contentView.removeChildView(page.view);
      } catch {
        /* Native view or host may already be torn down. */
      }
    }
  }
  if (
    state.closingTabs.has(page.id) ||
    host.isDestroyed() ||
    page.contents.isDestroyed()
  ) {
    return;
  }
  if (moving || boundsChanged) {
    try {
      page.view.setBounds(bounds);
      page.lastBounds = { ...bounds };
    } catch {
      page.host = null;
      page.lastVisible = false;
      return;
    }
  }
  if (moving) {
    try {
      host.contentView.addChildView(page.view);
      page.host = host;
    } catch {
      page.host = null;
      page.lastVisible = false;
      if (page.contents.isDestroyed()) {
        state.closingTabs.add(page.id);
      }
      return;
    }
  }
  if (visible && host === state.window && !page.borderRadiusApplied) {
    try {
      page.view.setBorderRadius?.(12);
      page.borderRadiusApplied = true;
    } catch {
      /* Ignore if native view was torn down mid-layout. */
    }
  }
  if (visible && page.lastVisible !== true) {
    try {
      page.view.setVisible(true);
      page.lastVisible = true;
    } catch {
      page.lastVisible = false;
    }
  }
}

export function isBackstageOnlyState(state: BrowserState): boolean {
  return (
    state.closed ||
    state.closing ||
    state.presentation === "minimized" ||
    !state.viewport?.visible
  );
}

/**
 * Place a single background/backstage page without walking unrelated tabs or
 * querying the main window when the drawer is minimized or the active visible
 * tab did not change.
 */
export function placeBackgroundPage(
  state: BrowserState,
  page: BrowserPage,
): void {
  const window = state.window;
  if (
    !window ||
    window.isDestroyed() ||
    state.closingTabs.has(page.id) ||
    page.contents.isDestroyed()
  )
    return;
  const useBackstage =
    process.platform === "darwin" || process.platform === "win32";
  const { width, height } = state.lastUsableViewport;
  const backgroundBounds = { x: 0, y: 0, width, height };
  const host = useBackstage ? getBackstage(state, backgroundBounds) : window;
  placePage(state, page, host, backgroundBounds, useBackstage);
  syncTabLifecycle(state, page);
}

export function ownsRenderer(state: BrowserState, id: number): boolean {
  return (
    !!state.window &&
    !state.window.isDestroyed() &&
    state.window.webContents.id === id
  );
}

/**
 * A still of the active page for the renderer to show while its own chrome
 * (a menu, the import picker) needs to sit where the native view paints.
 */
export async function captureActivePage(
  state: BrowserState,
): Promise<DesktopBrowserSnapshot> {
  const page = state.activeTabId
    ? state.pageMap.get(state.activeTabId)
    : undefined;
  if (
    !page ||
    page.contents.isDestroyed() ||
    page.contents.getURL() === "about:blank" ||
    isVerificationMailboxUrl(page.contents.getURL()) ||
    !state.viewport?.visible
  )
    return { dataUrl: null };
  try {
    await noteAutomationCommand(state, page.id, true, false);
    const url = page.contents.getURL();
    if (await snapshotIsPrivate(page.contents)) return { dataUrl: null };
    const image = await page.contents.capturePage();
    if (
      image.isEmpty() ||
      (await snapshotIsPrivate(page.contents)) ||
      page.contents.getURL() !== url ||
      state.activeTabId !== page.id
    )
      return { dataUrl: null };
    return {
      dataUrl: `data:image/jpeg;base64,${image.toJPEG(82).toString("base64")}`,
    };
  } catch {
    return { dataUrl: null };
  } finally {
    await noteAutomationCommand(state, page.id, false, false);
    syncTabLifecycle(state, page);
  }
}

export function layout(state: BrowserState): void {
  const window = state.window;
  if (!window || window.isDestroyed()) return;
  const [windowWidth = 0, windowHeight = 0] = window.getContentSize();
  const bounds = state.viewport
    ? resolvePanelPageBounds({
        viewport: state.viewport,
        zoom: window.webContents.getZoomFactor(),
        windowWidth,
        windowHeight,
      })
    : null;
  if (bounds && isUsableViewRect(bounds)) state.lastUsableViewport = bounds;
  const isMac = process.platform === "darwin";
  const isWin = process.platform === "win32";
  const useBackstage = isMac || isWin;
  // Keep hidden/background tabs in the non-focusable backstage window on
  // both macOS and Windows so page focus, navigation, or attaching/detaching
  // background Search/Apply WebContentsViews never touches the main HWND
  // (preventing both macOS/Windows foreground-steal when unfocused and
  // Windows WM_CANCELMODE dismissing open native <select> popups while
  // focused). `window.on("focus")` re-runs layout() to restore a visible
  // drawer tab when the user returns to Nestor.
  state.backstageUntilFocus = useBackstage && !window.isFocused();
  const visibleBounds =
    !state.closed &&
    !state.closing &&
    state.viewport?.visible &&
    !state.backstageUntilFocus
      ? bounds
      : null;
  const visiblePage =
    visibleBounds &&
    state.activeTabId &&
    !state.closingTabs.has(state.activeTabId)
      ? state.pageMap.get(state.activeTabId)
      : undefined;
  const { width, height } = state.lastUsableViewport;
  const backgroundBounds = { x: 0, y: 0, width, height };
  let backstage: BaseWindow | undefined;
  for (const page of state.pageMap.values()) {
    if (state.closingTabs.has(page.id) || page.contents.isDestroyed()) continue;
    if (page !== visiblePage) {
      // Keep the existing main-window host elsewhere so background pages
      // retain their capture surface even when their native views are hidden.
      if (useBackstage) backstage ??= getBackstage(state, backgroundBounds);
      placePage(
        state,
        page,
        backstage ?? window,
        backgroundBounds,
        useBackstage,
      );
    }
    syncTabLifecycle(state, page);
  }
  // Hide the previous view before showing the selected one.
  if (
    visiblePage &&
    visibleBounds &&
    !state.closingTabs.has(visiblePage.id) &&
    !visiblePage.contents.isDestroyed()
  )
    placePage(state, visiblePage, window, visibleBounds, true);
}

/** The page is on screen and the pointer is over it. */
export function isPointerOverPage(
  state: BrowserState,
  page: BrowserPage,
): boolean {
  if (
    !state.window ||
    page.host !== state.window ||
    state.window.isDestroyed() ||
    state.presentation === "minimized" ||
    !state.viewport?.visible ||
    state.activeTabId !== page.id ||
    page.contents.isDestroyed() ||
    !page.view.getVisible() ||
    Date.now() - page.createdAt < 1500
  )
    return false;
  const content = state.window.getContentBounds();
  const bounds = page.view.getBounds();
  const cursor = screen.getCursorScreenPoint();
  return (
    cursor.x >= content.x + bounds.x &&
    cursor.x <= content.x + bounds.x + bounds.width &&
    cursor.y >= content.y + bounds.y &&
    cursor.y <= content.y + bounds.y + bounds.height
  );
}

/**
 * When automation starts on a page the user was typing into, move keyboard
 * focus back to the app so their keystrokes stop landing in that page.
 *
 * Only while this window is already the focused window. On macOS and Linux
 * `webContents.focus()` also focuses the owning window, which activates the
 * app: a scheduled source check would pull the user out of whatever
 * full-screen app they were in. When the window is in the background there
 * is nothing to protect, so nothing is done.
 */
export function focusApp(state: BrowserState): void {
  if (
    state.pageMap.size > 0 &&
    state.window &&
    !state.window.isDestroyed() &&
    state.window.isFocused() &&
    [...state.pageMap.values()].some(
      (page) => !page.contents.isDestroyed() && page.contents.isFocused(),
    )
  )
    state.window.webContents.focus();
}

const READ_VERIFICATION_INPUTS = `(${readVisibleVerificationInputs.toString()})()`;

async function snapshotIsPrivate(contents: WebContents) {
  return (
    isVerificationMailboxUrl(contents.getURL()) ||
    (
      await Promise.all(
        contents.mainFrame.framesInSubtree.map(async (frame) => {
          if (isVerificationMailboxUrl(frame.url)) return true;
          const inputs = (await frame.executeJavaScript(
            READ_VERIFICATION_INPUTS,
          )) as ReturnType<typeof readVisibleVerificationInputs>;
          return inputs.some(isVerificationCodeControl);
        }),
      )
    ).some(Boolean)
  );
}

export interface ViewRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Below this a page cannot lay out a form, so the size is not used. */
const MIN_USABLE = 100;

function isUsableViewRect(rect: ViewRect): boolean {
  return rect.width > MIN_USABLE && rect.height > MIN_USABLE;
}

/** Clip the renderer's CSS viewport to the window in native view coordinates. */
function resolvePanelPageBounds(input: {
  viewport: ViewRect;
  zoom: number;
  windowWidth: number;
  windowHeight: number;
}): ViewRect | null {
  const { viewport, zoom, windowWidth, windowHeight } = input;
  const x = Math.max(0, Math.ceil(viewport.x * zoom));
  const y = Math.max(0, Math.ceil(viewport.y * zoom));
  const right = Math.min(
    windowWidth,
    Math.floor((viewport.x + viewport.width) * zoom),
  );
  const bottom = Math.min(
    windowHeight,
    Math.floor((viewport.y + viewport.height) * zoom),
  );
  if (right <= x || bottom <= y) return null;
  return { x, y, width: right - x, height: bottom - y };
}
