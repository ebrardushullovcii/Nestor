import { expect, test, vi } from "vitest";
import {
  LIVE_ASSISTANT_CHANNELS,
  type LiveCoachingBridge,
} from "@nestor/contracts";
const { expose, invoke } = vi.hoisted(() => ({
  expose:
    vi.fn<
      (
        key: string,
        value: { liveAssistant: Partial<LiveCoachingBridge> },
      ) => void
    >(),
  invoke: vi.fn(),
}));
vi.mock("electron", () => ({
  contextBridge: { exposeInMainWorld: expose },
  ipcRenderer: { invoke },
}));

test("the sandboxed popup forwards live interview actions and leaves preparation and history in the workspace", async () => {
  await import("./popup");
  const bridge = expose.mock.calls[0]![1].liveAssistant;
  const turn = { sessionId: "session", turnId: "turn" };
  const edit = { sessionId: "session", lineId: "line", name: "Alex" };
  const tick = { ...turn, part: 1, checked: true };
  const action = { ...turn, action: "shorter" as const };
  await bridge.markPart!(tick);
  await bridge.answerAction!(action);
  await bridge.editSpeaker!(edit);
  expect(invoke.mock.calls).toEqual([
    [LIVE_ASSISTANT_CHANNELS.markPart, tick],
    [LIVE_ASSISTANT_CHANNELS.answerAction, action],
    [LIVE_ASSISTANT_CHANNELS.editSpeaker, edit],
  ]);
  expect(bridge.practice).toBeUndefined();
  expect(bridge.draftEmail).toBeUndefined();
  expect(bridge.progress).toBeUndefined();
});

test("every popup method reaches its own channel, so no button is dead", async () => {
  await import("./popup");
  const bridge = expose.mock.calls[0]![1].liveAssistant;
  const renamed: Record<string, string> = { setPopupView: "popupView" };
  for (const [name, call] of Object.entries(bridge)) {
    if (name.startsWith("on")) continue;
    invoke.mockClear();
    await (call as (input?: unknown) => unknown)("input");
    const channel = renamed[name] ?? name;
    expect(invoke.mock.calls[0]?.[0], name).toBe(
      LIVE_ASSISTANT_CHANNELS[channel as keyof typeof LIVE_ASSISTANT_CHANNELS],
    );
  }
});
