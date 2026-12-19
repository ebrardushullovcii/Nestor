import { afterEach, expect, test, vi } from "vitest";

import {
  LiveAssistantSettingsSchema,
  type LiveSession,
  type LiveTabCommand,
  LIVE_PCM_PACKET_SAMPLES,
  LIVE_TAB_AUDIO,
} from "@nestor/contracts";
import { MeetingWindow } from "./meeting-window";

const native = vi.hoisted(() => ({
  windows: vi.fn(() =>
    Promise.resolve([
      { id: 1, pid: 7, appId: "browser", title: "Meet – abc-defg-hij" },
      { id: 2, pid: 8, title: "Chat | Microsoft Teams" },
      { id: 3, pid: 9, title: "Zoom Meeting" },
    ]),
  ),
  watch: vi.fn(() => vi.fn()),
}));
vi.mock("electron", () => ({
  app: { getAppPath: () => "/app" },
}));
vi.mock("@nestor/os-integration", () => ({
  meetingWindows: native.windows,
  watchMeeting: native.watch,
}));
const session: LiveSession = {
  id: "call",
  title: "Demo",
  context: "",
  startedAt: new Date().toISOString(),
  endedAt: null,
  lineCount: 0,
  turnCount: 0,
  status: "active",
};
const active = { type: "session", session } as const;
const pause = {
  type: "session",
  session: { ...session, status: "paused" },
} as const;
const end = { type: "session", session: null } as const;

const settings = (questions = {}) =>
  LiveAssistantSettingsSchema.parse({
    capture: { systemAudio: true },
    questions,
  });
let meeting: MeetingWindow;
const changed = vi.fn();
const emitted = vi.fn();
function start(questions = {}) {
  meeting = new MeetingWindow();
  meeting.watch(settings(questions), emitted, changed);
  meeting.event(active);
}
afterEach(() => {
  meeting?.event(end);
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
test("opt-in discovery only offers matching titles and audio app ids without choosing or watching", async () => {
  vi.stubGlobal(
    "process",
    new Proxy(process, {
      get: (obj, key) =>
        key === "platform" ? "darwin" : (Reflect.get(obj, key) as unknown),
    }),
  );
  start();
  const apps = [
    { id: "browser", label: "Browser" },
    { id: "other", label: "Other" },
  ];
  expect(await meeting.suggestAudio(apps)).toEqual(apps);
  expect(native.windows).not.toHaveBeenCalled();
  meeting.event(end);
  meeting.event({
    type: "settings",
    settings: settings({ discoverMeetings: true }),
  });
  expect(await meeting.suggestAudio(apps)).toEqual([
    { ...apps[0], suggestedFor: "Meet" },
    apps[1],
  ]);
  meeting.event(active);
  await vi.waitFor(() => expect(meeting.choices().suggestions).toHaveLength(2));
  expect(native.windows).toHaveBeenLastCalledWith(expect.any(String), true);
  expect(meeting.selected()).toBe(false);
  const token = meeting.choices().suggestions[0]!.token;
  await meeting.list();
  meeting.select(token);
  expect(native.watch).not.toHaveBeenCalled();
  meeting.event({
    type: "settings",
    settings: settings({ speakerNames: true, captionNames: true }),
  });
  expect(native.watch).toHaveBeenLastCalledWith(
    expect.any(String),
    expect.objectContaining({ id: 1 }),
    expect.any(Function),
    expect.objectContaining({ captionNames: true, visualSpeaker: false }),
  );
  meeting.event(pause);
  expect(native.watch.mock.results[0]?.value).toHaveBeenCalledOnce();
  meeting.event(end);
  meeting.event(active);
  expect(() => meeting.select(token)).toThrow();
});

const channel = vi.hoisted(() => ({
  receive: vi.fn<(value: unknown) => void>(),
  send: vi
    .fn<(command: LiveTabCommand) => Promise<void>>()
    .mockResolvedValue(undefined),
  close: vi.fn(),
}));
vi.mock("../../services/browser/companion/load-companion-relay", () => ({
  loadCompanionRelay: () =>
    Promise.resolve({
      waitForMeetingBrowser: () => Promise.resolve(),
      openMeeting: (_id: string, receive: (data: unknown) => void) => {
        Object.assign(channel, { receive });
        return { ...channel, browserName: "Chrome" };
      },
    }),
}));
async function connect() {
  await meeting.tabAction("connect");
  channel.receive({ type: "connected", app: "Meet" });
  expect(channel.send).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: "settings", paused: false }),
  );
  return channel;
}
test("only one invitation, invalid frames and pause cancel selection, late responses are ignored", async () => {
  start();
  await meeting.tabAction("connect");
  expect(meeting.selected()).toBe(true);
  await expect(meeting.capture()).rejects.toThrow("Finish or cancel");
  channel.receive({ type: "connected", app: "Unknown" });
  expect(meeting.selected()).toBe(false);
  await meeting.tabAction("connect");
  meeting.event(pause);
  expect(channel.close).toHaveBeenCalledTimes(2);
  channel.receive({ type: "connected", app: "Meet" });
  expect(meeting.state()).toBeNull();
  expect(meeting.choices().pairingUntil).toBeNull();
});
test("audio is opt-in and stops on pause and source change", async () => {
  start();
  const receive = vi.fn<(samples: Float32Array) => void>();
  meeting.listenAudio(receive);
  const pcm = Buffer.alloc(LIVE_PCM_PACKET_SAMPLES * 2);
  pcm.writeInt16LE(-16384);
  const packet = { type: "audio", pcm: pcm.toString("base64") };
  await connect();
  channel.receive(packet);
  expect(receive).not.toHaveBeenCalled();
  meeting.select(null);
  meeting.event({
    type: "settings",
    settings: LiveAssistantSettingsSchema.parse({
      capture: { systemAudio: true, application: LIVE_TAB_AUDIO },
    }),
  });
  await connect();
  expect(channel.send).toHaveBeenCalledWith({ type: "arm", audio: true });
  channel.receive(packet);
  expect(receive.mock.calls[0]?.[0][0]).toBe(-0.5);
  meeting.event(pause);
  channel.receive(packet);
  meeting.event(active);
  meeting.event({ type: "settings", settings: settings() });
  channel.receive(packet);
  expect(receive).toHaveBeenCalledOnce();
  expect(meeting.state()?.disconnected).toBe(true);
});
function lastCapture() {
  const command = channel.send.mock.calls.at(-1)?.[0];
  if (command?.type !== "capture") throw new Error("Expected capture");
  return command;
}
test("one tab only, fresh labels, capture id matching, pause cancellation and disconnect protection", async () => {
  start({ visuals: "suggest", speakerNames: true, captionNames: true });
  await connect();
  expect(meeting.choices().pairingUntil).toBeNull();
  expect(meeting.state()).toMatchObject({
    kind: "tab",
    title: "Meet · Chrome tab",
  });
  channel.receive({
    type: "signals",
    labels: ["Ari is presenting"],
    captionName: "Mira",
  });
  await vi.waitFor(() => expect(meeting.sharing()).toBe(true));
  expect(meeting.state()?.speaker).toBe("Mira");
  const image = meeting.capture();
  const request = lastCapture();
  expect(request.type).toBe("capture");
  channel.receive({ type: "failed", id: crypto.randomUUID() });
  const jpeg = Buffer.from([255, 216, 255, 1, 255, 217]);
  channel.receive({
    type: "image",
    id: request.id,
    jpeg: jpeg.toString("base64"),
  });
  expect((await image).bytes).toEqual(jpeg);
  const late = expect(meeting.capture()).rejects.toThrow("No image");
  lastCapture();

  meeting.event(pause);
  await late;
  expect(channel.send).toHaveBeenLastCalledWith(
    expect.objectContaining({ paused: true }),
  );
  expect(meeting.sharing()).toBe(false);
  await expect(meeting.capture()).rejects.toThrow();

  meeting.event(active);
  expect(channel.send).toHaveBeenLastCalledWith(
    expect.objectContaining({ paused: false }),
  );
  channel.receive({ type: "closed" });
  await vi.waitFor(() => expect(meeting.state()?.disconnected).toBe(true));
  expect(meeting.selected()).toBe(true);
  await expect(meeting.capture()).rejects.toThrow("Reconnect");
  expect(changed).toHaveBeenCalledTimes(2);
  meeting.event(end);
  expect(meeting.selected()).toBe(false);
});
test("ending a call closes the connection, even while waiting for a screenshot", async () => {
  start();
  await connect();

  const capture = expect(meeting.capture()).rejects.toThrow();
  lastCapture();
  meeting.event(end);
  await capture;
  expect(channel.close).toHaveBeenCalledOnce();
  expect(meeting.state()).toBeNull();
});

