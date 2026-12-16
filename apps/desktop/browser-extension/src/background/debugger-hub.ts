// The chrome.debugger attachments Nestor holds, one per tab, and the CDP traffic through them.
//
// Who holds a tab is the person's call (ADR 0034): when they click the toolbar button on a Nestor tab, or dismiss the
// browser's "is debugging this browser" bar, the tab is theirs. It is detached at once, Nestor hears why, and nothing
// here attaches to it again until they hand it back (the Continue button on the page, or the toolbar button again).
//
// This hub never attaches on its own. A detach nobody asked for (another extension's frame taking the page, a browser
// interstitial) is reported to Nestor as it happened: a silent reattach would leave Nestor's CDP domains and child
// sessions gone without its knowing. Nestor decides whether to attach again. Only Chrome's refusal of a command aimed
// at another extension's frame, which Chrome rejects before running anything, is retried here.

import { isJsonObject, type DetachReason, type JsonObject } from "../shared/protocol"
import { SESSION } from "../shared/state"
import { CompanionError, emit, errorText, sleep, withTimeout } from "./link"

const PROTOCOL = "1.3"
const ATTACH_TIMEOUT_MS = 4_000
/** Chrome refuses a command aimed at another extension's frame before running it, so it is safe to send again. */
const FOREIGN_FRAME = /Cannot access a chrome-extension:\/\/ URL|Cannot access contents of url "chrome-extension:/i
const NOT_ATTACHED = /Debugger is not attached|Detached while handling command/i

type Inflight = { readonly sessionId: string | undefined; readonly reject: (error: Error) => void }

const attached = new Set<number>()
const held = new Set<number>()
const pending = new Map<number, Promise<void>>()
/** Detaches this worker started: Chrome may still report them, and they must not read as the person's. */
const ownDetaches = new Set<number>()
const inflight = new Map<number, Set<Inflight>>()
const listeners = new Set<() => void>()
let isWaiting: (tabId: number) => boolean = () => false

export function onAttachmentsChanged(listener: () => void): void {
  listeners.add(listener)
}

/** Tabs waiting on the person keep foreign UI (a password manager's passkey prompt) untouched. */
export function setWaitingCheck(check: (tabId: number) => boolean): void {
  isWaiting = check
}

function changed(): void {
  for (const listener of listeners) listener()
  void persist()
}

export const isAttached = (tabId: number): boolean => attached.has(tabId)
export const isHeld = (tabId: number): boolean => held.has(tabId)
export const attachedTabs = (): number[] => Array.from(attached)

/** Chrome's "attached" includes DevTools and other extensions; only a command that succeeds proves it is ours. */
async function ownedByUs(tabId: number): Promise<boolean> {
  return withTimeout(chrome.debugger.sendCommand({ tabId }, "Target.getTargetInfo"), ATTACH_TIMEOUT_MS, "probe timed out").then(
    () => true,
    () => false,
  )
}

export async function attach(tabId: number): Promise<void> {
  if (held.has(tabId)) throw new CompanionError("The person took over this tab; it is handed back from the page or the toolbar.", "user_takeover")
  if (attached.has(tabId) && (await ownedByUs(tabId))) return
  attached.delete(tabId)
  const running = pending.get(tabId)
  if (running) return running
  const work = withTimeout(chrome.debugger.attach({ tabId }, PROTOCOL), ATTACH_TIMEOUT_MS, "Attaching the debugger timed out")
    .catch(async (error: unknown) => {
      // After a worker restart this extension's earlier attachment survives; a working probe proves it.
      if (/already attached/i.test(errorText(error)) && (await ownedByUs(tabId))) return
      if (/already attached/i.test(errorText(error)))
        throw new CompanionError("Another debugger (DevTools or another extension) is attached to this tab.", "attach_conflict")
      throw new CompanionError(`Could not attach to this tab: ${errorText(error)}`, "attach_failed")
    })
    .then(() => {
      if (held.has(tabId)) throw new CompanionError("The person took over this tab while it attached.", "user_takeover")
      attached.add(tabId)
      changed()
    })
    .finally(() => pending.delete(tabId))
  pending.set(tabId, work)
  return work
}

async function detachQuietly(tabId: number): Promise<void> {
  const wasAttached = attached.delete(tabId)
  ownDetaches.add(tabId)
  await pending.get(tabId)?.catch(() => undefined)
  await chrome.debugger.detach({ tabId }).catch(() => undefined)
  setTimeout(() => ownDetaches.delete(tabId), 1_000)
  failInflight(tabId, undefined, "Detached while handling command.")
  if (wasAttached) changed()
}

/** Nestor lets the tab go. */
export async function detach(tabId: number): Promise<void> {
  await detachQuietly(tabId)
}

/** The person took the tab with the toolbar button: detach now, hold it, and tell Nestor. */
export async function takeOver(tabId: number): Promise<void> {
  held.add(tabId)
  await detachQuietly(tabId)
  emit({ event: "debugger.detached", params: { tabId, reason: "user_takeover" } })
  changed()
}

/** The person handed the tab back (Continue, or the toolbar button on a held tab). */
export function handBack(tabId: number): boolean {
  const was = held.delete(tabId)
  if (was) changed()
  return was
}

/** Detaches every tab, for a deliberate disconnect. */
export async function detachAll(): Promise<void> {
  await Promise.all(attachedTabs().map((tabId) => detachQuietly(tabId)))
  held.clear()
  changed()
}

export function forgetTab(tabId: number): void {
  attached.delete(tabId)
  held.delete(tabId)
  failInflight(tabId, undefined, "The tab closed.")
  changed()
}

