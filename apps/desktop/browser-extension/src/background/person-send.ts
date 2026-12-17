// Tracks which held tabs are watching for the person's own press of a form's final Submit control.
// Injects content.js into all current frames on watch start and into newly committed frames (including
// post-takeover iframes) ONLY for watched tabs. Zero idle traffic, zero polling, zero Runtime.enable.

import { isJsonObject } from "../shared/protocol"
import { CompanionError, emit, errorText } from "./link"

const CONTENT_SCRIPT = "content.js"
const watched = new Set<number>()

export const isWatchingPersonSend = (tabId: number): boolean => watched.has(tabId)

/** How many frames now run the observer. Rejects when the browser refused the injection. */
async function injectFrames(tabId: number, frameId?: number): Promise<number> {
  const target = frameId === undefined ? { tabId, allFrames: true } : { tabId, frameIds: [frameId] }
  const results = await chrome.scripting.executeScript({ target, files: [CONTENT_SCRIPT], injectImmediately: true })
  return Array.isArray(results) ? results.length : 0
}

/**
 * Arms the watch in every frame of the tab. It is armed when at least one frame took the observer
 * (a fresh injection, or an observer already in the page that accepted the switch-on). When no frame
 * did, the watch is dropped and the call fails, so Nestor knows the press is not being watched
 * here instead of assuming it is.
 */
export async function setPersonSendWatch(tabId: number, enabled: boolean): Promise<void> {
  if (!enabled) {
    const had = watched.delete(tabId)
    if (had) void chrome.tabs.sendMessage(tabId, { action: "nestor.personSend.set", enabled: false }).catch(() => undefined)
    return
  }
  watched.add(tabId)
  let injected = 0
  let injectionError: unknown = null
  try {
    injected = await injectFrames(tabId)
  } catch (error) {
    injectionError = error
  }
  if (!watched.has(tabId)) return
  let activationError: unknown = null
  const activated = await chrome.tabs
    .sendMessage(tabId, { action: "nestor.personSend.set", enabled: true })
    .then(
      () => true,
      (error: unknown) => {
        activationError = error
        return false
      },
    )
  if (injected > 0 || activated || !watched.has(tabId)) return
  watched.delete(tabId)
  const cause = injectionError ?? activationError
  throw new CompanionError(
    `No frame in tab ${tabId} could watch for the person's send${cause ? `: ${errorText(cause)}` : "."}`,
    "person_send_unavailable",
  )
}

export function forgetPersonSendWatch(tabId: number): void {
  watched.delete(tabId)
}

export function clearAllPersonSendWatches(): void {
  for (const tabId of [...watched]) {
    watched.delete(tabId)
    void chrome.tabs.sendMessage(tabId, { action: "nestor.personSend.set", enabled: false }).catch(() => undefined)
  }
}

export function installPersonSendListeners(): void {
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!isJsonObject(message) || sender.id !== chrome.runtime.id) return undefined
    const tabId = sender.tab?.id
    if (tabId === undefined) return undefined
    if (message.action === "nestor.personSend.ready") {
      sendResponse({ watchPersonSend: watched.has(tabId) })
      return undefined
    }
    if (message.action === "nestor.personSend.pressed") {
      if (watched.has(tabId)) {
        const pressedAt =
          typeof message.pressedAt === "number" && Number.isFinite(message.pressedAt)
            ? message.pressedAt
            : Date.now()
        const origin =
          typeof message.origin === "string" && message.origin.length > 0 && message.origin.length <= 256
            ? message.origin
            : undefined
        emit({
          event: "personSend.pressed",
          params: { tabId, pressedAt, ...(origin ? { origin } : {}) },
        })
      }
      sendResponse({ ok: true })
    }
    return undefined
  })

  // Re-inject on committed navigations (including newly added post-takeover iframes),
  // strictly scoped to currently watched tabs.
  chrome.webNavigation.onCommitted.addListener((details) => {
    if (!watched.has(details.tabId) || details.documentLifecycle === "prerender") return
    const { tabId, frameId } = details
    // A frame that cannot take the observer (an about:blank ad slot, a frame that left already)
    // leaves the rest of the tab watched.
    void injectFrames(tabId, frameId)
      .catch(() => 0)
      .then(() => {
        if (!watched.has(tabId)) return
        return chrome.tabs
          .sendMessage(tabId, { action: "nestor.personSend.set", enabled: true }, { frameId })
          .catch(() => undefined)
      })
  })
}
