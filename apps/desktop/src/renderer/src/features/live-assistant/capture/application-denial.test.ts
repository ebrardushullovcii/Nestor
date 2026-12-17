// @vitest-environment jsdom
import type { LiveApplicationPacket } from "@nestor/contracts";
import { afterEach, expect, test, vi } from "vitest";
import { resilientSource } from "./resilient-source";
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
test.each([true, false])(
  "native application audio retries only transient errors, denied %s",
  (denied) => {
    vi.useFakeTimers();
    const release = vi.fn(),
      report = vi.fn();
    const captureApplication = vi.fn<
      (
        input: unknown,
        listener: (packet: LiveApplicationPacket) => void,
      ) => () => void
    >(() => release);
    vi.stubGlobal("nestor", { liveAssistant: { captureApplication } });
    const source = resilientSource({
      sessionId: "call",
      speaker: "them",
      microphoneId: null,
      applicationId: "test.app",
      chunkSeconds: 3,
      streaming: true,
      waitForPauseMs: 800,
      send: vi.fn(),
      report,
    });
    captureApplication.mock.calls[0]![1]({
      token: "test",
      error: "Capture stopped",
      denied,
    });
    vi.advanceTimersByTime(30000);
    expect(captureApplication).toHaveBeenCalledTimes(denied ? 1 : 2);
    expect(release).toHaveBeenCalledOnce();
    source.release();
  },
);
