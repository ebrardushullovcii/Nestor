// Nestor's commands after the handshake: one JSON-RPC request in, one `rpc_result` out, every method of the shared
// protocol and nothing else. The extension carries out what Nestor decides; it does not second-guess it.

import {
  decodePageStatus,
  isJsonObject,
  isRpcMethod,
  rpcFailure,
  rpcSuccess,
  type JsonObject,
  type RpcMethod,
  type RpcRequest,
  type RpcResult,
} from "../shared/protocol"
import { meetingCommand } from "../meeting/worker.mjs"
import * as DebuggerHub from "./debugger-hub"
import { CompanionError, errorText } from "./link"
import type { NetQuiet } from "./net-quiet"
import { clearPageStatus, renderBadge, setBadge, setPageStatus } from "./page-status"
import { setPersonSendWatch } from "./person-send"
import { createTab, discardUnclaimedTab, focusTab, groupTab, readObject, readTabId, rememberPopupGroup, removeTab, tabPages, ungroupTab, waitForPopupCommit, windowsList } from "./tabs"

type Handler = (params: JsonObject) => Promise<JsonObject>

const OK = { ok: true } as const

export function createRpcHandlers(deps: { netQuiet: NetQuiet }): Record<RpcMethod, Handler> {
  return {
    "meeting.control": (params) => meetingCommand(params),
    ping: () => Promise.resolve({ ok: true }),
    "tabs.create": async (params) => ({ ...(await createTab(params)), guardedDiscard: true }),
    "tabs.remove": async (params) => {
      if (params.ifUnclaimed === true) return { removed: await discardUnclaimedTab(readTabId(params)) }
      await removeTab(readTabId(params))
      return OK
    },
    "tabs.focus": async (params) => {
      const focused = await focusTab(readTabId(params))
      return focused ? { ok: true, windowId: focused.windowId, title: focused.title } : OK
    },
    "tabs.pages": async (params) => ({ pages: await tabPages(params.tabIds) }),
    "tabs.windows": async () => ({ windows: await windowsList() }),
    "tabs.group": async (params) => {
      const title = typeof params.title === "string" && params.title.trim() ? params.title.trim().slice(0, 60) : undefined
      return { groupId: await groupTab(readTabId(params), title) }
    },
    "tabs.ungroup": async (params) => {
      await ungroupTab(readTabId(params))
      return OK
    },
    "debugger.attach": async (params) => {
      const tabId = readTabId(params)
      await waitForPopupCommit(tabId)
      await DebuggerHub.attach(tabId)
      await renderBadge(tabId)
      return OK
    },
    "debugger.detach": async (params) => {
      const tabId = readTabId(params)
      await DebuggerHub.detach(tabId)
      deps.netQuiet.forget(tabId)
      await renderBadge(tabId)
      return OK
    },
    "debugger.sendCommand": async (params) => {
      const tabId = readTabId(params)
      if (params.method === "Input.dispatchMouseEvent" && readObject(params, "params")?.type === "mousePressed")
        await rememberPopupGroup(tabId)
      if (typeof params.method !== "string" || params.method.length === 0) throw new CompanionError("method must be a string", "invalid_params")
      const sessionId = typeof params.sessionId === "string" ? params.sessionId : undefined
      return { result: await DebuggerHub.sendCommand(tabId, params.method, readObject(params, "params"), sessionId) }
    },
    "pageStatus.set": async (params) => {
      const tabId = readTabId(params)
      const status = decodePageStatus(params.status)
      if (!status) throw new CompanionError("status must be { state: 'running' | 'waiting', label, detail?, actionLabel? }", "invalid_params")
      await setPageStatus(tabId, status)
      return OK
    },
    "pageStatus.clear": (params) => {
      clearPageStatus(readTabId(params))
      return Promise.resolve(OK)
    },
    "personSend.watch": async (params) => {
      const tabId = readTabId(params)
      if (typeof params.enabled !== "boolean") throw new CompanionError("enabled must be a boolean", "invalid_params")
      await setPersonSendWatch(tabId, params.enabled)
      return OK
    },
    "net.quiet": async (params) => {
      const tabId = readTabId(params)
      const timeoutMs = typeof params.timeoutMs === "number" ? params.timeoutMs : undefined
      return { quiet: await deps.netQuiet.query(tabId, timeoutMs) }
    },
    "action.setBadge": async (params) => {
      const tabId = readTabId(params)
      await setBadge(tabId, typeof params.text === "string" ? params.text : "")
      return OK
    },
  }
}

export async function dispatchRpc(handlers: Record<RpcMethod, Handler>, request: RpcRequest): Promise<RpcResult> {
  if (!isRpcMethod(request.method)) return rpcFailure(request.id, { message: `Unknown method ${request.method}`, code: "unknown_method" })
  try {
    const result = await handlers[request.method](request.params)
    return rpcSuccess(request.id, isJsonObject(result) ? result : {})
  } catch (error) {
    const code = error instanceof CompanionError ? error.code : undefined
    return rpcFailure(request.id, { message: errorText(error), ...(code ? { code } : {}) })
  }
}
