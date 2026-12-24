import { isJsonObject, type JsonObject } from "../shared/protocol";
import { fingerprint, provider, parseCommand } from "./protocol";
import {
  candidates,
  documentView,
  leftCall,
  likelyMeeting,
  listed,
  listen,
  update,
} from "./tab-watch";
import { countSwitches, sight, visibleFrame } from "./visible-tab";
import type {
  CaptureFailure,
  FromOffscreen,
  MeetingSession,
  MeetingView,
  TabCapture,
  TabSettings,
  ToDesktop,
  ToOffscreen,
  WantedTab,
} from "./types";

type Reply = Extract<ToDesktop, { type: "failed" | "image" | "unchanged" }>;

let transport: (id: string, payload: ToDesktop) => boolean;
/** The call in Nestor. While it is set, a toolbar click connects a meeting tab. */
let armed: { id: string; audio: boolean } | undefined;
let session: MeetingSession | undefined;
/** The tab last connected, so a reload goes back to it and not to another meeting. */
let previous: number | undefined;
let closing = Promise.resolve();

function send(value: ToDesktop) {
  if (session && !transport(session.id, value)) stopMeeting();
}

function toMedia(current: MeetingSession, message: ToOffscreen) {
  current.port!.postMessage(message);
}

/** Nestor or its call is gone. */
export function endMeetings(): void {
  armed = previous = undefined;
  stopMeeting();
}

/** `left`: the page itself says that its call is over. */
function stopMeeting(left?: true): void {
  const old = session;
  release();
  if (!old) return;
  if (left) leftCall(old.tabId);
  transport(old.id, { type: "closed", ...(left && { left }) });
}

function release(): void {
  const old = session;
  if (!old) return;
  session = undefined;
  clearTimeout(old.deadline);
  clearInterval(old.monitor);
  clearInterval(old.looking);
  clearTimeout(old.captureTimer);
  old.port?.disconnect();
  old.signals?.disconnect();
  badge(old, "", "");
  if (old.opening)
    closing = old.opening
      .then(() => chrome.offscreen.closeDocument())
      .catch(() => {});
}

function badge({ tabId }: MeetingSession, text: string, title: string) {
  void chrome.action.setBadgeText({ tabId, text }).catch(() => {});
  void chrome.action.setTitle({ tabId, title }).catch(() => {});
}

// The desktop can ask for "the meeting tab", or one of the listed meeting tabs,
// never for any other page, and no meeting tab is added to Job Finder's debugger or groups.
export async function meetingCommand(request: JsonObject): Promise<JsonObject> {
  const { id } = request;
  const command = isJsonObject(request.command) ? request.command : undefined;
  if (command?.type === "discover") return candidates();
  if (command?.type === "list") return listed();
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id))
    throw new Error("Invalid meeting.");
  if (command?.type === "arm") {
    if (typeof command.audio !== "boolean") throw new Error("Invalid meeting.");
    release();
    armed = { id, audio: command.audio };
    return { ok: true };
  }
  if (armed?.id !== id) throw new Error("Meeting ended.");
  if (command?.type === "stop") endMeetings();
  else if (command?.type === "release") release();
  else if (command?.type === "connect") {
    const tab = await likelyMeeting(command as WantedTab, previous);
    if (tab?.id === undefined) throw new Error("No meeting tab.");
    attach(tab.id, tab.url, "visible");
  } else {
    const parsed = parseCommand(JSON.stringify(command));
    if (!session?.started || !parsed)
      throw new Error("Invalid meeting command.");
    if (parsed.type === "settings") configure(session, parsed);
    else void capture(session, parsed);
  }
  return { ok: true };
}

/**
 * The toolbar click during a call. It connects this meeting tab, or adds what
 * only a click allows to one already connected. More clicks change nothing
 * while it connects or works: people press again, and Nestor has the button to
 * stop. Once it gives no pictures, a click connects it anew.
 */
export function meetingClick(tabId: number, url: string | undefined): boolean {
  if (!armed) return false;
  const same = session?.tabId === tabId && session.mode === "stream";
  if (same && !session?.broken) return true;
  return attach(tabId, url, "stream");
}

