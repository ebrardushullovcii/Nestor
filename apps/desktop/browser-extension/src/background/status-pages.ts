// The onboarding and settings pages talk to the worker over a long-lived port. Only this extension's own pages may:
// a content script shares the extension id, but its sender URL is the web page's.

import { decodePageCommand, mergeSettings, STATUS_PORT_NAME, STORAGE, type PageUpdate } from "../shared/state"
import { announceIdentity, companionStatus, disconnect, nudge, pairWithCode, reconnect } from "./connection"
import { readSettings } from "./identity"
import { errorText } from "./link"

const pages = new Set<chrome.runtime.Port>()
let pushQueued = false

export const pagesOpen = (): boolean => pages.size > 0

function post(port: chrome.runtime.Port, update: PageUpdate): void {
  try {
    port.postMessage(update)
  } catch {
    pages.delete(port)
  }
}

/** Sends the current status to every open page, coalescing bursts of changes into one message. */
export function pushStatus(): void {
  if (pages.size === 0 || pushQueued) return
  pushQueued = true
  queueMicrotask(() => {
    pushQueued = false
    void companionStatus().then((status) => {
      for (const port of pages) post(port, { type: "status", status })
    })
  })
}

function isOwnPage(port: chrome.runtime.Port): boolean {
  const origin = `chrome-extension://${chrome.runtime.id}`
  const sender = port.sender
  return sender?.id === chrome.runtime.id && sender.url?.startsWith(`${origin}/`) === true
}

async function handle(port: chrome.runtime.Port, message: unknown): Promise<void> {
  const command = decodePageCommand(message)
  if (!command) return
  switch (command.type) {
    case "pair": {
      const result = await pairWithCode(command.code)
      post(port, { type: "pair.result", ok: result.ok, message: result.message })
      return
    }
    case "disconnect":
      await disconnect()
      return
    case "reconnect":
      reconnect()
      return
    case "settings": {
      const next = mergeSettings(await readSettings(), command.patch)
      await chrome.storage.local.set({ [STORAGE.settings]: next })
      await announceIdentity()
      pushStatus()
      return
    }
  }
}

export function installStatusPages(): void {
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== STATUS_PORT_NAME || !isOwnPage(port)) return
    pages.add(port)
    port.onDisconnect.addListener(() => pages.delete(port))
    port.onMessage.addListener((message) => {
      void handle(port, message).catch((error: unknown) => post(port, { type: "pair.result", ok: false, message: errorText(error) }))
    })
    pushStatus()
    // A page opening is a good moment to look for Nestor again (it may have just started and be waiting to pair).
    nudge()
  })
}
