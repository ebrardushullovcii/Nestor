import { isJsonObject, type JsonObject } from "../shared/protocol";
import { provider, parseCommand } from "./protocol";
import { candidates, documentView, listen, update } from "./tab-watch";
import type {
  FromOffscreen,
  MeetingSession,
  TabCapture,
  TabSettings,
  ToDesktop,
  ToOffscreen,
} from "./types";

type Reply = Extract<ToDesktop, { type: "failed" | "image" | "unchanged" }>;

let transport: (id: string, payload: ToDesktop) => boolean;
let session: MeetingSession | undefined;
let closing = Promise.resolve();

function send(value: ToDesktop) {
  if (session && !transport(session.id, value)) stopMeeting();
}

function toMedia(current: MeetingSession, message: ToOffscreen) {
  current.port!.postMessage(message);
}

export function stopMeeting(): void {
  const old = session;
  if (!old) return;
  session = undefined;
  clearTimeout(old.deadline);
  clearInterval(old.monitor);
  clearTimeout(old.captureTimer);
  old.port?.disconnect();
  old.signals?.disconnect();
  if (old.tabId !== undefined) {
    void chrome.action
      .setBadgeText({ tabId: old.tabId, text: "" })
      .catch(() => {});
    void chrome.action
      .setTitle({ tabId: old.tabId, title: "" })
      .catch(() => {});
  }
  if (old.opening)
    closing = old.opening
      .then(() => chrome.offscreen.closeDocument())
      .catch(() => {});
  transport(old.id, { type: "closed" });
}

// Only the toolbar gesture selects a tab. No URL or tab id from the desktop
// is accepted, and no meeting tab is added to Job Finder's debugger or groups.
export async function meetingCommand(request: JsonObject): Promise<JsonObject> {
  const { id } = request;
  const command = isJsonObject(request.command) ? request.command : undefined;
  if (command?.type === "discover") return candidates();
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id))
    throw new Error("Invalid meeting.");
  if (command?.type === "arm") {
    if (session || typeof command.audio !== "boolean")
      throw new Error("Meeting busy.");
    session = {
      id,
      audio: command.audio,
      deadline: setTimeout(stopMeeting, 120000),
    };
    return { ok: true };
  }
  if (!session || session.id !== id) throw new Error("Meeting ended.");
  if (command?.type === "stop") stopMeeting();
  else {
    const parsed = parseCommand(JSON.stringify(command));
    if (!session.started || !parsed)
      throw new Error("Invalid meeting command.");
    if (parsed.type === "settings") configure(session, parsed);
    else void capture(session, parsed);
  }
  return { ok: true };
}

export function meetingClick(tabId: number, url: string | undefined): boolean {
  if (!session) return false;
  if (session.tabId === tabId) {
    stopMeeting();
    return true;
  }
  const app = provider(url);
  if (!app || session.tabId !== undefined) return false;
  const current = session;
  Object.assign(current, { tabId, app, url });
  clearTimeout(current.deadline);
  current.deadline = setTimeout(stopMeeting, 10000);
  void connect(current).catch(() => {
    if (current === session) stopMeeting();
  });
  return true;
}

async function connect(current: MeetingSession) {
  await closing;
  if (current !== session) return;
  const tabId = current.tabId!;
  const tab = await chrome.tabs.get(tabId);
  if (!tab.active || tab.incognito || tab.pendingUrl || tab.url !== current.url)
    throw new Error("Meeting tab changed.");
  const [probe] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => true,
  });
  if (session !== current) return;
  if (!probe?.documentId) return stopMeeting();
  current.documentId = probe.documentId;
  await chrome.scripting.executeScript({
    target: { tabId, documentIds: [current.documentId] },
    files: ["meeting-watch.js"],
  });
  if (current !== session) return;
  current.opening = chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons: ["USER_MEDIA"],
    justification:
      "Capture only the meeting tab selected for this Nestor call.",
  });
  await current.opening;
}

