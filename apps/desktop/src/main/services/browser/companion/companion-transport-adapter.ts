import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CompanionTransport } from "@nestor/browser-runtime";
import { activateWindowsBrowserWindow } from "@nestor/os-integration";
import type { CompanionRelay } from "./companion-relay";
import { isObject, type Params } from "./companion-rpc";

const TRANSIENT_REMOVE_CODES = new Set([
  "EBUSY",
  "EPERM",
  "EACCES",
  "ENOTEMPTY",
]);
const DEFERRED_REMOVE_DELAYS_MS = [250, 750, 2_500, 5_000] as const;

const pendingUploadCleanups = new Map<string, number>();
let pendingUploadTimer: ReturnType<typeof setTimeout> | null = null;
let exitCleanupRegistered = false;

function isTransientRemoveError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null | undefined)?.code;
  return typeof code === "string" && TRANSIENT_REMOVE_CODES.has(code);
}

function unregisterExitCleanupIfIdle(): void {
  if (pendingUploadCleanups.size === 0 && exitCleanupRegistered) {
    process.off("exit", cleanupPendingUploadDirsSync);
    exitCleanupRegistered = false;
  }
}

function cleanupPendingUploadDirsSync(): void {
  exitCleanupRegistered = false;
  if (pendingUploadTimer) {
    clearTimeout(pendingUploadTimer);
    pendingUploadTimer = null;
  }
  for (const directory of [...pendingUploadCleanups.keys()]) {
    try {
      rmSync(directory, { force: true, recursive: true });
      pendingUploadCleanups.delete(directory);
    } catch {
      // Best effort on process exit; never throw during shutdown.
    }
  }
}

function scheduleDeferredUploadCleanup(): void {
  if (pendingUploadTimer || pendingUploadCleanups.size === 0) return;
  let nextDelayMs: number | null = null;
  for (const attempt of pendingUploadCleanups.values()) {
    const delayMs = DEFERRED_REMOVE_DELAYS_MS[attempt];
    if (delayMs !== undefined && (nextDelayMs === null || delayMs < nextDelayMs))
      nextDelayMs = delayMs;
  }
  if (nextDelayMs === null) return;
  pendingUploadTimer = setTimeout(() => {
    pendingUploadTimer = null;
    void retryPendingUploadCleanups();
  }, nextDelayMs);
  pendingUploadTimer.unref();
}

async function retryPendingUploadCleanups(): Promise<void> {
  for (const [directory, attempt] of [...pendingUploadCleanups.entries()]) {
    if (attempt >= DEFERRED_REMOVE_DELAYS_MS.length) continue;
    try {
      await rm(directory, { force: true, recursive: true });
      pendingUploadCleanups.delete(directory);
    } catch (error) {
      if (isTransientRemoveError(error)) {
        pendingUploadCleanups.set(directory, attempt + 1);
      } else {
        pendingUploadCleanups.delete(directory);
      }
    }
  }
  unregisterExitCleanupIfIdle();
  scheduleDeferredUploadCleanup();
}

function enqueueDeferredUploadCleanup(directory: string): void {
  if (!pendingUploadCleanups.has(directory))
    pendingUploadCleanups.set(directory, 0);
  if (!exitCleanupRegistered) {
    process.once("exit", cleanupPendingUploadDirsSync);
    exitCleanupRegistered = true;
  }
  scheduleDeferredUploadCleanup();
}

async function removeTempUploadDirectory(directory: string): Promise<void> {
  // Use a bounded, non-nested retry loop rather than Node's recursive rm
  // maxRetries, which amplifies retries quadratically on Windows EBUSY locks.
  const immediateDelaysMs = [50, 100, 150];
  for (let attempt = 0; attempt <= immediateDelaysMs.length; attempt++) {
    try {
      await rm(directory, { force: true, recursive: true });
      pendingUploadCleanups.delete(directory);
      unregisterExitCleanupIfIdle();
      return;
    } catch (error) {
      if (!isTransientRemoveError(error)) throw error;
      const delayMs = immediateDelaysMs[attempt];
      if (delayMs !== undefined) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      // Windows Chrome or antivirus can hold a transient file lock past the
      // immediate retry window. Defer removal to background retries and process
      // exit instead of surfacing an EBUSY unlink error or leaking the path.
      enqueueDeferredUploadCleanup(directory);
      return;
    }
  }
}

