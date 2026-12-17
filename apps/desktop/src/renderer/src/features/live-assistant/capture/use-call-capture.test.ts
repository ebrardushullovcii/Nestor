// @vitest-environment jsdom
import {
  LiveAssistantSettingsSchema,
  type LiveSession,
} from "@nestor/contracts";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { captureSource } from "./capture-source";
import { useCallCapture } from "./use-call-capture";
vi.mock("./capture-source", () => ({ captureSource: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

test.each([true, false])(
  "a pause change keeps both audio sources connected with streaming %s",
  (streaming) => {
    const session: LiveSession = {
      id: "current",
      status: "active",
      title: "Test",
      context: "",
      startedAt: "",
      endedAt: null,
      lineCount: 0,
      turnCount: 0,
    };
    const sources = Array.from({ length: 2 }, () => ({
      setPause: vi.fn(),
      release: vi.fn(),
      finish: vi.fn(),
    }));
    for (const source of sources)
      vi.mocked(captureSource).mockReturnValueOnce(source);
    vi.stubGlobal("nestor", {
      liveAssistant: { onFinishCapture: () => vi.fn() },
    });
    const { rerender, unmount } = renderHook(
      (ms: number) =>
        useCallCapture(
          session,
          LiveAssistantSettingsSchema.parse({
            capture: { microphone: true, systemAudio: true },
            transcription: { streaming },
            questions: { waitForPauseMs: ms },
          }),
          true,
        ),
      { initialProps: 850 },
    );
    rerender(300);
    expect(captureSource).toHaveBeenCalledTimes(2);
    for (const source of sources) {
      expect(source.setPause).toHaveBeenCalledWith(300);
      expect(source.release).not.toHaveBeenCalled();
    }
    unmount();
    for (const source of sources) expect(source.release).toHaveBeenCalledOnce();
  },
);

test.each([true, false])(
  "a new microphone leaves the remote recorder running, streaming %s",
  async (streaming) => {
    const session: LiveSession = {
      id: "call",
      status: "active",
      title: "Call",
      context: "",
      startedAt: "",
      endedAt: null,
      lineCount: 0,
      turnCount: 0,
    };
    const sources = Array.from({ length: 3 }, () => ({
      release: vi.fn(),
      finish: vi.fn(),
      setPause: vi.fn(),
    }));
    for (const source of sources)
      vi.mocked(captureSource).mockReturnValueOnce(source);
    let finish: (id: string) => Promise<void>;
    vi.stubGlobal("nestor", {
      liveAssistant: {
        onFinishCapture: (fn: typeof finish) => {
          finish = fn;
          return vi.fn();
        },
      },
    });
    const { rerender } = renderHook(
      (microphoneId: string) =>
        useCallCapture(
          session,
          LiveAssistantSettingsSchema.parse({
            capture: { microphoneId },
            transcription: { streaming },
          }),
          true,
        ),
      { initialProps: "first" },
    );
    rerender("second");
    expect(captureSource).toHaveBeenCalledTimes(3);
    expect(sources[0]!.release).toHaveBeenCalledOnce();
    expect(sources[1]!.release).not.toHaveBeenCalled();
    expect(vi.mocked(captureSource).mock.calls[2]![0]).toMatchObject({
      speaker: "me",
      microphoneId: "second",
    });
    await finish!("call");
    expect(sources.map((s) => s.finish.mock.calls.length)).toEqual([0, 1, 1]);
  },
);