function attach(
  tabId: number,
  url: string | undefined,
  mode: MeetingSession["mode"],
) {
  const app = provider(url);
  if (!app || !armed) return false;
  release();
  const current: MeetingSession = {
    ...armed,
    mode,
    tabId,
    app,
    url,
    deadline: setTimeout(() => stopIf(current), 10000),
  };
  session = current;
  previous = tabId;
  void connect(current).catch(() => stopIf(current));
  return true;
}

function stopIf(current: MeetingSession, left?: true) {
  if (current === session) stopMeeting(left);
}

async function connect(current: MeetingSession) {
  await closing;
  if (current !== session) return;
  const { tabId, mode } = current;
  const tab = await chrome.tabs.get(tabId);
  if (
    (mode === "stream" && !tab.active) ||
    tab.incognito ||
    tab.pendingUrl ||
    tab.url !== current.url
  )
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
  if (mode === "visible") return started(current);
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
  if (current.port)
    toMedia(current, { type: "pause", paused: settings.paused });
  if (current.pending) reply(current, { type: "failed", id: current.pending });
  update(current);
  showState(current);
}

// LIVE is a promise that pictures work, so it waits for the first one.
function showState(current: MeetingSession) {
  const text = current.settings?.paused ? "II" : current.live ? "LIVE" : "";
  badge(
    current,
    text,
    current.mode === "stream"
      ? "Nestor can see this meeting"
      : "Let Nestor see and hear this meeting from any tab",
  );
}

function reply(current: MeetingSession, message: Reply) {
  if (session !== current || message.id !== current.pending) return;
  clearTimeout(current.captureTimer);
  current.pending = null;
  const live = message.type !== "failed";
  current.broken = !live && message.reason === "no-frame";
  if (live !== !!current.live) {
    if (live) current.live = true;
    else delete current.live;
    // Tell Nestor again once it can be seen.
    current.sight = undefined;
    showState(current);
  }
  send(message);
}

function fail(current: MeetingSession, reason: CaptureFailure) {
  if (!current.pending) return;
  reply(current, {
    type: "failed",
    id: current.pending,
    ...(current.request?.reasons ? { reason } : {}),
  });
}

const boxOf = (view: MeetingView | undefined) =>
  view?.media && "box" in view.media ? view.media : undefined;
const cropping = (current: MeetingSession) =>
  !!current.settings?.cropPresentation && !current.request?.whole;

function problemWith(
  current: MeetingSession,
  view: MeetingView | undefined,
): CaptureFailure | undefined {
  const crop = cropping(current);
  if (
    view?.media &&
    "loading" in view.media &&
    (crop || current.request?.sample)
  )
    return "loading";
  if (crop && !boxOf(view)) return "no-presentation";
}

