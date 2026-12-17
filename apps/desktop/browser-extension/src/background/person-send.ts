// Tracks which held tabs are watching for the person's own press of a form's final Submit control.
// Injects content.js into all current frames on watch start and into newly committed frames (including
// post-takeover iframes) ONLY for watched tabs. Zero idle traffic, zero polling, zero Runtime.enable.

import { isJsonObject } from "../shared/protocol"
import { emit } from "./link"

const CONTENT_SCRIPT = "content.js"
const watched = new Set<number>()

export const isWatchingPersonSend = (tabId: number): boolean => watched.has(tabId)

async function injectFrames(tabId: number, frameId?: number): Promise<void> {
  const target = frameId === undefined ? { tabId, allFrames: true } : { tabId, frameIds: [frameId] }
  await chrome.scripting
    .executeScript({ target, files: [CONTENT_SCRIPT], injectImmediately: true })
    .catch(() => undefined)
}

export async function setPersonSendWatch(tabId: number, enabled: boolean): Promise<void> {
  if (!enabled) {
    const had = watched.delete(tabId)
    if (had) void chrome.tabs.sendMessage(tabId, { action: "nestor.personSend.set", enabled: false }).catch(() => undefined)
    return
  }
  watched.add(tabId)
  await injectFrames(tabId)
  if (!watched.has(tabId)) return
  await chrome.tabs.sendMessage(tabId, { action: "nestor.personSend.set", enabled: true }).catch(() => undefined)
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
    void injectFrames(tabId, frameId).then(() => {
      if (!watched.has(tabId)) return
      return chrome.tabs
        .sendMessage(tabId, { action: "nestor.personSend.set", enabled: true }, { frameId })
        .catch(() => undefined)
    })
  })
}
