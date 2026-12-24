import {
  app,
  type BrowserWindow,
  screen,
  type Display,
  type Rectangle,
} from "electron";
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { AppearanceThemeSchema, type AppearanceTheme } from "@nestor/contracts";
import { resolveDesktopUserDataDirectory } from "./user-data-directory";
import { windowTheme } from "./window-colour";

export type MainWindowDisplayMode = "normal" | "maximized" | "fullscreen";

export type MainWindowState = Rectangle & {
  displayMode: MainWindowDisplayMode;
  zoomFactor?: number;
  /** Known before the page is, so the window opens in its colour. */
  appearanceTheme?: AppearanceTheme;
};

export type RestoredMainWindowBounds =
  | Pick<Rectangle, "width" | "height">
  | Rectangle;

const mainWindowStateFileName = "main-window-state.json";

function getDesktopUserDataDirectory() {
  return resolveDesktopUserDataDirectory(app);
}

export function getMainWindowStateFilePath() {
  return path.join(getDesktopUserDataDirectory(), mainWindowStateFileName);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isMainWindowDisplayMode(
  value: unknown,
): value is MainWindowDisplayMode {
  return value === "normal" || value === "maximized" || value === "fullscreen";
}

function isMissingFileError(error: unknown) {
  return (error as NodeJS.ErrnoException | null)?.code === "ENOENT";
}

function doRectanglesIntersect(first: Rectangle, second: Rectangle) {
  return (
    first.x < second.x + second.width &&
    first.x + first.width > second.x &&
    first.y < second.y + second.height &&
    first.y + first.height > second.y
  );
}

export function parseMainWindowState(value: unknown): MainWindowState | null {
  if (!isRecord(value)) {
    return null;
  }

  const { x, y, width, height, displayMode, zoomFactor } = value;
  const theme = AppearanceThemeSchema.safeParse(value.appearanceTheme);

  if (
    !isFiniteNumber(x) ||
    !isFiniteNumber(y) ||
    !isFiniteNumber(width) ||
    width <= 0 ||
    !isFiniteNumber(height) ||
    height <= 0 ||
    !isMainWindowDisplayMode(displayMode)
  ) {
    return null;
  }

  return {
    x,
    y,
    width,
    height,
    displayMode,
    ...(isFiniteNumber(zoomFactor) && zoomFactor > 0 ? { zoomFactor } : {}),
    ...(theme.success ? { appearanceTheme: theme.data } : {}),
  };
}

export function loadMainWindowState() {
  try {
    const rawState = JSON.parse(
      readFileSync(getMainWindowStateFilePath(), "utf8"),
    ) as unknown;

    return parseMainWindowState(rawState);
  } catch (error) {
    if (isMissingFileError(error)) {
      return null;
    }

    console.warn("[Desktop] Failed to read main window state.", error);
    return null;
  }
}

export function saveMainWindowState(state: MainWindowState) {
  try {
    const filePath = getMainWindowStateFilePath();
    const tempPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
    const payload = JSON.stringify(state);

    mkdirSync(path.dirname(filePath), { recursive: true });

    const tempFileHandle = openSync(tempPath, "w");

    try {
      writeFileSync(tempFileHandle, payload, "utf8");
      fsyncSync(tempFileHandle);
    } finally {
      closeSync(tempFileHandle);
    }

    renameSync(tempPath, filePath);
  } catch (error) {
    console.warn("[Desktop] Failed to persist main window state.", error);
  }
}

export function getMainWindowDisplayMode(
  window: Pick<BrowserWindow, "isFullScreen" | "isMaximized">,
): MainWindowDisplayMode {
  if (window.isFullScreen()) {
    return "fullscreen";
  }

  if (window.isMaximized()) {
    return "maximized";
  }

  return "normal";
}

type WindowDisplay = Pick<
  Display,
  "id" | "bounds" | "workArea" | "scaleFactor"
>;

export function resolveMainWindowBounds(
  requested: RestoredMainWindowBounds,
  primary: WindowDisplay,
  matching: WindowDisplay | undefined,
  platform = process.platform,
) {
  // getDisplayMatching returns the nearest display even for a disconnected
  // monitor. Center in the primary work area instead of reusing that position.
  const positioned =
    "x" in requested &&
    matching &&
    doRectanglesIntersect(requested, matching.bounds);
  const display = positioned ? matching : primary;
  const { workArea, scaleFactor } = display;
  // At 125–200% scaling, Windows expanded frameless windows by up to
  // six logical pixels on the right and three below the requested bounds.
  const inset = platform === "win32" && scaleFactor > 1 ? 8 : 0;
  const availableWidth = Math.max(1, workArea.width - 2 * inset);
  const availableHeight = Math.max(1, workArea.height - 2 * inset);
  const minWidth = Math.min(1024, availableWidth);
  const minHeight = Math.min(720, availableHeight);
  const width = Math.min(availableWidth, Math.max(requested.width, minWidth));
  const height = Math.min(
    availableHeight,
    Math.max(requested.height, minHeight),
  );
  const left = workArea.x + inset;
  const top = workArea.y + inset;
  const dx = availableWidth - width;
  const dy = availableHeight - height;
  const x = positioned
    ? Math.min(Math.max(requested.x, left), left + dx)
    : left + Math.floor(dx / 2);
  const y = positioned
    ? Math.min(Math.max(requested.y, top), top + dy)
    : top + Math.floor(dy / 2);
  return { display, options: { width, height, minWidth, minHeight, x, y } };
}

export function mainWindowPlacement(requested: RestoredMainWindowBounds) {
  return resolveMainWindowBounds(
    requested,
    screen.getPrimaryDisplay(),
    "x" in requested ? screen.getDisplayMatching(requested) : undefined,
  );
}

export function bindMainWindowDisplay(
  window: BrowserWindow,
  initialDisplay: WindowDisplay,
) {
  let current = initialDisplay;
  const refit = () => {
    if (
      window.isDestroyed() ||
      window.isMinimized() ||
      window.isFullScreen() ||
      window.isMaximized()
    )
      return;
    const bounds = window.getBounds();
    const { display, options } = mainWindowPlacement(bounds);
    const previous = current.workArea;
    const area = display.workArea;
    if (
      display.id === current.id &&
      display.scaleFactor === current.scaleFactor &&
      previous.x === area.x &&
      previous.y === area.y &&
      previous.width === area.width &&
      previous.height === area.height
    )
      return;
    current = display;
    const { minWidth, minHeight, ...next } = options;
    window.setMinimumSize(minWidth, minHeight);
    window.setBounds(next);
  };
  window.on("moved", refit);
  window.on("restore", refit);
  window.on("unmaximize", refit);
  window.on("leave-full-screen", refit);
  screen.on("display-metrics-changed", refit);
  screen.on("display-removed", refit);
  window.on("closed", () => {
    screen.removeListener("display-metrics-changed", refit);
    screen.removeListener("display-removed", refit);
  });
}

export function bindMainWindowStatePersistence(
  window: BrowserWindow,
  requested?: Pick<Rectangle, "width" | "height">,
) {
  const initial = window.getBounds();
  let normalBounds = initial;

  const updateNormalBounds = () => {
    if (!window.isMaximized() && !window.isFullScreen()) {
      normalBounds = window.getBounds();
    }
  };

  const persistWindowState = () => {
    updateNormalBounds();
    const appearanceTheme = windowTheme(window);
    saveMainWindowState({
      ...normalBounds,
      // Feeding Windows' rounded outer size back to the constructor on every
      // launch grows the window. Keep each unchanged axis at its requested size.
      width:
        requested && normalBounds.width === initial.width
          ? requested.width
          : normalBounds.width,
      height:
        requested && normalBounds.height === initial.height
          ? requested.height
          : normalBounds.height,
      displayMode: getMainWindowDisplayMode(window),
      zoomFactor: window.webContents.getZoomFactor(),
      ...(appearanceTheme ? { appearanceTheme } : {}),
    });
  };

  window.on("move", updateNormalBounds);
  window.on("resize", updateNormalBounds);
  window.on("close", persistWindowState);
}