// Meeting pages rebuild their layout when a share starts or a panel opens.
// Look again for a second before saying there is no presentation.
async function readyView(current: MeetingSession, id: string) {
  for (let attempt = 0; ; attempt++) {
    const view = await documentView(current);
    if (current !== session || current.pending !== id) return;
    const problem = problemWith(current, view);
    if (!problem) return { view };
    if (attempt === 3) return void fail(current, problem);
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}

// Subpixel layout shifts keep the same picture. A new share, or a crop over
// another part of the page, does not.
function steady(current: MeetingSession, after: MeetingView | undefined) {
  const before = current.frameView;
  if (before?.shareId !== after?.shareId) return false;
  if (!cropping(current)) return true;
  const was = boxOf(before)?.box,
    now = boxOf(after)?.box;
  return (
    !!was && !!now && was.every((edge, i) => Math.abs(edge - now[i]!) < 0.01)
  );
}

async function capture(current: MeetingSession, request: TabCapture) {
  if (current.pending || current.settings?.paused !== false)
    return send({ type: "failed", id: request.id });
  current.pending = request.id;
  current.request = request;
  current.retried = false;
  current.captureTimer = setTimeout(() => fail(current, "no-frame"), 3200);
  await captureFrame(current, request);
}

// A page can move once while its frame is read. Take that frame again.
function moved(current: MeetingSession) {
  if (current.retried || !current.request) return fail(current, "moved");
  current.retried = true;
  void captureFrame(current, current.request);
}

async function captureFrame(
  current: MeetingSession,
  { id, sample, since }: TabCapture,
) {
  try {
    const ready = await readyView(current, id);
    if (!ready) return;
    const crop = cropping(current) ? boxOf(ready.view) : undefined;
    current.frameView = ready.view;
    const frame = {
      id,
      ...(sample && { sample }),
      ...(since && { since }),
      crop,
    };
    if (current.mode === "stream")
      toMedia(current, { type: "capture", ...frame });
    else
      await fromMedia(
        current,
        await visibleFrame(current, frame).catch(
          () => ({ type: "failed", id, reason: "no-frame" }) as const,
        ),
      );
  } catch {
    if (current === session) stopMeeting();
  }
}

async function started(current: MeetingSession) {
  await documentView(current);
  if (session !== current) return;
  current.started = true;
  clearTimeout(current.deadline);
  const everywhere = current.mode === "stream";
  const meeting = await fingerprint(current.url);
  if (session !== current) return;
  send({
    type: "connected",
    app: current.app,
    everywhere,
    ...(meeting ? { meeting } : {}),
  });
  if (everywhere) return;
  // Nothing tells the worker that another window now covers this one.
  current.looking = setInterval(() => look(false), 1000);
  look();
}

// Say that the meeting can't be seen before a question needs the picture.
async function reportShowing(current: MeetingSession) {
  const state = await sight(current);
  if (current !== session || current.settings?.paused) return;
  const said = JSON.stringify(state);
  if (current.sight === said) return;
  current.sight = said;
  if (!state.showing) {
    delete current.live;
    showState(current);
  }
  send(state);
}
/** One look at a time, and one more when something changed meanwhile. */
function look(changed = true) {
  const current = session;
  if (!current?.started || current.mode !== "visible") return;
  if (current.settings?.paused) return;
  if (current.looks) {
    if (changed) current.looks = "again";
    return;
  }
  current.looks = "once";
  void reportShowing(current)
    .catch(() => {})
    .then(() => {
      const again = current.looks === "again";
      delete current.looks;
      if (again) look();
    });
}

async function fromMedia(current: MeetingSession, message: FromOffscreen) {
  if (current !== session) return;
  if (message.type === "ready") return started(current);
  if (current.settings?.paused !== false) return;
  if (message.type === "audio") {
    if (current.audio) send(message);
    return;
  }
  if (!current.pending || message.id !== current.pending) return;
  if (message.type === "failed")
    return message.reason === "moved"
      ? moved(current)
      : fail(current, message.reason ?? "no-frame");
  const after = await documentView(current);
  if (message.id !== current.pending) return;
  if (!steady(current, after)) return moved(current);
  reply(current, message);
}

function openMedia(port: chrome.runtime.Port) {
  const current = session;
  const stop = (left?: true) => {
    if (current) stopIf(current, left);
  };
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
  port.onDisconnect.addListener(() => stop());
  port.onMessage.addListener(
    (message) =>
      void fromMedia(current, message as FromOffscreen).catch(() => stop()),
  );
  chrome.tabCapture
    .getMediaStreamId({ targetTabId: current.tabId })
    .then((streamId) => {
      if (session === current)
        toMedia(current, { type: "start", streamId, audio: current.audio });
    })
    .catch(() => stop());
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
  chrome.tabs.onActivated.addListener(({ windowId }) => {
    countSwitches(windowId);
    look();
  });
  chrome.tabs.onAttached.addListener(() => look());
  chrome.tabs.onRemoved.addListener((id) => {
    if (session?.tabId === id) stopMeeting();
  });
  chrome.tabs.onReplaced.addListener((_, id) => {
    if (session?.tabId === id) stopMeeting();
  });
}
