import type { LiveAssistantSettings } from "@nestor/contracts";
import { BrowserWindow, type Rectangle } from "electron";
import path from "node:path";

const POPUP_ROUTE = "/live-assistant/popup";
export function load(
  window: BrowserWindow,
  currentDir: string,
  kind: boolean | "toolbar",
): void {
  const pinned = kind === true;
  const rendererUrl = process.env.ELECTRON_RENDERER_URL;
  const hash =
    kind === "toolbar"
      ? POPUP_ROUTE + "/toolbar"
      : pinned
        ? POPUP_ROUTE + "/pinned"
        : POPUP_ROUTE;
  const page = pinned ? "pin.html" : "popup.html";
  const loaded = rendererUrl
    ? window.loadURL(`${new URL(page, rendererUrl).href}#${hash}`)
    : window.loadFile(path.join(currentDir, "../renderer", page), {
        hash,
      });
  void loaded.catch(() => {
    if (!window.isDestroyed()) window.destroy();
  });
}

/**
 * `onTop` popups on macOS are panels: a normal window stays on its own desktop
 * and never appears over a full-screen meeting. Panels can't be turned back
 * into windows, so the setting applies to popups opened after it changes.
 */
export function createWindow(
  currentDir: string,
  bounds: Rectangle,
  { kind, onTop }: { kind: boolean | "toolbar"; onTop: boolean },
): BrowserWindow {
  const pinned = kind === true;
  const toolbar = kind === "toolbar";
  const window = new BrowserWindow({
    ...bounds,
    title: toolbar
      ? "Call controls"
      : pinned
        ? "Pinned reference"
        : "Live answers",
    minWidth: toolbar ? 52 : pinned ? 260 : 320,
    minHeight: toolbar ? 340 : pinned ? 150 : 340,
    show: false,
    frame: false,
    resizable: !toolbar,
    fullscreenable: false,
    skipTaskbar: true,
    ...(onTop && process.platform === "darwin" ? { type: "panel" } : {}),
    webPreferences: {
      preload: path.join(
        currentDir,
        "../preload",
        pinned ? "pin.cjs" : "popup.cjs",
      ),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  window.removeMenu();
  return window;
}

export function rememberBounds(
  window: BrowserWindow,
  onBounds: (bounds: Rectangle) => void,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    if (!timer) return;
    clearTimeout(timer);
    timer = undefined;
    if (!window.isDestroyed()) onBounds(window.getBounds());
  };
  const save = () => {
    clearTimeout(timer);
    timer = setTimeout(flush, 400);
  };
  window.on("move", save);
  window.on("resize", save);
  window.once("closed", () => clearTimeout(timer));
  return flush;
}

export function applyTo(
  window: BrowserWindow,
  settings: LiveAssistantSettings["popup"],
) {
  if (window.isDestroyed()) return;
  window.setAlwaysOnTop(settings.alwaysOnTop, "screen-saver");
  window.setContentProtection(settings.hideFromScreenShare);
}
