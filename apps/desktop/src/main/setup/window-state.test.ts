import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  bindMainWindowStatePersistence,
  getMainWindowDisplayMode,
  getMainWindowStateFilePath,
  loadMainWindowState,
  parseMainWindowState,
  resolveMainWindowBounds,
  saveMainWindowState,
} from "./window-state";

import { bindMainWindowZoomShortcuts } from "./window-zoom";

const originalUserDataDirectory = process.env.NESTOR_USER_DATA_DIR;

describe("main window state", () => {
  afterEach(() => {
    if (originalUserDataDirectory === undefined) {
      delete process.env.NESTOR_USER_DATA_DIR;
    } else {
      process.env.NESTOR_USER_DATA_DIR = originalUserDataDirectory;
    }

    vi.restoreAllMocks();
  });

  test("parses valid persisted window state", () => {
    expect(
      parseMainWindowState({
        x: 200,
        y: 120,
        width: 1440,
        height: 920,
        displayMode: "maximized",
      }),
    ).toEqual({
      x: 200,
      y: 120,
      width: 1440,
      height: 920,
      displayMode: "maximized",
    });
  });

  test("rejects invalid persisted window state payloads", () => {
    expect(
      parseMainWindowState({
        x: 200,
        y: 120,
        width: 1440,
        height: 920,
        displayMode: "zoomed",
      }),
    ).toBeNull();
  });

  const primary = {
    id: 1,
    scaleFactor: 1,
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    workArea: { x: 0, y: 0, width: 1920, height: 1040 },
  };

  test("reuses a saved position on an attached secondary display", () => {
    const area = { x: 1920, y: 0, width: 2560, height: 1440 };
    const second = { ...primary, id: 2, bounds: area, workArea: area };
    const saved = { x: 2100, y: 80, width: 1400, height: 900 };
    expect(resolveMainWindowBounds(saved, primary, second)).toEqual({
      display: second,
      options: { ...saved, minWidth: 1024, minHeight: 720 },
    });
  });

  test("moves partially off-screen restored bounds back into the display work area", () => {
    const saved = { x: 230, y: -43, width: 1440, height: 920 };
    expect(
      resolveMainWindowBounds(saved, primary, primary).options,
    ).toMatchObject({ ...saved, y: 0 });
  });

  test("drops an off-screen position while keeping the saved size", () => {
    const saved = { x: 4000, y: 100, width: 1400, height: 900 };
    expect(resolveMainWindowBounds(saved, primary, primary).options).toEqual({
      x: 260,
      y: 70,
      width: 1400,
      height: 900,
      minWidth: 1024,
      minHeight: 720,
    });
  });

  const laptop = {
    ...primary,
    bounds: { x: 0, y: 0, width: 1470, height: 956 },
    workArea: { x: 0, y: 0, width: 1470, height: 860 },
  };
  test("fits a first-launch window to a small laptop screen", () => {
    expect(
      resolveMainWindowBounds({ width: 1440, height: 920 }, laptop, undefined)
        .options,
    ).toMatchObject({ width: 1440, height: 860 });
  });

  test("fits a size saved on a display that is no longer attached", () => {
    expect(
      resolveMainWindowBounds(
        { x: 4000, y: 100, width: 2200, height: 1300 },
        laptop,
        laptop,
      ).options,
    ).toEqual({
      x: 0,
      y: 0,
      width: 1470,
      height: 860,
      minWidth: 1024,
      minHeight: 720,
    });
  });

  test("uses the restored monitor's usable area, including a top taskbar and negative origin", () => {
    const second = {
      id: 2,
      scaleFactor: 2,
      bounds: { x: -960, y: 0, width: 960, height: 540 },
      workArea: { x: -960, y: 24, width: 960, height: 516 },
    };
    const saved = { x: -860, y: 40, width: 1440, height: 920 };
    expect(
      resolveMainWindowBounds(saved, primary, second, "win32").options,
    ).toEqual({
      x: -952,
      y: 32,
      width: 944,
      height: 500,
      minWidth: 944,
      minHeight: 500,
    });
  });

  test.each([
    [1.25, 1536, 826, 6, 3],
    [1.5, 1280, 688, 6, 3],
    [2, 960, 516, 0, 1],
  ])(
    "leaves room for native rounding at %sx on Windows",
    (scaleFactor, width, height, extraWidth, extraHeight) => {
      const display = {
        ...primary,
        scaleFactor,
        workArea: { x: 0, y: 0, width, height },
      };
      const saved = { x: 0, y: 0, width, height };
      const { options } = resolveMainWindowBounds(
        saved,
        display,
        display,
        "win32",
      );
      expect(options.x + options.width + extraWidth).toBeLessThanOrEqual(width);
      expect(options.y + options.height + extraHeight).toBeLessThanOrEqual(
        height,
      );
      expect(options.minWidth).toBeLessThanOrEqual(options.width);
      expect(options.minHeight).toBeLessThanOrEqual(options.height);
      expect(
        resolveMainWindowBounds(saved, display, display, "darwin").options,
      ).toMatchObject(saved);
    },
  );

  test("grows a saved small window inward when the normal minimum applies again", () => {
    expect(
      resolveMainWindowBounds(
        { x: 960, y: 524, width: 960, height: 516 },
        primary,
        primary,
      ).options,
    ).toMatchObject({
      x: 896,
      y: 320,
      width: 1024,
      height: 720,
    });
  });

  test("does not save Windows frame rounding as a resize on each restart", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "nestor-window-dpi-"));
    process.env.NESTOR_USER_DATA_DIR = directory;
    const handlers = new Map<string, () => void>();
    const bounds = { x: 48, y: 8, width: 1446, height: 813 };
    try {
      bindMainWindowStatePersistence(
        {
          getBounds: () => ({ ...bounds }),
          isMaximized: () => false,
          isFullScreen: () => false,
          webContents: { getZoomFactor: () => 1 },
          on: (event: string, handler: () => void) =>
            handlers.set(event, handler),
        } as unknown as Parameters<typeof bindMainWindowStatePersistence>[0],
        { width: 1440, height: 810 },
      );
      handlers.get("close")?.();
      expect(loadMainWindowState()).toMatchObject({ width: 1440, height: 810 });
      bounds.width = 1200;
      bounds.x = 100;
      handlers.get("resize")?.();
      handlers.get("close")?.();
      expect(loadMainWindowState()).toMatchObject({
        x: 100,
        width: 1200,
        height: 810,
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("round-trips the persisted state through the desktop user data directory", () => {
    const userDataDirectory = mkdtempSync(
      path.join(tmpdir(), "nestor-window-state-"),
    );
    process.env.NESTOR_USER_DATA_DIR = `  ${path.relative(
      process.cwd(),
      userDataDirectory,
    )}  `;

    saveMainWindowState({
      x: 100,
      y: 120,
      width: 1440,
      height: 920,
      displayMode: "fullscreen",
    });

    expect(loadMainWindowState()).toEqual({
      x: 100,
      y: 120,
      width: 1440,
      height: 920,
      displayMode: "fullscreen",
    });
    expect(
      JSON.parse(readFileSync(getMainWindowStateFilePath(), "utf8")),
    ).toEqual({
      x: 100,
      y: 120,
      width: 1440,
      height: 920,
      displayMode: "fullscreen",
    });
    expect(getMainWindowStateFilePath()).toBe(
      path.join(userDataDirectory, "main-window-state.json"),
    );

    rmSync(userDataDirectory, { recursive: true, force: true });
  });

  test("falls back cleanly when the saved state file is invalid JSON", () => {
    const userDataDirectory = mkdtempSync(
      path.join(tmpdir(), "nestor-window-state-"),
    );
    process.env.NESTOR_USER_DATA_DIR = userDataDirectory;
    const warnSpy = vi
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);

    writeFileSync(getMainWindowStateFilePath(), "{not-json", "utf8");

    expect(loadMainWindowState()).toBeNull();
    expect(warnSpy).toHaveBeenCalledTimes(1);

    rmSync(userDataDirectory, { recursive: true, force: true });
  });

  test("derives the persisted display mode from the current window state", () => {
    expect(
      getMainWindowDisplayMode({
        isFullScreen: () => true,
        isMaximized: () => false,
      } as never),
    ).toBe("fullscreen");

    expect(
      getMainWindowDisplayMode({
        isFullScreen: () => false,
        isMaximized: () => true,
      } as never),
    ).toBe("maximized");

    expect(
      getMainWindowDisplayMode({
        isFullScreen: () => false,
        isMaximized: () => false,
      } as never),
    ).toBe("normal");
  });
});

test("saves 200% on close and reapplies it after the next window first loads", () => {
  const directory = mkdtempSync(path.join(tmpdir(), "nestor-window-zoom-"));
  process.env.NESTOR_USER_DATA_DIR = directory;
  const handlers = new Map<string, () => void>();
  try {
    bindMainWindowStatePersistence({
      getBounds: () => ({ x: 0, y: 0, width: 1100, height: 800 }),
      isMaximized: () => false,
      isFullScreen: () => false,
      webContents: { getZoomFactor: () => 2 },
      on: (event: string, handler: () => void) => handlers.set(event, handler),
    } as unknown as Parameters<typeof bindMainWindowStatePersistence>[0]);
    handlers.get("close")?.();
    expect(loadMainWindowState()?.zoomFactor).toBe(2);
    const events = new Map<string, (...args: unknown[]) => void>();
    let zoomFactor = 1;
    const webContents = {
      getZoomFactor: () => zoomFactor,
      setZoomFactor: (factor: number) => {
        zoomFactor = factor;
      },
      on: (event: string, handler: (...args: unknown[]) => void) => {
        events.set(event, handler);
      },
    } as unknown as Parameters<typeof bindMainWindowZoomShortcuts>[0];
    bindMainWindowZoomShortcuts(webContents, "win32", {
      initialZoomFactor: loadMainWindowState()?.zoomFactor ?? 1,
    });
    zoomFactor = 1;
    events.get("did-start-navigation")?.({ isMainFrame: true });
    events.get("did-finish-load")?.();
    expect(zoomFactor).toBe(2);
  } finally {
    if (originalUserDataDirectory === undefined)
      delete process.env.NESTOR_USER_DATA_DIR;
    else process.env.NESTOR_USER_DATA_DIR = originalUserDataDirectory;
    rmSync(directory, { recursive: true, force: true });
  }
});
