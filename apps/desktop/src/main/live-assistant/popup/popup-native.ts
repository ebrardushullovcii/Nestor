import type { LiveAssistantSettings } from "@nestor/contracts";
import { BrowserWindow, type Rectangle, type Size } from "electron";
import path from "node:path";
import { hideFromShare } from "../windows/window-protection";
import { showCursors } from "./popup-cursor";
import { chosenFor, openedAt, resizable } from "./popup-place";

export type PopupKind =
  | "chat"
  | "toolbar"
  | "settings"
  | "shortcuts"
  | "pinned";

/** What tells the popup windows apart. */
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
    minimum: { width: 46, height: 240 },
  },
  settings: {
    title: "Popup settings",
    route: "/settings",
    page: "popup",
    minimum: { width: 280, height: 240 },
  },
  shortcuts: {
    title: "Call shortcuts",
    route: "/shortcuts",
    page: "popup",
    minimum: { width: 40, height: 24 },
  },
  pinned: {
    title: "Pinned reference",
    route: "/pinned",
    page: "pin",
    minimum: { width: 260, height: 150 },
  },
};
const sizedByHand = (kind: PopupKind) => kind === "chat" || kind === "pinned";
/** What only they show. The controls and the settings are in the popup too. */
const isOnlyPlace = (kind: PopupKind) =>
  sizedByHand(kind) || kind === "shortcuts";

function load(
  window: BrowserWindow,
  currentDir: string,
  kind: PopupKind,
): Promise<void> {
  const rendererUrl = process.env.ELECTRON_RENDERER_URL;
  const { route, page } = KINDS[kind];
  const hash = "/live-assistant/popup" + route;
  const file = page + ".html";
  return rendererUrl
    ? window.loadURL(`${new URL(file, rendererUrl).href}#${hash}`)
    : window.loadFile(path.join(currentDir, "../renderer", file), { hash });
}

/** Failing again this soon, it would only fail once more. */
const FAILED_AGAIN_MS = 10_000;

/**
 * A page that crashes or doesn't load is loaded again in its own window, so it
 * is back in the same place. The controls and the settings only close: the
 * popup has them too.
 */
export function keepPage(
  window: BrowserWindow,
  currentDir: string,
  { kind, gaveUp }: { kind: PopupKind; gaveUp: () => void },
) {
  let failedAt = 0;
  let loading = 0;
  function show() {
    const mine = ++loading;
    // A crash while loading ends that loading too, and counts once.
    void load(window, currentDir, kind).catch(() => {
      if (mine === loading) failed();
    });
  }
  function failed() {
    if (window.isDestroyed()) return;
    const again = Date.now() - failedAt < FAILED_AGAIN_MS;
    failedAt = Date.now();
    if (isOnlyPlace(kind) && !again) return show();
    window.destroy();
    if (again) gaveUp();
  }
  window.webContents.on("render-process-gone", (_event, { reason }) => {
    if (reason !== "clean-exit") failed();
  });
  show();
}

/**
 * Windows 11 draws a line and round corners of its own around a frame, a few
 * pixels off the page's at 125 and 150 %. So there the window has none, and the
 * page draws its edge alone (`own-edge`). Without that frame Windows can't snap
 * or fill the screen with it either; the page has its own grips to resize it.
 */
const EDGE =
  process.platform === "win32" ? { transparent: true, thickFrame: false } : {};

/**
 * It never has the keyboard. Also without its frame a Mac's window keeps an
 * unseen title bar, and a press there brings Nestor's main window to the front.
 * Without round corners it has none, so its page draws them.
 */
const ONLY_LOOKED_AT = {
  focusable: false,
  acceptFirstMouse: true,
  roundedCorners: false,
  transparent: true,
};

/**
 * On macOS popups are panels: a normal window stays on its own desktop and
 * never appears over a full-screen meeting.
 */
export function createWindow(
  currentDir: string,
  bounds: Rectangle,
  {
    kind,
    chosen = bounds,
  }: { kind: PopupKind; chosen?: Rectangle | undefined },
): BrowserWindow {
  const { title, page, minimum } = KINDS[kind];
  const window = new BrowserWindow({
    ...bounds,
    title,
    minWidth: minimum.width,
    minHeight: minimum.height,
    show: false,
    frame: false,
    // At a border of its own Windows shows its resize cursor, also in a screen
    // share. The page's grips reach the edge.
    resizable: sizedByHand(kind) && process.platform !== "win32",
    ...(kind === "shortcuts" ? ONLY_LOOKED_AT : {}),
    fullscreenable: false,
    maximizable: false,
    skipTaskbar: true,
    ...EDGE,
    // Out of Alt+Tab and Win+Tab on Windows: only a tool window is, and
    // skipTaskbar alone leaves it there.
    ...(process.platform === "darwin" ? { type: "panel" } : {}),
    ...(process.platform === "win32" ? { type: "toolbar" } : {}),
    webPreferences: {
      preload: path.join(currentDir, "../preload", page + ".cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  openedAt(window, bounds, chosen);
  if (sizedByHand(kind)) resizable(window, minimum);
  showCursors(window);
  window.removeMenu();
  // A file dropped beside the chat, or a link, never replaces the page.
  const { webContents } = window;
  webContents.on("will-navigate", (event) => {
    if (event.url !== webContents.getURL()) event.preventDefault();
  });
  webContents.setWindowOpenHandler(() => ({ action: "deny" }));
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
      onBounds(chosenFor(window));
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
    true,
    process.platform === "darwin" ? "status" : "screen-saver",
  );
  hideFromShare(window, settings.hideFromScreenShare);
}
