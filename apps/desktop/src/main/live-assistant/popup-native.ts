import type { LiveAssistantSettings } from "@nestor/contracts";
import { BrowserWindow, type Rectangle } from "electron";
import path from "node:path";

const POPUP_ROUTE = "/live-assistant/popup";
export function load(
  window: BrowserWindow,
  currentDir: string,
  pinned: boolean,
): void {
  const rendererUrl = process.env.ELECTRON_RENDERER_URL;
  const hash = pinned ? POPUP_ROUTE + "/pinned" : POPUP_ROUTE;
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

export function createWindow(
  currentDir: string,
  bounds: Rectangle,
  pinned: boolean,
): BrowserWindow {
  const window = new BrowserWindow({
    ...bounds,
    title: pinned ? "Pinned reference" : "Live answers",
    minWidth: pinned ? 260 : 320,
    minHeight: pinned ? 150 : 280,
    show: false,
    frame: false,
    resizable: true,
    fullscreenable: false,
    skipTaskbar: true,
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
