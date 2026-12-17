// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { captureSource } from "./capture-source";
import { resilientSource } from "./resilient-source";
vi.mock("./capture-source", () => ({ captureSource: vi.fn() }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});
function start(speaker: "me" | "them" = "me") {
  vi.useFakeTimers();
  const mediaDevices = new EventTarget();
  vi.stubGlobal("navigator", { mediaDevices });
  const open = vi.mocked(captureSource);
  open.mockImplementation(() => ({
    release: vi.fn(),
    finish: vi.fn(),
    setPause: vi.fn(),
  }));
  const report = vi.fn();
  const handle = resilientSource({
    sessionId: "abc",
    speaker,
    microphoneId: "usb",
    applicationId: "meeting",
    chunkSeconds: 2,
    streaming: true,
    waitForPauseMs: 700,
    report,
    send: vi.fn(),
  });
  const latest = () => open.mock.calls.at(-1)![0];
  const lost = (denied = false) => latest().report(speaker, "offline", denied);
  const change = () => mediaDevices.dispatchEvent(new Event("devicechange"));
  return { open, handle, latest, lost, change, report };
}
test("a reattached microphone keeps its id and latest pause; stale callbacks cannot stop the new device", () => {
  const { open, handle, latest, lost, change, report } = start();
  const old = latest();
  lost();
  handle.setPause(350);
  change();
  expect(latest()).toMatchObject({
    speaker: "me",
    microphoneId: "usb",
    waitForPauseMs: 350,
  });
  old.report("me", "late error");
  latest().heartbeat?.();
  expect(report).toHaveBeenLastCalledWith("me", "");
  vi.advanceTimersByTime(30000);
  expect(open).toHaveBeenCalledTimes(2);
  handle.release();
  lost();
  change();
  vi.runAllTimers();
  expect(open).toHaveBeenCalledTimes(2);
});
test("application recovery stays pinned, backs off and stops retrying", () => {
  const { open, handle, latest, lost, change } = start("them");
  for (const delay of [500, 1500, 4500, 13500]) {
    const prior = latest();
    lost();
    change();
    vi.advanceTimersByTime(delay - 1);
    expect(latest()).toBe(prior);
    vi.advanceTimersByTime(1);
    expect(latest()).not.toBe(prior);
    expect(latest().applicationId).toBe("meeting");
  }
  lost();
  vi.runAllTimers();
  expect(open).toHaveBeenCalledTimes(5);
  handle.release();
});
test("permission denial never causes another prompt", () => {
  const { lost, open, handle, change } = start();
  lost(true);
  change();
  vi.runAllTimers();
  expect(open).toHaveBeenCalledOnce();
  handle.release();
});
test("end and pause both cancel reconnect", async () => {
  for (const finish of [true, false]) {
    const { lost, open, handle, change } = start();
    lost();
    open.mockClear();
    if (finish) await handle.finish();
    else handle.release();
    change();
    vi.runAllTimers();
    expect(open).not.toHaveBeenCalled();
  }
});

test("microphone retries once after 250 ms and stays pinned without a device event", () => {
  const { open, latest, lost, handle } = start();
  lost();
  vi.advanceTimersByTime(249);
  expect(open).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(1);
  expect(open).toHaveBeenCalledTimes(2);
  expect(latest().microphoneId).toBe("usb");
  handle.release();
});
