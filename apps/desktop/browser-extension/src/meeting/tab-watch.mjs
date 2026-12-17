/* global chrome, URL, setInterval, clearInterval */
import { provider } from "./protocol.mjs";

// Discovery discloses provider counts only. Never forward URLs, meeting codes,
// window titles or browser tab identifiers to the renderer.
export async function candidates() {
  const tabs = await chrome.tabs.query({
    url: [
      "https://meet.google.com/*",
      "https://teams.microsoft.com/*",
      "https://teams.live.com/*",
      "https://teams.cloud.microsoft/*",
      "https://*.zoom.us/*",
      "https://*.zoom.com/*",
    ],
  });
  const counts = {};
  for (const tab of tabs) {
    if (tab.incognito || tab.discarded || !tab.url) continue;
    const app = provider(tab.url);
    const path = new URL(tab.url).pathname;
    if (
      !app ||
      !(app === "Meet"
        ? /^\/[a-z]{3}-[a-z]{4}-[a-z]{3}\/?$/i.test(path)
        : app === "Teams"
          ? /\/(?:meet|meetup-join|calling|meeting|light-meetings|pre-join)(?:\/|$)/i.test(
              path,
            ) || /\bmeeting\b/i.test(tab.title ?? "")
          : /^\/(?:wc|j|meeting)\//i.test(path))
    )
      continue;
    counts[app] = (counts[app] ?? 0) + 1;
  }
  return { counts };
}

export function listen(current, port, send, stop) {
  if (
    !current?.documentId ||
    port.sender?.tab?.id !== current.tabId ||
    port.sender.documentId !== current.documentId ||
    current.signals
  )
    return port.disconnect();
  current.signals = port;
  port.onDisconnect.addListener(stop);
  port.onMessage.addListener(({ revision, ended, data }) => {
    if (current.revision !== revision || current.settings?.paused !== false)
      return;
    if (ended) return stop();
    if (data?.type === "signals") send(data);
    if (
      data?.type === "participantAudio" &&
      current.audio &&
      current.settings.participantAudio &&
      current.settings.speakerNames
    )
      send(data);
  });
  if (current.settings) update(current);
}

export function update(current) {
  clearInterval(current.monitor);
  current.revision = (current.revision ?? 0) + 1;
  if (!current.signals) return;
  const settings = current.settings;
  current.signals.postMessage({
    settings: current.audio
      ? settings
      : { ...settings, participantAudio: false },
    revision: current.revision,
  });
  // Worker heartbeats also work for inactive tabs with throttled timers.
  if (!settings.paused)
    current.monitor = setInterval(() => current.signals.postMessage({}), 1000);
}

export async function documentView(current) {
  const tab = await chrome.tabs.get(current.tabId);
  if (tab.pendingUrl || tab.url !== current.url) throw new Error("Tab changed");
  const [result] = await chrome.scripting.executeScript({
    target: { tabId: current.tabId, documentIds: [current.documentId] },
    func: () => globalThis.nestorMeetingView?.() ?? {},
  });
  if (result?.documentId !== current.documentId)
    throw new Error("Document changed");
  return result.result;
}
