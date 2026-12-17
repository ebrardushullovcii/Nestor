// The tabs Nestor opens: created in the background at about:blank, muted by default, and kept out of the person's
// way in a collapsed "Nestor" tab group (or a separate window, when they prefer that). Popups a Nestor tab opens join
// it and are reported, so Nestor can follow them.

import { isJsonObject, type JsonObject } from "../shared/protocol"
import { SESSION, TAB_GROUP_TITLE } from "../shared/state"
import * as DebuggerHub from "./debugger-hub"
import { readSettings } from "./identity"
import { isWaiting } from "./page-status"
import { CompanionError, emit, errorText } from "./link"

const GROUP_COLOR: chrome.tabGroups.Color = "blue"
/** How long tabs.create waits for its page to commit before answering anyway. */
const CREATE_COMMIT_TIMEOUT_MS = 15_000
/** How long a popup's first page may take to commit before Nestor hears of it anyway. */
const POPUP_COMMIT_TIMEOUT_MS = 5_000

/** Tabs Nestor opened, or popups of them, by id. */
const owned = new Set<number>()
const ownedGroups = new Set<number>()
// Report closure for manual handoffs, but leave the page and its popups to the person.
const personalHandoffs = new Set<number>()
let agentWindowId: number | undefined
let openingWindow: Promise<number> | undefined
let openingBackground: Promise<number> | undefined
const starters = new Map<number, number>()
const grouping = new Map<number, Promise<number>>()
let restored: Promise<void> | undefined
// Keep only the two most recently selected IDs in windows where we work.
const selections = new Map<number, { current: number; previous?: number }>()
const popupCommits = new Map<number, Promise<void>>()
const collapsedAtPress = new Map<number, number>()

// A script popup can expand a previously collapsed group before onCreatedNavigationTarget.
// Capture the actual preference at the click, including a person expanding it themselves.
export async function rememberPopupGroup(tabId: number): Promise<void> {
  collapsedAtPress.delete(tabId)
  if (!owned.has(tabId) || isWaiting(tabId) || DebuggerHub.isHeld(tabId)) return
  const tab = await chrome.tabs.get(tabId).catch(() => undefined)
  if (!tab || tab.active || !ownedGroups.has(tab.groupId)) return
  const group = await chrome.tabGroups.get(tab.groupId).catch(() => undefined)
  if (group?.collapsed) collapsedAtPress.set(tabId, group.id)
}

export async function waitForPopupCommit(tabId: number): Promise<void> {
  await popupCommits.get(tabId)
}

function restoreOwned(): Promise<void> {
  restored ??= chrome.storage.session
    .get([SESSION.ownedTabs, SESSION.ownedGroups, SESSION.personalHandoffs, SESSION.agentWindow])
    .then((stored) => {
      const tabs = stored[SESSION.ownedTabs]
      if (Array.isArray(tabs)) for (const tabId of tabs) if (typeof tabId === "number") owned.add(tabId)
      const personal = stored[SESSION.personalHandoffs]
      if (Array.isArray(personal)) for (const id of personal) if (typeof id === "number") personalHandoffs.add(id)
      const groups = stored[SESSION.ownedGroups]
      if (Array.isArray(groups)) for (const id of groups) if (typeof id === "number") ownedGroups.add(id)
      const windowId = stored[SESSION.agentWindow]
      if (typeof windowId === "number") agentWindowId = windowId
    })
    .catch(() => undefined)
  return restored
}

function persistOwned(): void {
  void chrome.storage.session
    .set({
      [SESSION.ownedTabs]: Array.from(owned),
      [SESSION.ownedGroups]: Array.from(ownedGroups),
      [SESSION.personalHandoffs]: Array.from(personalHandoffs),
      [SESSION.agentWindow]: agentWindowId ?? null,
    })
    .catch(() => undefined)
}

export async function isOwned(tabId: number): Promise<boolean> {
  await restoreOwned()
  return owned.has(tabId)
}

