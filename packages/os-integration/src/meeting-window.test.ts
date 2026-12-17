import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, expect, test, vi } from "vitest";
import {
  meetingWindows,
  watchMeeting,
  type MeetingLabels,
} from "./meeting-window";

const native = vi.hoisted(() => ({ spawn: vi.fn(), execFile: vi.fn() }));
vi.mock("node:child_process", () => native);

const target = { id: 32, pid: process.pid + 1, title: "Synthetic meeting" };
function helper() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null,
    signalCode: null,
    kill: vi.fn(),
  });
  native.spawn.mockReturnValueOnce(child);
  return child;
}
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

test("suggestions request passive discovery and retain only matching app metadata", async () => {
  const expected = { ...target, appId: "win.A5B0.3.422", appName: "Test" };
  native.execFile.mockImplementationOnce(
    (_file, _args, _options, callback: (error: null, data: Buffer) => void) => {
      callback(
        null,
        Buffer.from(
          JSON.stringify([
            { ...expected, other: "ignored" },
            { ...expected, pid: process.pid },
            { ...target, appId: "/local/file", appName: 1 },
            { ...target, title: "" },
          ]),
        ),
      );
      return {};
    },
  );
  await expect(meetingWindows("helper", true)).resolves.toEqual([
    expected,
    target,
  ]);
  expect(native.execFile).toHaveBeenCalledWith(
    "helper",
    ["passive", String(process.pid)],
    expect.anything(),
    expect.any(Function),
  );
});

test("watch has no fallback by default, waits for replies and stops on request", () => {
  vi.useFakeTimers();
  const child = helper();
  const receive = vi.fn<(sample: MeetingLabels) => void>();
  const stop = watchMeeting("helper", target, receive);
  expect(native.spawn).toHaveBeenCalledWith(
    "helper",
    ["watch"],
    expect.anything(),
  );
  expect(String(child.stdin.read(child.stdin.readableLength))).toBe(
    JSON.stringify(target) + "\nsample\n",
  );
  vi.advanceTimersByTime(1000);
  expect(child.stdin.read()).toBeNull();
  child.stdout.write(
    '{"labels":["Mira is speaking"],"captionName":"Sam","borderName":"Alex"}\n',
  );
  expect(receive).toHaveBeenCalledWith({ labels: ["Mira is speaking"] });
  vi.advanceTimersByTime(851);
  expect(String(child.stdin.read())).toBe("sample\n");
  stop();
  child.stdout.write('{"labels":[]}\n');
  child.emit("close");
  vi.advanceTimersByTime(5000);
  expect(child.kill).toHaveBeenCalledTimes(1);
  expect(receive).toHaveBeenCalledTimes(1);
});

test("opted-in signals prefer a single caption author and reject mixed or malformed names", () => {
  const child = helper();
  const receive = vi.fn<(sample: MeetingLabels) => void>();
  const stop = watchMeeting("helper", target, receive, {
    captionNames: true,
    visualSpeaker: true,
  });
  expect(native.spawn).toHaveBeenCalledWith(
    "helper",
    ["watch", "--caption-names", "--visual-speaker"],
    expect.anything(),
  );
  for (const sample of [
    { captionName: "Zoë", borderName: "Mira" },
    { borderName: "Sam" },
    { mixed: true, captionName: "Alex" },
    { mixed: true, activePair: ["Mira", "Sam"] },
    { mixed: true, activePair: ["Mira", "You"] },
    { captionName: "You", borderName: "Sam: transcript" },
  ])
    child.stdout.write(JSON.stringify({ labels: [], ...sample }) + "\n");
  expect(receive.mock.calls.map(([value]) => value)).toEqual([
    { labels: [], captionName: "Zoë" },
    { labels: [], borderName: "Sam" },
    { labels: [], mixed: true },
    { labels: [], mixed: true, activePair: ["Mira", "Sam"] },
    { labels: [], mixed: true },
    { labels: [] },
  ]);
  stop();
});

test("permission failures and unresponsive helpers terminate without retrying", () => {
  vi.useFakeTimers();
  const receive = vi.fn<(sample: MeetingLabels) => void>();
  const denied = helper();
  watchMeeting("helper", target, receive);
  denied.stdout.write('{"error":"access"}\n');
  expect(denied.kill).toHaveBeenCalledTimes(1);
  const timeout = helper();
  watchMeeting("helper", target, receive);
  vi.advanceTimersByTime(4000);
  expect(timeout.kill).toHaveBeenCalledTimes(1);
  expect(receive.mock.calls).toEqual([
    [{ error: "access" }],
    [{ error: "closed" }],
  ]);
});