test("following a tab requires a share, requests samples and invalidates recent attachments when the share ends", async () => {
  start({ visuals: "suggest", followShare: true });
  await connect();
  expect(meeting.state()?.viewCount).toBeUndefined();

  channel.receive({ type: "signals", labels: ["Ria is presenting"] });
  await vi.waitFor(() => expect(lastCapture()).toBeDefined());
  const request = lastCapture();
  expect(request).toMatchObject({ type: "capture", sample: true });
  expect(meeting.state()?.viewCount).toBe(0);
  const wait = expect(
    meeting.collect({ signal: new AbortController().signal, unfolding: false }),
  ).rejects.toThrow("stable view");
  await new Promise((resolve) => setTimeout(resolve, 450));
  channel.receive({ type: "signals", labels: [] });
  await wait;
  expect(meeting.state()?.viewCount).toBeUndefined();
  expect(changed).toHaveBeenCalledTimes(2);
  channel.receive({ type: "closed" });
});

test("cancel during Companion startup never arms a later call or allows a display capture", async () => {
  start();
  const selecting = meeting.tabAction("connect");
  expect(meeting.selected()).toBe(true);
  expect(meeting.choices().pairingUntil).toBeNull();
  await expect(meeting.capture()).rejects.toThrow("Finish or cancel");
  await selecting;
  expect(meeting.choices().pairingUntil).toBeGreaterThan(Date.now());
  await meeting.tabAction("cancel");
  channel.send.mockClear();
  const again = meeting.tabAction("connect");
  meeting.event(end);
  meeting.event(active);
  await again;
  expect(meeting.selected()).toBe(false);
  expect(channel.send).not.toHaveBeenCalled();
});

test("a Companion that predates meeting support does not leave an invitation active", async () => {
  start();
  channel.send.mockRejectedValueOnce(new Error("Unknown method"));
  await expect(meeting.tabAction("connect")).rejects.toThrow("Unknown method");
  expect(meeting.choices().pairingUntil).toBeNull();
  expect(channel.close).toHaveBeenCalledOnce();
});