export function ownedCount(): number {
  return owned.size
}

/** Whether a tab is one Nestor works in: it opened it, or holds its debugger. */
export async function isNestorTab(tabId: number): Promise<boolean> {
  return DebuggerHub.isAttached(tabId) || (await isOwned(tabId))
}

// Multiple job sites can request their first tab in the same event loop turn.
function agentWindow(): Promise<number> {
  openingWindow ??= openAgentWindow().finally(() => { openingWindow = undefined })
  return openingWindow
}

async function openAgentWindow(): Promise<number> {
  await restoreOwned()
  if (agentWindowId !== undefined) {
    const existing = await chrome.windows.get(agentWindowId).catch(() => undefined)
    if (existing?.id !== undefined) return existing.id
  }
  const created = await chrome.windows.create({ url: "about:blank", focused: false, type: "normal" })
  if (created?.id === undefined) throw new CompanionError("Could not open Nestor's window.", "window_failed")
  agentWindowId = created.id
  const starter = created.tabs?.[0]?.id
  if (starter !== undefined) starters.set(created.id, starter)
  persistOwned()
  return created.id
}

// Chrome can keep the worker connected after its last normal window closed.
// Reuse the most recent normal window in this profile, even when Chrome is minimized.
function backgroundWindow(): Promise<number> {
  openingBackground ??= findOrOpenBackground().finally(() => { openingBackground = undefined })
  return openingBackground
}

async function findOrOpenBackground(): Promise<number> {
  const recent = await chrome.windows.getLastFocused({ windowTypes: ["normal"] }).catch(() => undefined)
  if (recent?.id !== undefined && recent.id >= 0 && recent.id !== agentWindowId) return recent.id
  const normal = await chrome.windows.getAll({ windowTypes: ["normal"] })
  const existing = normal.find(win => win.id !== undefined && win.id !== agentWindowId)
  if (existing?.id !== undefined) return existing.id
  if (recent?.id !== undefined && recent.id >= 0) return recent.id
  const created = await chrome.windows.create({ focused: false, type: "normal" })
  if (created?.id === undefined) throw new CompanionError("Could not open a browser window.", "window_failed")
  return created.id
}

/** The tab group titled `title` in `windowId`, created (collapsed) around `tabId` if there is none yet. */
export async function groupTab(tabId: number, title = TAB_GROUP_TITLE): Promise<number> {
  const tab = await chrome.tabs.get(tabId)
  // Only serialize the short group lookup and creation. The pages load concurrently.
  const prior = grouping.get(tab.windowId)
  const pending = (prior ?? Promise.resolve(0)).catch(() => 0).then(() => joinGroup(tab, tabId, title))
  grouping.set(tab.windowId, pending)
  try {
    return await pending
  } finally {
    if (grouping.get(tab.windowId) === pending) grouping.delete(tab.windowId)
  }
}

async function joinGroup(tab: chrome.tabs.Tab, tabId: number, title: string): Promise<number> {
  await restoreOwned()
  if (!owned.has(tabId) || DebuggerHub.isHeld(tabId)) return tab.groupId
  const groups = await chrome.tabGroups.query({ windowId: tab.windowId, title })
  // A person can have their own group named Nestor. Never take it over
  // just because the title is the same.
  const tabs = await chrome.tabs.query({ windowId: tab.windowId })
  if (tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE && !exclusivelyOwned(tab.groupId, tabs))
    return tab.groupId
  const existing = ownedGroup(groups, tabs)
  if (existing) {
    if (tab.groupId !== existing.id) await chrome.tabs.group({ tabIds: [tabId], groupId: existing.id })
    await placeGroupFirst(tab.windowId, existing.id)
    return existing.id
  }
  const groupId = await chrome.tabs.group({ tabIds: [tabId], createProperties: { windowId: tab.windowId } })
  // A group holding the window's active tab can't collapse; Nestor's tabs open in the background, so it usually can.
  await chrome.tabGroups.update(groupId, { title, color: GROUP_COLOR, collapsed: !tab.active }).catch(() =>
    chrome.tabGroups.update(groupId, { title, color: GROUP_COLOR }),
  )
  ownedGroups.add(groupId)
  persistOwned()
  await placeGroupFirst(tab.windowId, groupId)
  return groupId
}

