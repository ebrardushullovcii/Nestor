import { EventEmitter } from "node:events";
import type { WebContents } from "electron";
import type { LiveAssistant } from "@nestor/live-assistant";
import { LIVE_TAB_AUDIO, type LiveAssistantEvent } from "@nestor/contracts";
import { afterEach, expect, test, vi } from "vitest";
import {
  finishApplication,
  startApplication,
  stopApplication,
} from "./application-audio";

type Callbacks = {
  audio: (samples: Float32Array) => void;
  error: (message: string, denied?: boolean) => void;
};
const { start, stop } = vi.hoisted(() => ({
  start:
    vi.fn<(file: string, id: string, callbacks: Callbacks) => () => void>(),
  stop: vi.fn(),
}));
vi.mock("electron", () => ({
  app: { isPackaged: false, getAppPath: () => "/example" },
}));
vi.mock(import("@nestor/os-integration"), async (original) => ({
  ...(await original()),
  captureApplicationAudio: start,
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function fixture(platform = "darwin", version = "14.2") {
  vi.stubGlobal("process", {
    ...process,
    platform,
    getSystemVersion: () => version,
  });
  start.mockReturnValue(stop);
  let url = "file:///app.html#/live-assistant";
  const send = vi.fn();
  const contents = Object.assign(new EventEmitter(), {
    getURL: () => url,
    isDestroyed: () => false,
    send,
  });
  const sender = contents as unknown as WebContents;
  const session = { id: "call", status: "active" };
  const input = {
    applicationId: "example.app",
    sessionId: "call",
    token: "test",
  };
  let emit: (event: LiveAssistantEvent) => void;
  const receiveAudio = vi.fn<LiveAssistant["receiveAudio"]>();
  const transcription = { streaming: false };
  const core = {
    receiveAudio,
    getState: () => ({
      session,
      settings: {
        transcription,
        capture: {
          systemAudio: true,
          application: { id: input.applicationId },
        },
      },
    }),
    subscribe(listener: typeof emit) {
      emit = listener;
      return () => undefined;
    },
  } as unknown as LiveAssistant;
  const listenAudio = vi.fn<
    (receive: (samples: Float32Array) => void) => () => void
  >(() => stop);
  return {
    receiveAudio,
    transcription,
    host: { core, meeting: { listenAudio } },
    sender,
    send,
    core,
    input,
    pause() {
      session.status = "paused";
      emit({ type: "session", session: null });
    },
    leave() {
      url = "file:///app.html#/job-finder";
      contents.emit("did-navigate-in-page");
    },
  };
}

test("capture requires the saved app and stops on pause or navigation", () => {
  const view = fixture();
  const { host, sender, input } = view;
  expect(() =>
    startApplication(host, sender, { ...input, applicationId: "other" }),
  ).toThrow("selected call app");
  expect(start).not.toHaveBeenCalled();
  startApplication(host, sender, input);
  stopApplication(sender, "old-token");
  expect(stop).not.toHaveBeenCalled();
  view.pause();
  expect(stop).toHaveBeenCalledOnce();
  const second = fixture();
  startApplication(second.host, second.sender, input);
  second.leave();
  expect(stop).toHaveBeenCalledTimes(2);
});

test("a closed app reports the problem to the initiating workspace and releases the child", () => {
  const { host, sender, input, send } = fixture();
  startApplication(host, sender, input);
  const callbacks = start.mock.calls[0]![2];
  callbacks.error("App closed");
  expect(send).toHaveBeenCalledWith("live-assistant:capture-application", {
    token: "test",
    error: "App closed",
  });
  expect(stop).toHaveBeenCalledOnce();
  expect(start).toHaveBeenCalledOnce();
});

test("Windows uses the selected process helper and never starts it on unsupported builds", () => {
  const old = fixture("win32", "10.0.19045");
  expect(() => startApplication(old.host, old.sender, old.input)).toThrow(
    "selected call app",
  );
  expect(start).not.toHaveBeenCalled();
  const current = fixture("win32", "10.0.22631");
  const { host, sender, input } = current;
  startApplication(host, sender, input);
  expect(start).toHaveBeenCalledWith(
    expect.stringMatching(/call-audio\.exe$/u),
    input.applicationId,
    expect.anything(),
  );
  current.pause();
  expect(stop).toHaveBeenCalledOnce();
});

test("tab audio uses only the companion stream, even without native app capture", () => {
  const view = fixture("win32", "10.0.19045");
  view.input.applicationId = LIVE_TAB_AUDIO.id;
  startApplication(view.host, view.sender, view.input);
  const samples = new Float32Array([0.1, -0.2]);
  view.host.meeting.listenAudio.mock.calls[0]![0](samples);
  expect(view.send).toHaveBeenCalledWith("live-assistant:capture-application", {
    token: "test",
    samples,
  });
  expect(start).not.toHaveBeenCalled();
  view.pause();
  expect(stop).toHaveBeenCalledOnce();
});

test("streaming tab audio bypasses the UI, pads only on End and ignores late samples", () => {
  const v = fixture();
  v.transcription.streaming = true;
  v.input.applicationId = LIVE_TAB_AUDIO.id;
  startApplication(v.host, v.sender, v.input);
  const write = v.host.meeting.listenAudio.mock.calls[0]![0];
  const frame = new Float32Array(512).fill(-0.5);
  for (let i = 0; i < 7; i++) write(frame);
  expect(v.send).toHaveBeenCalledExactlyOnceWith(
    "live-assistant:capture-application",
    { token: "test", active: true },
  );
  expect(v.receiveAudio).toHaveBeenCalledTimes(2);
  finishApplication("other");
  expect(stop).not.toHaveBeenCalled();
  finishApplication("call");
  finishApplication("call");
  write(frame);
  expect(v.receiveAudio).toHaveBeenCalledTimes(3);
  const tail = v.receiveAudio.mock.calls[2]![0];
  expect(tail).toMatchObject({
    sessionId: "call",
    speaker: "them",
    mimeType: "audio/pcm",
    endOfUtterance: false,
  });
  expect(new Int16Array(tail.bytes.buffer)).toEqual(
    new Int16Array(1536).fill(-16384, 0, 512),
  );
  expect(stop).toHaveBeenCalledOnce();
});

test("native streaming replacement rejects stale callbacks and pause drops the tail", () => {
  const v = fixture();
  v.transcription.streaming = true;
  startApplication(v.host, v.sender, v.input);
  const old = start.mock.calls[0]![2];
  startApplication(v.host, v.sender, { ...v.input, token: "new" });
  const next = start.mock.calls[1]![2];
  old.audio(new Float32Array(1536));
  old.error("late error");
  next.audio(new Float32Array(1536));
  next.audio(new Float32Array(512));
  v.pause();
  next.audio(new Float32Array(1536));
  finishApplication("call");
  expect(v.receiveAudio).toHaveBeenCalledOnce();
  expect(v.send).toHaveBeenCalledOnce();
  expect(stop).toHaveBeenCalledTimes(2);
});

test("a native permission denial is delivered to the initiating capture", () => {
  const { host, sender, input, send } = fixture();
  startApplication(host, sender, input);
  start.mock.calls[0]![2].error("Denied", true);
  expect(send).toHaveBeenCalledWith("live-assistant:capture-application", {
    token: "test",
    error: "Denied",
    denied: true,
  });
  expect(stop).toHaveBeenCalledOnce();
});