function configure(current: MeetingSession, settings: TabSettings) {
  current.settings = settings;
  clearInterval(current.monitor);
  toMedia(current, { type: "pause", paused: settings.paused });
  if (current.pending) reply(current, { type: "failed", id: current.pending });
  update(current);
  const tabId = current.tabId!;
  void chrome.action
    .setBadgeText({ tabId, text: settings.paused ? "II" : "LIVE" })
    .catch(() => {});
  void chrome.action
    .setTitle({ tabId, title: "Disconnect this meeting from Nestor" })
    .catch(() => {});
}

function reply(current: MeetingSession, message: Reply) {
  if (session !== current || message.id !== current.pending) return;
  clearTimeout(current.captureTimer);
  current.pending = null;
  send(message);
}

async function capture(
  current: MeetingSession,
  { id, sample, since }: TabCapture,
) {
  if (current.pending || current.settings?.paused !== false)
    return send({ type: "failed", id });
  current.pending = id;
  current.captureTimer = setTimeout(
    () => reply(current, { type: "failed", id }),
    3200,
  );
  try {
    const view = await documentView(current);
    if (current !== session || current.pending !== id) return;
    const media = view?.media;
    const box = media && "box" in media ? media : undefined;
    if (
      (media && "loading" in media) ||
      (current.settings.cropPresentation && !box)
    )
      return reply(current, { type: "failed", id });
    const crop = current.settings.cropPresentation ? box : undefined;
    current.frameView = JSON.stringify(view);
    toMedia(current, {
      type: "capture",
      id,
      ...(sample && { sample }),
      ...(since && { since }),
      crop,
    });
  } catch {
    if (current === session) stopMeeting();
  }
}

async function fromMedia(current: MeetingSession, message: FromOffscreen) {
  if (current !== session) return;
  if (message.type === "ready") {
    await documentView(current);
    if (session !== current) return;
    current.started = true;
    clearTimeout(current.deadline);
    send({ type: "connected", app: current.app! });
    return;
  }
  if (current.settings?.paused !== false) return;
  if (message.type === "audio") {
    if (current.audio) send(message);
    return;
  }
  if (!current.pending || message.id !== current.pending) return;
  if (
    (message.type === "image" || message.type === "unchanged") &&
    JSON.stringify(await documentView(current)) !== current.frameView
  )
    return reply(current, { type: "failed", id: message.id });
  reply(current, message);
}

function openMedia(port: chrome.runtime.Port) {
  const current = session;
  function stop() {
    if (current === session) stopMeeting();
  }
  if (port.name === "meeting-signals")
    return listen(
      current,
      port,
      (data) => {
        if (session === current) send(data);
      },
      stop,
    );
  if (port.name !== "meeting-video") return;
  if (
    port.sender?.url !== chrome.runtime.getURL("offscreen.html") ||
    !current?.opening ||
    current.port
  )
    return port.disconnect();
  current.port = port;
  port.onDisconnect.addListener(stop);
  port.onMessage.addListener(
    (message) => void fromMedia(current, message as FromOffscreen).catch(stop),
  );
  chrome.tabCapture
    .getMediaStreamId({ targetTabId: current.tabId! })
    .then((streamId) => {
      if (session === current)
        toMedia(current, { type: "start", streamId, audio: current.audio });
    })
    .catch(stop);
}

export function installMeetings(
  sendToDesktop: (id: string, payload: ToDesktop) => boolean,
): void {
  transport = sendToDesktop;
  chrome.runtime.onConnect.addListener(openMedia);
  chrome.tabs.onUpdated.addListener((id, change) => {
    if (
      session?.tabId === id &&
      (change.status === "loading" || change.url || change.discarded)
    )
      stopMeeting();
  });
  chrome.tabs.onRemoved.addListener((id) => {
    if (session?.tabId === id) stopMeeting();
  });
  chrome.tabs.onReplaced.addListener((_, id) => {
    if (session?.tabId === id) stopMeeting();
  });
}
