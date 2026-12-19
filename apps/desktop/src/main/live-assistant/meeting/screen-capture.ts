import type { LiveImageInput } from "@nestor/contracts";
import { BrowserWindow, desktopCapturer, screen, type Display } from "electron";
import { setTimeout as delay } from "node:timers/promises";
import type { PopupWindow } from "../popup/popup-window";
import { isWorkspace } from "../event-broadcast";

const MAX_EDGE = 1920;

async function readDisplay(display: Display): Promise<LiveImageInput> {
  const scale = Math.min(
    display.scaleFactor,
    MAX_EDGE / Math.max(display.size.width, display.size.height),
  );
  const sources = await desktopCapturer.getSources({
    types: ["screen"],
    thumbnailSize: {
      width: Math.round(display.size.width * scale),
      height: Math.round(display.size.height * scale),
    },
  });
  const source = sources.find(
    (entry) => entry.display_id === String(display.id),
  );
  if (!source || source.thumbnail.isEmpty())
    throw new Error(
      "Couldn’t capture the selected display. Check Screen Recording permission.",
    );
  return {
    name: `screen-${new Date().toISOString().slice(11, 19)}.jpg`,
    mimeType: "image/jpeg",
    bytes: new Uint8Array(source.thumbnail.toJPEG(85)),
  };
}

function visible(window: BrowserWindow) {
  return !window.isDestroyed() && window.isVisible() && !window.isMinimized();
}

function checkHidden() {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!visible(window)) continue;
    const { webContents } = window;
    if (
      isWorkspace(webContents) ||
      URL.parse(webContents.getURL())?.hash.startsWith("#/live-assistant/popup")
    )
      throw new Error(
        "Live Assistant was still visible. No screenshot was sent.",
      );
  }
}

function restoreWorkspace(window: BrowserWindow) {
  if (!window.isDestroyed() && !window.isMinimized() && !window.isVisible())
    window.showInactive();
}

/** Hide the actual windows even on systems where content protection is ignored. */
export async function captureScreen(
  popup: Pick<PopupWindow, "hidden" | "suspendForCapture">,
): Promise<LiveImageInput> {
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const focused = BrowserWindow.getFocusedWindow();
  const workspaces = BrowserWindow.getAllWindows().filter(
    (window) => visible(window) && isWorkspace(window.webContents),
  );
  const restore = popup.suspendForCapture();
  try {
    for (const window of workspaces) window.hide();
    // Let the desktop compositor present the unobstructed display.
    await delay(100);
    checkHidden();
    const image = await readDisplay(display);
    checkHidden();
    return image;
  } finally {
    try {
      for (const window of workspaces) restoreWorkspace(window);
    } finally {
      restore();
    }
    if (
      focused &&
      visible(focused) &&
      !BrowserWindow.getFocusedWindow() &&
      !popup.hidden()
    )
      focused.focus();
  }
}
