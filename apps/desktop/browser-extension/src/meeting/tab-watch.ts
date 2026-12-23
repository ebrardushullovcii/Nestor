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

/** The pages of a call, as far as an address says so. */
const addresses: Record<MeetingApp, RegExp> = {
  Meet: /^\/[a-z]{3}-[a-z]{4}-[a-z]{3}\/?$/i,
  Teams:
    /\/(?:meet|meetup-join|calling|meeting|light-meetings|pre-join)(?:\/|$)/i,
  // Not /j/, which only starts the Zoom app, nor the page after a call.
  Zoom: /^\/(?:wc|meeting)\/(?!(?:leave|home)\b)/i,
};

/** The button that leaves a call, in the clients Teams serves. */
const TEAMS_LEAVE =
  '#hangup-button, [data-inp="hangup-button"], [data-tid="hangup-main-btn"]';
/** A page in a call answers at once. One the browser has put to sleep never does. */
const ANSWER_MS = 1000;

/** Teams often stays at /v2/ all the time: for the chat, the calendar and the call. */
async function inTeamsCall(tabId: number | undefined) {
  if (tabId === undefined) return false;
  const asked = chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    injectImmediately: true,
    args: [TEAMS_LEAVE],
    func: (leave: string) => !!document.querySelector(leave),
  });
  const silent = new Promise<[]>((done) =>
    setTimeout(() => done([]), ANSWER_MS),
  );
  const frames = await Promise.race([asked, silent]).catch(() => []);
  return frames.some(({ result }) => result);
}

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
  const pages = tabs.flatMap((tab) => {
    if (tab.incognito || tab.discarded || !tab.url) return [];
    const app = provider(tab.url);
    const path = new URL(tab.url).pathname;
    if (!app) return [];
    return [{ tab, app, named: addresses[app].test(path) }];
  });
  const calls = await Promise.all(
    pages.map(
      async ({ tab, app, named }) =>
        named || (app === "Teams" && (await inTeamsCall(tab.id))),
    ),
  );
  return pages.filter((_, index) => calls[index]);
}

/** For the person to choose from, only when they open that list: what each tab says on it. */
export async function listed() {
  const tabs = await meetingTabs();
  return {
    tabs: tabs.map(({ tab: { id, title = "" }, app }) => ({
      id: id ?? -1,
      app,
      title: title.slice(0, 300),
    })),
  };
}

// Discovery by itself discloses provider counts only, never URLs, meeting codes
// or titles.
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
  { app: only, lost, tab: chosen }: WantedTab,
  previous: number | undefined,
) {
  const tabs = (await meetingTabs())
    .filter(({ app }) => !only || app === only)
    .filter(({ tab }) => chosen === undefined || tab.id === chosen)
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
  post(signals, { settings, revision: current.revision });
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
