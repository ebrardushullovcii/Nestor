import type { LiveAssistantSettings } from "@nestor/contracts";
import { BrowserWindow, type Rectangle, type Size } from "electron";
import path from "node:path";

export type PopupKind = "chat" | "toolbar" | "settings" | "pinned";

/** What tells the four popup windows apart. */
const KINDS: Record<
  PopupKind,
  { title: string; route: string; page: "pin" | "popup"; minimum: Size }
> = {
  chat: {
    title: "Live answers",
    route: "",
    page: "popup",
    minimum: { width: 320, height: 340 },
  },
  toolbar: {
    title: "Call controls",
    route: "/toolbar",
    page: "popup",
    minimum: { width: 52, height: 240 },
  },
  settings: {
    title: "Popup settings",
    route: "/settings",
    page: "popup",
    minimum: { width: 280, height: 240 },
  },
  pinned: {
    title: "Pinned reference",
    route: "/pinned",
    page: "pin",
    minimum: { width: 260, height: 150 },
  },
};
const sizedByHand = (kind: PopupKind) => kind === "chat" || kind === "pinned";

export function load(
  window: BrowserWindow,
  currentDir: string,
  kind: PopupKind,
): void {
  const rendererUrl = process.env.ELECTRON_RENDERER_URL;
  const { route, page } = KINDS[kind];
  const hash = "/live-assistant/popup" + route;
  const file = page + ".html";
  const loaded = rendererUrl
    ? window.loadURL(`${new URL(file, rendererUrl).href}#${hash}`)
    : window.loadFile(path.join(currentDir, "../renderer", file), { hash });
  void loaded.catch(() => {
    if (!window.isDestroyed()) window.destroy();
  });
}

/** Crashing again this soon, it would only crash once more. */
const CRASHED_AGAIN_MS = 10_000;

/**
 * A page that crashes is loaded again in its own window, so it is back in the
 * same place. The controls and the settings only close: the popup has them too.
 */
export function comeBack(
  window: BrowserWindow,
  currentDir: string,
  { kind, gaveUp }: { kind: PopupKind; gaveUp: () => void },
) {
  let crashedAt = 0;
  window.webContents.on("render-process-gone", (_event, { reason }) => {
    if (window.isDestroyed() || reason === "clean-exit") return;
    const before = crashedAt;
    crashedAt = Date.now();
    const again = crashedAt - before < CRASHED_AGAIN_MS;
    if (sizedByHand(kind) && !again) return load(window, currentDir, kind);
    window.destroy();
    if (again) gaveUp();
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
  { kind, onTop }: { kind: PopupKind; onTop: boolean },
): BrowserWindow {
  const { title, page, minimum } = KINDS[kind];
  const window = new BrowserWindow({
    ...bounds,
    title,
    minWidth: minimum.width,
    minHeight: minimum.height,
    show: false,
    frame: false,
    resizable: sizedByHand(kind),
    fullscreenable: false,
    skipTaskbar: true,
    ...(onTop && process.platform === "darwin" ? { type: "panel" } : {}),
    webPreferences: {
      preload: path.join(currentDir, "../preload", page + ".cjs"),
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
    if (window.isDestroyed()) return;
    try {
      onBounds(window.getBounds());
    } catch (error) {
      // Its place is not worth stopping a call, or the end of one.
      console.error("[Popup] Couldn’t save where it is.", error);
    }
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
  // On a Mac, above a full-screen meeting but under menus, Nestor's own included.
  window.setAlwaysOnTop(
    settings.alwaysOnTop,
    process.platform === "darwin" ? "status" : "screen-saver",
  );
  window.setContentProtection(settings.hideFromScreenShare);
}
