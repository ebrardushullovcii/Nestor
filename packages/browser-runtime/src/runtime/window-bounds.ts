import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import type { Browser, CDPSession } from "playwright";
import type { RuntimeState } from "./runtime-state";
import { isJsonRecord } from "./chrome-profile";

interface ManagedBrowserWindowBounds {
  height: number;
  width: number;
  x?: number;
  y?: number;
  windowState?: "normal" | "minimized" | "maximized" | "fullscreen";
}

export function parseManagedBrowserWindowBounds(
  runtime: RuntimeState,
  value: unknown,
): ManagedBrowserWindowBounds | null {
  if (!isJsonRecord(value)) return null;
  const width = value.width;
  const height = value.height;
  if (
    typeof width !== "number" ||
    typeof height !== "number" ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width < 640 ||
    height < 480
  ) {
    return null;
  }
  return {
    width: Math.round(width),
    height: Math.round(height),
    ...(typeof value.x === "number" && Number.isFinite(value.x)
      ? { x: Math.round(value.x) }
      : {}),
    ...(typeof value.y === "number" && Number.isFinite(value.y)
      ? { y: Math.round(value.y) }
      : {}),
    ...(value.windowState === "normal" ||
    value.windowState === "minimized" ||
    value.windowState === "maximized" ||
    value.windowState === "fullscreen"
      ? { windowState: value.windowState }
      : {}),
  };
}

export async function getBrowserWindowSession(
  runtime: RuntimeState,
  browser: Browser,
): Promise<{
  session: CDPSession;
  windowId: number;
  bounds: ManagedBrowserWindowBounds;
} | null> {
  const page = browser.contexts().flatMap((context) => context.pages())[0];
  if (!page) return null;
  const session = await page.context().newCDPSession(page);
  try {
    const info = await session.send("Browser.getWindowForTarget");
    const bounds = parseManagedBrowserWindowBounds(runtime, info.bounds);
    if (!bounds) {
      await session.detach().catch(() => undefined);
      return null;
    }
    return {
      session,
      windowId: info.windowId,
      bounds,
    };
  } catch (error) {
    await session.detach().catch(() => undefined);
    throw error;
  }
}

export async function restoreBrowserWindowBounds(
  runtime: RuntimeState,
  browser: Browser,
): Promise<void> {
  if (runtime.options.headless) return;
  const saved = await readFile(runtime.windowBoundsPath, "utf8")
    .then((content) =>
      parseManagedBrowserWindowBounds(runtime, JSON.parse(content)),
    )
    .catch(() => null);
  const connection = await getBrowserWindowSession(runtime, browser).catch(
    () => null,
  );
  if (!connection) return;
  try {
    await connection.session.send("Browser.setWindowBounds", {
      windowId: connection.windowId,
      bounds: saved ?? { width: 1280, height: 820, windowState: "normal" },
    });
  } finally {
    await connection.session.detach().catch(() => undefined);
  }
}

export async function persistBrowserWindowBounds(
  runtime: RuntimeState,
  browser: Browser,
): Promise<void> {
  if (runtime.options.headless) return;
  const connection = await getBrowserWindowSession(runtime, browser).catch(
    () => null,
  );
  if (!connection) return;
  try {
    const parsed = parseManagedBrowserWindowBounds(runtime, connection.bounds);
    if (!parsed) return;
    await mkdir(runtime.options.userDataDir, { recursive: true });
    const temporaryPath = `${runtime.windowBoundsPath}.tmp`;
    await writeFile(temporaryPath, JSON.stringify(parsed), "utf8");
    await rename(temporaryPath, runtime.windowBoundsPath);
  } finally {
    await connection.session.detach().catch(() => undefined);
  }
}