function ownedGroup(groups: chrome.tabGroups.TabGroup[], tabs: chrome.tabs.Tab[]) {
  return groups.find(group => exclusivelyOwned(group.id, tabs))
}

function exclusivelyOwned(groupId: number, tabs: chrome.tabs.Tab[]): boolean {
  if (!ownedGroups.has(groupId)) return false
  const members = tabs.filter(tab => tab.groupId === groupId)
  return members.length > 0 && members.every(tab =>
    tab.id !== undefined && owned.has(tab.id) && !DebuggerHub.isHeld(tab.id))
}

// Chrome reserves the beginning of the strip for pinned tabs. Move the
// whole group after them, retaining its collapsed state and the active tab.
// Recheck when joining, rather than fighting a person's drag with a listener.
async function placeGroupFirst(windowId: number, groupId: number): Promise<void> {
  const tabs = await chrome.tabs.query({ windowId })
  const members = tabs.filter(tab => tab.groupId === groupId)
  if (!exclusivelyOwned(groupId, tabs)) return
  const first = tabs.filter(tab => tab.pinned).length
  // When multiple named task groups are in use, keep them together on the
  // left without swapping their order on every new tab.
  const start = Math.min(...members.map(tab => tab.index))
  if (start === first || (Number.isFinite(start) && tabs.every(tab =>
    tab.pinned || tab.index >= start || (tab.id !== undefined && owned.has(tab.id) && tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE)))) return
  // Chrome can refuse moves while a tab is being dragged. Keep the tab
  // grouped and try the placement again on the next join.
  await chrome.tabGroups.move(groupId, { index: first }).catch(() => undefined)
}

export async function ungroupTab(tabId: number): Promise<void> {
  if (!(await isOwned(tabId))) return
  const tab = await chrome.tabs.get(tabId)
  const tabs = await chrome.tabs.query({ windowId: tab.windowId })
  if (exclusivelyOwned(tab.groupId, tabs)) await chrome.tabs.ungroup([tabId])
}

const optionalBoolean = (value: unknown): boolean | undefined => (typeof value === "boolean" ? value : undefined)

export async function createTab(params: JsonObject): Promise<{ tabId: number; windowId: number }> {
  await restoreOwned()
  const settings = await readSettings()
  const url = typeof params.url === "string" && params.url.length > 0 ? params.url : undefined
  const separate = optionalBoolean(params.separateWindow) ?? settings.separateWindow
  const muted = optionalBoolean(params.muted) ?? settings.muteTabs
  const groupTitle = typeof params.group === "string" && params.group.trim() ? params.group.trim().slice(0, 60) : TAB_GROUP_TITLE
  const grouped = params.group !== false
  let windowId: number | undefined
  if (typeof params.windowOf === "number") windowId = (await chrome.tabs.get(params.windowOf).catch(() => undefined))?.windowId
  windowId ??= separate ? await agentWindow() : await backgroundWindow()
  const inAgentWindow = separate && windowId === agentWindowId
  // A person can start using a separate agent window too. Replace only
  // the blank starter we created, never a selected tab or a waiting form.
  let replaceStarter = false
  if (!selections.has(windowId) || starters.has(windowId)) {
    const [selected] = await chrome.tabs.query({ windowId, active: true }).catch(() => [])
    if (selected?.id !== undefined) {
      selections.set(windowId, { current: selected.id })
      replaceStarter = inAgentWindow && selected.id === starters.get(windowId) &&
        selected.url === "about:blank" && !selected.pendingUrl
    }
  }
  const tab = await chrome.tabs.create({ url: url ?? "about:blank", active: replaceStarter, windowId })
  if (tab.id === undefined) throw new CompanionError("Chrome did not return the new tab.", "tab_failed")
  const tabId = tab.id
  // Chromium cancels a navigation that hasn't committed yet when a debugger attaches to the tab, and Nestor attaches as
  // soon as this answers: so answer once the page has committed (or failed, or the wait ran out).
  const committed = url ? waitForCommit(tabId, CREATE_COMMIT_TIMEOUT_MS) : Promise.resolve()
  if (params.personalHandoff === true) {
    personalHandoffs.add(tabId)
    persistOwned()
    await committed
    return { tabId, windowId: tab.windowId }
  }
  owned.add(tabId)
  persistOwned()
  await chrome.tabs.update(tabId, { autoDiscardable: false, ...(muted ? { muted: true } : {}) }).catch(() => undefined)
  if (inAgentWindow) await closeStarterTab(tab.windowId, tabId)
  else if (grouped) await groupTab(tabId, groupTitle).catch(() => undefined)
  await committed
  return { tabId, windowId: tab.windowId }
}

