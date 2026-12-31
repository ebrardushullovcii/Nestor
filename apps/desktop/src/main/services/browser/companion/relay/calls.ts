import type {
  LiveTabCommand,
  CompanionTestConnectionResult,
} from "@nestor/contracts";
import { isUnknownCompanionMethodError } from "../companion-build-info";
import type { Params } from "../companion-rpc";
import type { RelayState } from "./relay-state";
import { heard } from "./relay-state";
import {
  notifyChanged,
  getPinnedState,
  reportExtensionMethodUnsupported,
} from "./status";
import { reconcilePinnedBrowser } from "./pinned-browser";
import { ensurePinnedConnected } from "./ensure-connected";

export function openMeeting(
  relay: RelayState,
  id: string,
  receive: (value: unknown) => void,
) {
  const { pinnedBrowserId, browserName } = getPinnedState(relay);
  const connection = pinnedBrowserId && relay.connections.get(pinnedBrowserId);
  if (!connection || relay.meeting)
    throw new Error("Connect and pin your browser in Settings first.");
  const request = (command: LiveTabCommand) =>
    connection.request("meeting.control", { id, command }, 4000);
  const close = () => {
    if (relay.meeting?.id !== id) return;
    relay.meeting = undefined;
    if (relay.connections.get(pinnedBrowserId) === connection)
      void request({ type: "stop" }).catch(() => undefined);
  };
  const tell = (value: unknown) => heard(() => receive(value));
  relay.meeting = {
    id,
    connection,
    receive: tell,
    end: () => {
      close();
      // The whole line is gone, so the call opens a new one.
      tell(null);
    },
  };
  return {
    browserName,
    close,
    send: async (command: LiveTabCommand) => {
      if (relay.meeting?.id !== id) throw new Error("Meeting ended.");
      await request(command);
    },
  };
}

/** Open a personal handoff without attaching a debugger or replaying Apply. */
export async function openPersonalHandoff(
  relay: RelayState,
  taskId: number,
  url: string,
): Promise<boolean> {
  reconcilePinnedBrowser(relay);
  const { pinnedBrowserId, mode } = relay.options.preference();
  if (!pinnedBrowserId || mode === "built_in_only") return false;
  const pin = await ensurePinnedConnected(relay);
  const connection = relay.connections.get(pinnedBrowserId);
  if (!connection || !pin.connected || pin.pinnedBrowserId !== pinnedBrowserId)
    throw new Error(
      "Reconnect your selected browser to open this application.",
    );
  let pages = relay.handoffs.get(connection);
  if (!pages) {
    pages = new Map();
    relay.handoffs.set(connection, pages);
  }
  let entry = pages.get(taskId);
  if (!entry || entry.url !== url) {
    const page = callExtension(relay, pinnedBrowserId, "tabs.create", {
      url,
      keepOpen: true,
      muted: false,
      personalHandoff: true,
      group: false,
      separateWindow: false,
    }).then(({ tabId }) => {
      if (typeof tabId !== "number")
        throw new Error("The browser did not return an application tab.");
      return tabId;
    });
    entry = { url, page };
    pages.set(taskId, entry);
  }
  try {
    const tabId = await entry.page;
    if (
      relay.connections.get(pinnedBrowserId) !== connection ||
      !connection.tabs.has(tabId)
    )
      throw new Error("The browser tab closed. Open the application again.");
    entry.tabId = tabId;
    await callExtension(relay, pinnedBrowserId, "tabs.focus", { tabId });
    return true;
  } catch (error) {
    if (pages.get(taskId) === entry) pages.delete(taskId);
    throw error;
  }
}

export async function testConnection(
  relay: RelayState,
  browserId?: string | null,
): Promise<CompanionTestConnectionResult> {
  const id = browserId ?? getPinnedState(relay).pinnedBrowserId;
  const conn = id ? relay.connections.get(id) : null;
  if (!conn)
    return {
      ok: false,
      detail: "The selected browser is offline or unpaired.",
      latencyMs: null,
    };
  const start = performance.now();
  try {
    if ((await conn.request("ping", {}, 5000)).ok === true)
      return {
        ok: true,
        detail: "The browser is connected.",
        latencyMs: Math.round(performance.now() - start),
      };
  } catch {
    /* Do not forward extension errors to the renderer. */
  }
  return {
    ok: false,
    detail: "The browser did not respond to the connection test.",
    latencyMs: null,
  };
}

export async function callExtension(
  relay: RelayState,
  id: string,
  method: string,
  params?: Params,
  timeoutMs?: number,
) {
  const conn = relay.connections.get(id);
  if (!conn || id !== getPinnedState(relay).pinnedBrowserId)
    throw new Error("The pinned browser is offline or has changed.");
  let result: Params;
  try {
    result = await conn.request(method, params, timeoutMs);
  } catch (error) {
    if (isUnknownCompanionMethodError(error)) {
      reportExtensionMethodUnsupported(relay, id, method);
    }
    throw error;
  }
  if (method === "tabs.create" && typeof result.tabId === "number") {
    conn.tabs.add(result.tabId);
    notifyChanged(relay);
  } else if (
    method === "tabs.remove" &&
    typeof params?.tabId === "number" &&
    conn.tabs.delete(params.tabId)
  ) {
    const pages = relay.handoffs.get(conn);
    if (pages) {
      for (const [key, entry] of pages)
        if (entry.tabId === params.tabId) pages.delete(key);
    }
    notifyChanged(relay);
  }
  return result;
}