export async function writeVerifiedTempUploadFile(
  userData: string,
  input: { fileName: string; bytes: Uint8Array; sha256: string },
) {
  // Snapshot before hashing so a caller cannot change the bytes during I/O.
  const bytes = Buffer.from(input.bytes);
  if (
    createHash("sha256").update(bytes).digest("hex") !==
    input.sha256.toLowerCase()
  )
    throw new Error("The upload does not match its saved SHA-256 digest.");
  const fileName = input.fileName
    .replace(/[\\/:*?"<>|\p{Cc}]/gu, "_")
    .trim()
    .replace(/[. ]+$/g, "");
  if (!fileName) throw new Error("Missing upload file name.");
  const root = join(userData, "companion-uploads");
  await mkdir(root, { recursive: true, mode: 0o700 });
  if (!(await lstat(root)).isDirectory())
    throw new Error("Invalid upload directory.");
  await chmod(root, 0o700);
  const directory = await mkdtemp(join(root, "upload-"));
  const path = join(directory, fileName);
  const dispose = () => removeTempUploadDirectory(directory);
  try {
    await writeFile(path, bytes, { mode: 0o600, flag: "wx" });
    return { path, dispose };
  } catch (error) {
    await dispose().catch(() => undefined);
    throw error;
  }
}

export function createCompanionTransport(
  relay: Pick<
    CompanionRelay,
    "getPinnedState" | "ensurePinnedConnected" | "rpc" | "onEvent"
  > &
    Partial<Pick<CompanionRelay, "reportExtensionMethodUnsupported">>,
  userData: string,
): CompanionTransport & {
  reportExtensionMethodUnsupported: (browserId: string, method: string) => void;
} {
  const run = async (
    browserId: string,
    method: string,
    params: Params,
    timeout?: number,
  ) => {
    await relay.rpc(browserId, method, params, timeout);
  };
  return {
    getPinnedState: () => relay.getPinnedState(),
    ensurePinnedConnected: (options) => relay.ensurePinnedConnected(options),
    async createTab({ browserId, ...options }) {
      const { tabId, windowId } = await relay.rpc(
        browserId,
        "tabs.create",
        options,
      );
      if (typeof tabId !== "number" || typeof windowId !== "number")
        throw new Error("The browser returned an invalid tab.");
      return { tabId, windowId };
    },
    closeTab: (id, tabId) => run(id, "tabs.remove", { tabId }),
    async focusTab(id, tabId) {
      const response = await relay.rpc(id, "tabs.focus", { tabId });
      const windowTitle =
        typeof response.title === "string" && response.title.trim()
          ? response.title.trim()
          : null;
      const pinned = relay.getPinnedState();
      await activateWindowsBrowserWindow({
        browserName: pinned.browserName,
        windowTitle,
      }).catch(() => undefined);
    },
    attachDebugger: (id, tabId) => run(id, "debugger.attach", { tabId }),
    detachDebugger: (id, tabId) => run(id, "debugger.detach", { tabId }),
    async formatViewportPng(png, viewport, clip) {
      const { nativeImage } = await import("electron");
      let image = nativeImage.createFromBuffer(Buffer.from(png, "base64"));
      if (image.isEmpty()) throw new Error("Chrome returned an empty page image.");
      const size = image.getSize();
      if (size.width !== viewport.width || size.height !== viewport.height)
        image = image.resize(viewport);
      else if (!clip) return png;
      if (clip) image = image.crop(clip);
      return image.toPNG().toString("base64");
    },
    async sendCdp<T>(
      id: string,
      tabId: number,
      method: string,
      params?: Params,
      sessionId?: string,
    ) {
      const response = await relay.rpc(id, "debugger.sendCommand", {
        tabId,
        method,
        params,
        sessionId,
      });
      return response.result as T;
    },
    setPageStatus: (id, tabId, status) =>
      status
        ? run(id, "pageStatus.set", { tabId, status })
        : run(id, "pageStatus.clear", { tabId }),
    waitForNetworkQuiet: (id, tabId, timeoutMs) =>
      run(
        id,
        "net.quiet",
        { tabId, timeoutMs },
        timeoutMs === undefined ? undefined : timeoutMs + 5000,
      ),
    writeVerifiedTempUploadFile: (input) =>
      writeVerifiedTempUploadFile(userData, input),
    onPopup: (id, listener) =>
      relay.onEvent(id, (event, data) => {
        if (
          event === "tab.popup" &&
          typeof data.openerTabId === "number" &&
          typeof data.tabId === "number" &&
          typeof data.url === "string"
        )
          listener(data.openerTabId, data.tabId, data.url);
      }),
    async tabPages(id, tabIds) {
      const { pages } = await relay.rpc(id, "tabs.pages", { tabIds });
      const result: Record<string, { url: string; title: string }> = {};
      if (isObject(pages))
        for (const tabId of tabIds) {
          const page = pages[String(tabId)];
          if (
            isObject(page) &&
            typeof page.url === "string" &&
            typeof page.title === "string"
          )
            result[String(tabId)] = { url: page.url, title: page.title };
        }
      return result;
    },
    onCdpEvent: (id, tabId, listener) =>
      relay.onEvent(id, (event, data) => {
        if (
          event === "debugger.event" &&
          data.tabId === tabId &&
          typeof data.method === "string" &&
          isObject(data.params)
        )
          listener({
            tabId,
            method: data.method,
            params: data.params,
            ...(typeof data.sessionId === "string"
              ? { sessionId: data.sessionId }
              : {}),
          });
      }),
    onTabDetached: (id, tabId, listener) =>
      relay.onEvent(id, (event, data) => {
        if (event === "browser.disconnected")
          return listener({ tabId, reason: "browser_disconnected" });
        if (data.tabId !== tabId) return;
        if (event === "tab.closed")
          return listener({ tabId, reason: "tab_closed" });
        if (event !== "debugger.detached") return;
        const { reason, detail } = data;
        listener({
          tabId,
          reason:
            reason === "user_takeover" ||
            reason === "debugger_bar_canceled" ||
            reason === "tab_closed"
              ? reason
              : "other",
          ...(typeof detail === "string" ? { detail } : {}),
        });
      }),
    onPageContinue: (id, tabId, listener) =>
      relay.onEvent(id, (event, data) => {
        if (event === "pageStatus.continue" && data.tabId === tabId) listener();
      }),
    watchPersonSend: (id, tabId, enabled) =>
      run(id, "personSend.watch", { tabId, enabled }),
    reportExtensionMethodUnsupported: (id, method) => {
      relay.reportExtensionMethodUnsupported?.(id, method);
    },
    onPersonSendPressed: (id, tabId, listener) =>
      relay.onEvent(id, (event, data) => {
        if (
          event === "personSend.pressed" &&
          data.tabId === tabId &&
          typeof data.pressedAt === "number" &&
          Number.isFinite(data.pressedAt)
        )
          listener({
            tabId,
            pressedAt: data.pressedAt,
            ...(typeof data.origin === "string" && data.origin
              ? { origin: data.origin }
              : {}),
          });
      }),
  };
}
