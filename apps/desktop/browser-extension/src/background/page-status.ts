// What Nestor is doing in each of its tabs, shown two ways: the toolbar badge (ON / RUN / WAIT) and, only while Nestor
// waits for the person, the in-page handoff card with its Continue button. The card's script (content.js) is injected
// on demand into Nestor's tabs only, never into every page the person visits.

import { isJsonObject, type PageStatus } from "../shared/protocol"
import * as DebuggerHub from "./debugger-hub"
import { emit } from "./link"

const CONTENT_SCRIPT = "content.js"
const NOTIFICATION_PREFIX = "nestor-waiting-"

const statuses = new Map<number, PageStatus>()
/** Badge text Nestor set explicitly (`action.setBadge`), which wins over the derived one. */
const badgeOverrides = new Map<number, string>()

export const pageStatusOf = (tabId: number): PageStatus | undefined => statuses.get(tabId)
export const isWaiting = (tabId: number): boolean => statuses.get(tabId)?.state === "waiting"

const BADGE_COLORS: Record<string, string> = {
  ON: "#3E5979",
  RUN: "#B7791F",
  WAIT: "#2563EB",
}

function derivedBadge(tabId: number): string {
  const status = statuses.get(tabId)
  if (status?.state === "waiting") return "WAIT"
  if (status?.state === "running") return "RUN"
  return DebuggerHub.isAttached(tabId) ? "ON" : ""
}

function titleFor(tabId: number, text: string): string {
  if (DebuggerHub.isHeld(tabId)) return "Nestor Browser Companion · You have this tab. Click to hand it back to Nestor."
  if (text === "WAIT") return "Nestor Browser Companion · Nestor is waiting for you on this page"
  if (text) return "Nestor Browser Companion · Nestor is using this tab. Click to take it over."
  return "Nestor Browser Companion"
}

export async function renderBadge(tabId: number): Promise<void> {
  const text = badgeOverrides.get(tabId) ?? derivedBadge(tabId)
  const color = BADGE_COLORS[text] ?? "#3E5979"
  await Promise.all([
    chrome.action.setBadgeText({ tabId, text }),
    chrome.action.setBadgeBackgroundColor({ tabId, color }),
    chrome.action.setBadgeTextColor({ tabId, color: "#FFFFFF" }),
    chrome.action.setTitle({ tabId, title: titleFor(tabId, text) }),
  ]).catch(() => undefined)
}

export function renderAllBadges(): void {
  const tabs = new Set<number>([...DebuggerHub.attachedTabs(), ...statuses.keys(), ...badgeOverrides.keys()])
  for (const tabId of tabs) void renderBadge(tabId)
}

export async function setBadge(tabId: number, text: string): Promise<void> {
  const clean = text.slice(0, 4)
  if (clean) badgeOverrides.set(tabId, clean)
  else badgeOverrides.delete(tabId)
  await renderBadge(tabId)
}

async function inject(tabId: number): Promise<void> {
  await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: [CONTENT_SCRIPT], injectImmediately: true }).catch(() => undefined)
}

/** Messages the tab's card script, injecting it first. Pages that refuse scripts (chrome://, the Web Store) get none. */
async function deliver(tabId: number, message: object): Promise<void> {
  try {
    await chrome.tabs.sendMessage(tabId, message, { frameId: 0 })
  } catch {
    await inject(tabId)
    await chrome.tabs.sendMessage(tabId, message, { frameId: 0 }).catch(() => undefined)
  }
}

export async function setPageStatus(tabId: number, status: PageStatus): Promise<void> {
  const previous = statuses.get(tabId)
  statuses.set(tabId, status)
  await renderBadge(tabId)
  if (status.state === "waiting") {
    await deliver(tabId, { action: "nestor.pageStatus.set", status })
    if (previous?.state !== "waiting") await notifyWaiting(tabId, status)
  } else {
    // Running shows only a quiet pill, and only in a page that already has the script.
    await chrome.tabs.sendMessage(tabId, { action: "nestor.pageStatus.set", status }, { frameId: 0 }).catch(() => undefined)
    await chrome.notifications.clear(NOTIFICATION_PREFIX + tabId).catch(() => false)
  }
}

export async function clearPageStatus(tabId: number): Promise<void> {
  const had = statuses.delete(tabId)
  await renderBadge(tabId)
  await chrome.notifications.clear(NOTIFICATION_PREFIX + tabId).catch(() => false)
  if (had) await chrome.tabs.sendMessage(tabId, { action: "nestor.pageStatus.clear" }, { frameId: 0 }).catch(() => undefined)
}

export function forgetPageStatus(tabId: number): void {
  statuses.delete(tabId)
  badgeOverrides.delete(tabId)
  void chrome.notifications.clear(NOTIFICATION_PREFIX + tabId).catch(() => false)
}

export async function clearAllPageStatuses(): Promise<void> {
  const tabs = Array.from(statuses.keys())
  await Promise.all(tabs.map((tabId) => clearPageStatus(tabId)))
  badgeOverrides.clear()
}

async function notifyWaiting(tabId: number, status: PageStatus): Promise<void> {
  const tab = await chrome.tabs.get(tabId).catch(() => undefined)
  if (!tab || tab.active) return
  await chrome.notifications
    .create(NOTIFICATION_PREFIX + tabId, {
      type: "basic",
      iconUrl: chrome.runtime.getURL("icons/icon-128.png"),
      title: "Nestor needs you",
      message: status.detail ? `${status.label}: ${status.detail}` : status.label,
      priority: 2,
    })
    .catch(() => undefined)
}

/** The person pressed Continue in the card. Only a real click in the top frame of a waiting tab counts. */
function onContinue(tabId: number): void {
  if (!isWaiting(tabId)) return
  DebuggerHub.handBack(tabId)
  emit({ event: "pageStatus.continue", params: { tabId } })
  void renderBadge(tabId)
}

export function installPageStatusListeners(): void {
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!isJsonObject(message) || sender.id !== chrome.runtime.id) return undefined
    const tabId = sender.tab?.id
    if (tabId === undefined || sender.frameId !== 0) return undefined
    if (message.action === "nestor.pageStatus.ready") {
      sendResponse({ status: statuses.get(tabId) ?? null })
      return undefined
    }
    if (message.action === "nestor.pageStatus.continue") {
      onContinue(tabId)
      sendResponse({ ok: true })
    }
    return undefined
  })
  // A navigation starts a document without the script: a tab still waiting on the person gets its card back.
  chrome.tabs.onUpdated.addListener((tabId, change) => {
    if (change.status === "complete" && isWaiting(tabId)) void inject(tabId)
    if (change.status === "loading" || change.status === "complete") void renderBadge(tabId)
  })
  chrome.notifications.onClicked.addListener((id) => {
    if (!id.startsWith(NOTIFICATION_PREFIX)) return
    const tabId = Number(id.slice(NOTIFICATION_PREFIX.length))
    if (!Number.isInteger(tabId)) return
    void chrome.tabs
      .update(tabId, { active: true })
      .then((tab) => (tab ? chrome.windows.update(tab.windowId, { focused: true }) : undefined))
      .catch(() => undefined)
    void chrome.notifications.clear(id).catch(() => false)
  })
}