/** Resolves when the tab's top frame commits a real page, fails to, or the tab closes; or after `timeoutMs`. */
function waitForCommit(tabId: number, timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    let done = false
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(timer)
      chrome.webNavigation.onCommitted.removeListener(onCommitted)
      chrome.webNavigation.onErrorOccurred.removeListener(onError)
      chrome.tabs.onRemoved.removeListener(onRemoved)
      resolve()
    }
    const onCommitted = (details: chrome.webNavigation.CommittedDetails) => {
      if (details.tabId === tabId && details.frameId === 0 && details.url !== "about:blank") finish()
    }
    // The initial blank document's load, aborted by the real navigation, reports an error too: only a failed real
    // page counts, or this would answer before the page commits.
    const onError = (details: chrome.webNavigation.ErrorOccurredDetails) => {
      if (details.tabId === tabId && details.frameId === 0 && details.url !== "about:blank") finish()
    }
    const onRemoved = (removed: number) => {
      if (removed === tabId) finish()
    }
    chrome.webNavigation.onCommitted.addListener(onCommitted)
    chrome.webNavigation.onErrorOccurred.addListener(onError)
    chrome.tabs.onRemoved.addListener(onRemoved)
    const timer = setTimeout(finish, timeoutMs)
    // The page may have committed before these listeners were added.
    void hasCommitted(tabId).then((already) => {
      if (already) finish()
    })
  })
}

/** Whether the tab already shows a committed page (not the initial blank document, no navigation pending). */
async function hasCommitted(tabId: number): Promise<boolean> {
  const tab = await chrome.tabs.get(tabId).catch(() => undefined)
  if (!tab) return true
  return !tab.pendingUrl && !!tab.url && tab.url !== "about:blank"
}

/** A new agent window opens with its own blank tab; drop it once Nestor's first tab is there. */
async function closeStarterTab(windowId: number, keep: number): Promise<void> {
  const starter = starters.get(windowId)
  if (starter === undefined || starter === keep) return
  starters.delete(windowId)
  const tab = await chrome.tabs.get(starter).catch(() => undefined)
  if (tab?.windowId === windowId && tab.url === "about:blank" && !tab.pendingUrl && !tab.active)
    await chrome.tabs.remove(starter).catch(() => undefined)
}

// A late create response may no longer have a desktop caller. Never
// reclaim a page someone selected or took over while Chrome was loading.
export async function discardUnclaimedTab(tabId: number): Promise<boolean> {
  const tab = await chrome.tabs.get(tabId).catch(() => undefined)
  if (!tab || tab.active || DebuggerHub.isAttached(tabId) || isWaiting(tabId)) return false
  return closeOwnedTab(tab, true)
}

