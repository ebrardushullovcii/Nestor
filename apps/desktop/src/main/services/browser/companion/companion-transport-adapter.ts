import { createHash } from "node:crypto";
import { chmod, lstat, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CompanionTransport } from "@nestor/browser-runtime";
import type { CompanionRelay } from "./companion-relay";
import { isObject, type Params } from "./companion-rpc";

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
  // Windows may still hold a transient file handle after Chrome closes
  // the tab. Retry only the removal of this unique staging directory.
  const dispose = () =>
    rm(directory, {
      force: true,
      recursive: true,
      maxRetries: 6,
      retryDelay: 100,
    });
  try {
    await writeFile(path, bytes, { mode: 0o600, flag: "wx" });
    return { path, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}

export function createCompanionTransport(
  relay: Pick<
    CompanionRelay,
    "getPinnedState" | "ensurePinnedConnected" | "rpc" | "onEvent"
  >,
  userData: string,
): CompanionTransport {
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
    focusTab: (id, tabId) => run(id, "tabs.focus", { tabId }),
    attachDebugger: (id, tabId) => run(id, "debugger.attach", { tabId }),
    detachDebugger: (id, tabId) => run(id, "debugger.detach", { tabId }),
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
  };
}