function failInflight(tabId: number, sessionId: string | undefined, message: string): void {
  for (const entry of inflight.get(tabId) ?? []) if (sessionId === undefined || entry.sessionId === sessionId) entry.reject(new Error(message))
}

// about:blank with a fragment crashes some Chromium builds when navigated through CDP; it means nothing there anyway.
function navigationUrl(url: string): string {
  try {
    const parsed = new URL(url)
    if (parsed.protocol === "about:" && parsed.pathname.toLowerCase() === "blank" && parsed.search === "" && url.includes("#")) return "about:blank"
  } catch {
    // Not a URL: Chrome rejects it with its own message.
  }
  return url
}

function call(tabId: number, sessionId: string | undefined, method: string, params: JsonObject | undefined): Promise<JsonObject> {
  return new Promise<JsonObject>((resolve, reject) => {
    const tracked = inflight.get(tabId) ?? new Set<Inflight>()
    inflight.set(tabId, tracked)
    const settle = () => {
      tracked.delete(entry)
      if (tracked.size === 0 && inflight.get(tabId) === tracked) inflight.delete(tabId)
    }
    const entry: Inflight = {
      sessionId,
      reject: (error) => {
        settle()
        reject(error)
      },
    }
    tracked.add(entry)
    const target = sessionId === undefined ? { tabId } : { tabId, sessionId }
    chrome.debugger.sendCommand(target, method, params).then(
      (result) => {
        settle()
        resolve(isJsonObject(result) ? result : {})
      },
      (error: unknown) => {
        settle()
        reject(error instanceof Error ? error : new Error(errorText(error)))
      },
    )
  })
}

export async function sendCommand(tabId: number, method: string, params: JsonObject | undefined, sessionId: string | undefined): Promise<JsonObject> {
  if (held.has(tabId)) throw new CompanionError("The person took over this tab.", "user_takeover")
  if (!attached.has(tabId)) throw new CompanionError("The debugger is not attached to this tab.", "not_attached")
  const url = method === "Page.navigate" && typeof params?.url === "string" ? navigationUrl(params.url) : undefined
  const sendParams = url !== undefined && params ? { ...params, url } : params
  try {
    return await call(tabId, sessionId, method, sendParams)
  } catch (error) {
    const text = errorText(error)
    if (FOREIGN_FRAME.test(text) && !isWaiting(tabId)) {
      // Another extension's frame: Chrome refused before running the command, so it can go again once it settles.
      for (let attempt = 0; attempt < 2; attempt++) {
        await sleep(60 * (attempt + 1))
        try {
          return await call(tabId, sessionId, method, sendParams)
        } catch (retryError) {
          if (!FOREIGN_FRAME.test(errorText(retryError))) throw retryError
        }
      }
      throw new CompanionError(text, "foreign_frame")
    }
    if (NOT_ATTACHED.test(text)) {
      const tab = await chrome.tabs.get(tabId).catch(() => undefined)
      throw new CompanionError(text, tab ? "detached" : "tab_closed")
    }
    throw error
  }
}

async function onDetach(source: chrome.debugger.Debuggee, reason: chrome.debugger.DetachReason): Promise<void> {
  const tabId = source.tabId
  if (tabId === undefined) return
  failInflight(tabId, undefined, "Detached while handling command.")
  if (ownDetaches.has(tabId) || !attached.has(tabId)) return
  attached.delete(tabId)
  const report = (detachReason: DetachReason, detail?: string) =>
    emit({ event: "debugger.detached", params: { tabId, reason: detachReason, ...(detail ? { detail } : {}) } })
  if (reason === "canceled_by_user") {
    // The person dismissed the debugging bar: every tab is theirs now, and none is attached again by us.
    held.add(tabId)
    changed()
    report("debugger_bar_canceled")
    return
  }
  const tab = await chrome.tabs.get(tabId).catch(() => undefined)
  if (!tab) {
    changed()
    report("tab_closed")
    return
  }
  changed()
  // Another extension's frame or a browser page took the tab. While the person works there (a password manager's
  // passkey prompt during a handoff) that is expected; either way Nestor decides whether to attach again.
  report("other", isWaiting(tabId) ? "target_closed while waiting for the person" : "target_closed")
}

async function persist(): Promise<void> {
  const tabs = await Promise.all(
    attachedTabs().map(async (tabId) => ({ tabId, url: (await chrome.tabs.get(tabId).catch(() => undefined))?.url ?? "" })),
  )
  await chrome.storage.session.set({ [SESSION.attachedTabs]: tabs }).catch(() => undefined)
}

/** After a worker restart Chrome keeps the attachments, the worker's memory does not: adopt the ones still ours. */
export async function restore(): Promise<void> {
  const stored = (await chrome.storage.session.get(SESSION.attachedTabs))[SESSION.attachedTabs]
  if (!Array.isArray(stored)) return
  for (const item of stored) {
    if (!isJsonObject(item) || typeof item.tabId !== "number") continue
    const tabId = item.tabId
    const tab = await chrome.tabs.get(tabId).catch(() => undefined)
    if (tab && (await ownedByUs(tabId))) attached.add(tabId)
  }
  changed()
}

export function installDebuggerListeners(): void {
  chrome.debugger.onEvent.addListener((source, method, params) => {
    const tabId = source.tabId
    if (tabId === undefined || !attached.has(tabId)) return
    emit({
      event: "debugger.event",
      params: {
        tabId,
        method,
        params: isJsonObject(params) ? params : {},
        ...(source.sessionId === undefined ? {} : { sessionId: source.sessionId }),
      },
    })
  })
  chrome.debugger.onDetach.addListener((source, reason) => {
    void onDetach(source, reason)
  })
}