async function closeOwnedTab(tab: chrome.tabs.Tab, onlyUnclaimed = false): Promise<boolean> {
  const tabId = tab.id
  if (tabId === undefined || !owned.has(tabId) || DebuggerHub.isHeld(tabId)) return false
  // Closing a saved group can leave a shortcut in Chrome. Ungroup our
  // own tabs first so the final removal dissolves the temporary group.
  if (ownedGroups.has(tab.groupId)) {
    const tabs = await chrome.tabs.query({ windowId: tab.windowId }).catch(() => [])
    const current = tabs.find(item => item.id === tabId)
    if (onlyUnclaimed && (current?.active || DebuggerHub.isAttached(tabId) || isWaiting(tabId))) return false
    if (current?.groupId === tab.groupId && exclusivelyOwned(tab.groupId, tabs))
      await chrome.tabs.ungroup([tabId]).catch(() => undefined)
  }
  if (onlyUnclaimed) {
    const latest = await chrome.tabs.get(tabId).catch(() => undefined)
    if (!latest || latest.active || DebuggerHub.isAttached(tabId) || isWaiting(tabId)) return false
  }
  if (!owned.has(tabId) || DebuggerHub.isHeld(tabId)) return false
  await chrome.tabs.remove(tabId)
  return true
}

export async function removeTab(tabId: number): Promise<void> {
  if (!(await isOwned(tabId))) return
  const tab = await chrome.tabs.get(tabId).catch(() => undefined)
  if (tab) await closeOwnedTab(tab)
}

export async function focusTab(tabId: number): Promise<{ windowId: number; title: string } | null> {
  const tab = await chrome.tabs.update(tabId, { active: true })
  if (!tab) return null
  const win = await chrome.windows.get(tab.windowId).catch(() => undefined)
  await chrome.windows.update(tab.windowId, {
    focused: true,
    ...(win?.state === "minimized" ? { state: "normal" } : {}),
  })
  return { windowId: tab.windowId, title: tab.title ?? "" }
}

export async function tabPages(tabIds: unknown): Promise<Record<string, { url: string; title: string }>> {
  const pages: Record<string, { url: string; title: string }> = {}
  if (!Array.isArray(tabIds)) return pages
  await Promise.all(
    tabIds.map(async (tabId) => {
      if (typeof tabId !== "number") return
      const tab = await chrome.tabs.get(tabId).catch(() => undefined)
      if (tab) pages[String(tabId)] = { url: tab.pendingUrl ?? tab.url ?? "", title: tab.title ?? "" }
    }),
  )
  return pages
}

export async function windowsList(): Promise<Array<{ id: number; focused: boolean }>> {
  const windows = await chrome.windows.getAll({ windowTypes: ["normal"] })
  return windows.flatMap((window) => (window.id === undefined ? [] : [{ id: window.id, focused: window.focused }]))
}

