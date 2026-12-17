// Nestor Browser Companion service worker: wires the relay connection, the debugger hub, Nestor's tabs, page status
// and the onboarding/settings pages together. Every listener is registered synchronously at startup, as MV3 requires
// for events to wake a suspended worker.

import { installMeetings, meetingClick, stopMeeting } from "../meeting/worker.mjs"
import { STORAGE } from "../shared/state"
import { connect, initConnection, isConnected, nudge, RECONNECT_ALARM, sendMeeting, setupReconnectAlarm } from "./connection"
import * as DebuggerHub from "./debugger-hub"
import { createNetQuiet, installNetQuietListeners } from "./net-quiet"
import {
  clearAllPageStatuses,
  forgetPageStatus,
  installPageStatusListeners,
  isWaiting,
  renderAllBadges,
  renderBadge,
} from "./page-status"
import {
  clearAllPersonSendWatches,
  forgetPersonSendWatch,
  installPersonSendListeners,
} from "./person-send"
import { createRpcHandlers, dispatchRpc } from "./rpc"
import { installStatusPages, pagesOpen, pushStatus } from "./status-pages"
import { installTabListeners, isNestorTab } from "./tabs"

const netQuiet = createNetQuiet({ isTracked: (tabId) => DebuggerHub.isAttached(tabId) })
const handlers = createRpcHandlers({ netQuiet })

DebuggerHub.setWaitingCheck(isWaiting)
DebuggerHub.onAttachmentsChanged(() => {
  renderAllBadges()
  pushStatus()
})
DebuggerHub.installDebuggerListeners()
installNetQuietListeners(netQuiet)
installPageStatusListeners()
installPersonSendListeners()
installStatusPages()
installMeetings(sendMeeting)
installTabListeners((tabId) => {
  netQuiet.forget(tabId)
  forgetPageStatus(tabId)
  forgetPersonSendWatch(tabId)
})

initConnection({
  handleRpc: (request) => dispatchRpc(handlers, request),
  statusChanged: pushStatus,
  pagesOpen,
  onLost: () => {
    stopMeeting()
    // Nestor is gone: its waiting cards and badges would promise a handover nobody receives. The attachments stay, so
    // a quick reconnect finds its tabs as they were.
    clearAllPageStatuses()
    clearAllPersonSendWatches()
  },
})

function openPage(page: "onboarding.html" | "settings.html"): void {
  void chrome.tabs.create({ url: chrome.runtime.getURL(page), active: true }).catch(() => undefined)
}

/**
 * The toolbar button. On a tab Nestor is using, the person takes it over at once (ADR 0034): the debugger detaches
 * and Nestor hears `user_takeover`. On a tab they took, it hands the tab back. Anywhere else it opens the companion's
 * page: onboarding before pairing, settings after.
 */
chrome.action.onClicked.addListener((tab) => {
  const tabId = tab.id
  void (async () => {
    if (tabId !== undefined && DebuggerHub.isAttached(tabId)) {
      await DebuggerHub.takeOver(tabId)
      await renderBadge(tabId)
      return
    }
    if (tabId !== undefined && DebuggerHub.isHeld(tabId)) {
      DebuggerHub.handBack(tabId)
      await renderBadge(tabId)
      return
    }
    if (tabId !== undefined && (await isNestorTab(tabId))) return openPage("settings.html")
    if (tabId !== undefined && meetingClick(tabId, tab.url)) return
    openPage(isConnected() ? "settings.html" : "onboarding.html")
  })()
})

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === RECONNECT_ALARM) nudge()
})

chrome.runtime.onInstalled.addListener((details) => {
  void setupReconnectAlarm()
  if (details.reason === "install") openPage("onboarding.html")
})

chrome.runtime.onStartup.addListener(() => {
  void setupReconnectAlarm()
})

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && STORAGE.settings in changes) pushStatus()
})

void setupReconnectAlarm()
void DebuggerHub.restore()
  .catch(() => undefined)
  .then(() => connect())
