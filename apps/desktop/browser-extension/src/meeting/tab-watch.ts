import { fingerprint, provider } from "./protocol";
import type {
  FromWatcher,
  MeetingApp,
  MeetingSession,
  MeetingView,
  ToDesktop,
  ToWatcher,
  WantedTab,
} from "./types";

async function meetingTabs() {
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
  return tabs.flatMap((tab) => {
    if (tab.incognito || tab.discarded || !tab.url) return [];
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
          : // Not /j/, which only starts the Zoom app, nor the page after a call.
            /^\/(?:wc|meeting)\/(?!(?:leave|home)\b)/i.test(path))
    )
      return [];
    return [{ tab, app }];
  });
}

// Discovery discloses provider counts only. Never forward URLs, meeting codes,
// window titles or browser tab identifiers to the renderer.
export async function candidates(): Promise<{
  counts: Partial<Record<MeetingApp, number>>;
}> {
  const counts: Partial<Record<MeetingApp, number>> = {};
  const seen = new Set<string>();
  for (const { app, tab } of await meetingTabs()) {
    // The same meeting in two tabs is one meeting.
    const meeting = await fingerprint(tab.url);
    if (meeting && seen.has(meeting)) continue;
    if (meeting) seen.add(meeting);
    counts[app] = (counts[app] ?? 0) + 1;
  }
  return { counts };
}

/** The tab it had, unless that now names another meeting, or one that names the same. */
async function sameMeeting(
  tab: chrome.tabs.Tab,
  { meeting }: NonNullable<WantedTab["lost"]>,
  previous: number | undefined,
) {
  const found = await fingerprint(tab.url);
  return found && meeting ? found === meeting : tab.id === previous;
}

async function wantedTabs(
  { app: only, lost }: WantedTab,
  previous: number | undefined,
) {
  const tabs = (await meetingTabs())
    .filter(({ app }) => !only || app === only)
    .map(({ tab }) => tab);
  if (!lost) return tabs;
  const same = await Promise.all(
    tabs.map((tab) => sameMeeting(tab, lost, previous)),
  );
  return tabs.filter((_, index) => same[index]);
}

/** With several meeting tabs open: the last one used here, with sound, showing, used last. */
export async function likelyMeeting(
  wanted: WantedTab,
  previous: number | undefined,
): Promise<chrome.tabs.Tab | undefined> {
  const rank = (tab: chrome.tabs.Tab) =>
    (tab.id === previous ? 4 : 0) +
    (tab.audible ? 2 : 0) +
    (tab.active ? 1 : 0);
  return (await wantedTabs(wanted, previous)).sort(
    (a, b) =>
      rank(b) - rank(a) || (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0),
  )[0];
}

export function listen(
  current: MeetingSession | undefined,
  port: chrome.runtime.Port,
  send: (data: ToDesktop) => void,
  stop: () => void,
): void {
  if (
    !current?.documentId ||
    port.sender?.tab?.id !== current.tabId ||
    port.sender?.documentId !== current.documentId ||
    current.signals
  )
    return port.disconnect();
  current.signals = port;
  port.onDisconnect.addListener(stop);
  port.onMessage.addListener((message) => {
    const { revision, ended, data } = message as FromWatcher;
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

function post(port: chrome.runtime.Port, message: ToWatcher) {
  port.postMessage(message);
}

export function update(current: MeetingSession): void {
  clearInterval(current.monitor);
  current.revision = (current.revision ?? 0) + 1;
  const signals = current.signals;
  if (!signals) return;
  const settings = current.settings!;
  post(signals, {
    settings: current.audio
      ? settings
      : { ...settings, participantAudio: false },
    revision: current.revision,
  });
  // Worker heartbeats also work for inactive tabs with throttled timers.
  if (!settings.paused)
    current.monitor = setInterval(() => post(signals, {}), 1000);
}

export async function documentView(
  current: MeetingSession,
): Promise<MeetingView | undefined> {
  const tab = await chrome.tabs.get(current.tabId);
  if (tab.pendingUrl || tab.url !== current.url) throw new Error("Tab changed");
  const [result] = await chrome.scripting.executeScript({
    target: { tabId: current.tabId, documentIds: [current.documentId!] },
    func: () => globalThis.nestorMeetingView?.() ?? {},
  });
  if (result?.documentId !== current.documentId)
    throw new Error("Document changed");
  return result!.result;
}