/** A popup (target=_blank, window.open) a Nestor tab opened: it belongs with Nestor's tabs. */
async function adoptPopup(details: chrome.webNavigation.CreatedNavigationTargetDetails): Promise<void> {
  const opener = details.sourceTabId
  if (!(await isOwned(opener)) || DebuggerHub.isHeld(opener) || isWaiting(opener)) return
  const id = details.tabId
  owned.add(id)
  persistOwned()
  // Report ownership immediately so a task that finishes while the popup
  // loads can still clean it up. Attaching is the only operation that must wait.
  const committed = waitForCommit(id, POPUP_COMMIT_TIMEOUT_MS)
  popupCommits.set(id, committed)
  void committed.finally(() => popupCommits.delete(id))
  emit({ event: "tab.popup", params: { openerTabId: opener, tabId: id, url: details.url } })
  const [tab, parent, settings] = await Promise.all([
    chrome.tabs.get(id).catch(() => undefined),
    chrome.tabs.get(opener).catch(() => undefined),
    readSettings(),
  ])
  if (!tab || !parent) return
  const collapsed = collapsedAtPress.get(opener)
  const sameWindow = parent.windowId === tab.windowId
  const shared = sameWindow && ownedGroups.has(parent.groupId) &&
    exclusivelyOwned(parent.groupId, await chrome.tabs.query({windowId: parent.windowId}))
  if (sameWindow && tab.active && !parent.active && !isWaiting(opener) && !DebuggerHub.isHeld(opener)) {
    const last = selections.get(tab.windowId)
    const previous = last?.current === id ? last.previous : last?.current
    if (previous !== undefined && previous !== opener && !owned.has(previous)) {
      const [prior, current] = await Promise.all([
        chrome.tabs.get(previous).catch(() => undefined),
        chrome.tabs.get(id).catch(() => undefined),
      ])
      // The person may already have moved on, or moved the tab to another window.
      if (prior?.windowId === tab.windowId && current?.active && current.windowId === prior.windowId)
        await chrome.tabs.update(previous, { active: true }).catch(() => undefined)
    }
  }
  await chrome.tabs.update(id, { autoDiscardable: false, ...(settings.muteTabs ? { muted: true } : {}) }).catch(() => undefined)
  if (shared && tab.groupId !== parent.groupId)
    await chrome.tabs.group({ tabIds: [id], groupId: parent.groupId }).catch(() => undefined)
  if (shared) await placeGroupFirst(parent.windowId, parent.groupId).catch(() => undefined)
  if (shared && collapsed === parent.groupId && !isWaiting(opener) && !DebuggerHub.isHeld(opener)) {
    const [current] = await chrome.tabs.query({ windowId: parent.windowId, active: true })
    if (current && current.groupId !== collapsed)
      await chrome.tabGroups.update(collapsed, { collapsed: true }).catch(() => undefined)
  }
}

export function installTabListeners(onClosed: (tabId: number) => void): void {
  chrome.tabGroups.onRemoved.addListener(({ id }) => {
    void restoreOwned().then(() => {
      if (ownedGroups.delete(id)) persistOwned()
    })
  })
  chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
    const selection = selections.get(windowId)
    if (selection && selection.current !== tabId)
      selections.set(windowId, { current: tabId, previous: selection.current })
  })
  chrome.webNavigation.onCreatedNavigationTarget.addListener((details) => {
    void adoptPopup(details).catch((error: unknown) => console.warn("Nestor: popup adoption failed", errorText(error)))
  })
  const closed = (tabId: number) => {
    void restoreOwned().then(() => {
      collapsedAtPress.delete(tabId)
      const nestor = owned.delete(tabId) || personalHandoffs.delete(tabId) ||
        DebuggerHub.isAttached(tabId) || DebuggerHub.isHeld(tabId)
      if (!nestor) return
      persistOwned()
      DebuggerHub.forgetTab(tabId)
      onClosed(tabId)
      emit({ event: "tab.closed", params: { tabId } })
    })
  }
  chrome.tabs.onRemoved.addListener((tabId) => closed(tabId))
  // A tab Chrome swaps for another (discard, prerender) gets a new id and no onRemoved for the old one.
  chrome.tabs.onReplaced.addListener((_added, removed) => closed(removed))
  chrome.windows.onRemoved.addListener((windowId) => {
    selections.delete(windowId)
    starters.delete(windowId)
    if (windowId !== agentWindowId) return
    agentWindowId = undefined
    persistOwned()
  })
}

export function readTabId(params: JsonObject, key = "tabId"): number {
  const value = params[key]
  if (typeof value !== "number" || !Number.isInteger(value)) throw new CompanionError(`${key} must be an integer`, "invalid_params")
  return value
}

export function readObject(params: JsonObject, key: string): JsonObject | undefined {
  const value = params[key]
  return isJsonObject(value) ? value : undefined
}
