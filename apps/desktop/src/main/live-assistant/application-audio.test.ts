import { EventEmitter } from "node:events";
import type { WebContents } from "electron";
import type { LiveAssistant } from "@nestor/live-assistant";
import type { LiveAssistantEvent } from "@nestor/contracts";
import { afterEach, expect, test, vi } from "vitest";
import { startApplication, stopApplication } from "./application-audio";

type Callbacks = {
  audio: (samples: Float32Array) => void;
  error: (message: string) => void;
};
const { start, stop } = vi.hoisted(() => ({
  start:
    vi.fn<(file: string, id: string, callbacks: Callbacks) => () => void>(),
  stop: vi.fn(),
}));
vi.mock("electron", () => ({
  app: { isPackaged: false, getAppPath: () => "/example" },
}));
vi.mock("@nestor/os-integration", () => ({ captureApplicationAudio: start }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function fixture() {
  vi.stubGlobal("process", {
    ...process,
    platform: "darwin",
    getSystemVersion: () => "14.2",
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
  const core = {
    getState: () => ({
      session,
      settings: {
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
  return {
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
  const { core, sender, input } = view;
  expect(() =>
    startApplication(core, sender, { ...input, applicationId: "other" }),
  ).toThrow("selected call app");
  expect(start).not.toHaveBeenCalled();
  startApplication(core, sender, input);
  stopApplication(sender, "old-token");
  expect(stop).not.toHaveBeenCalled();
  view.pause();
  expect(stop).toHaveBeenCalledOnce();
  const second = fixture();
  startApplication(second.core, second.sender, input);
  second.leave();
  expect(stop).toHaveBeenCalledTimes(2);
});

test("a closed app reports the problem to the initiating workspace and releases the child", () => {
  const { core, sender, input, send } = fixture();
  startApplication(core, sender, input);
  const callbacks = start.mock.calls[0]![2];
  callbacks.error("App closed");
  expect(send).toHaveBeenCalledWith("live-assistant:capture-application", {
    token: "test",
    error: "App closed",
  });
  expect(stop).toHaveBeenCalledOnce();
  expect(start).toHaveBeenCalledOnce();
});
