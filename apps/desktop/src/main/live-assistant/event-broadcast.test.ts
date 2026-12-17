import { EventEmitter } from "node:events";
import type { WebContents } from "electron";
import { expect, test, vi } from "vitest";
import { createEventBroadcast } from "./event-broadcast";

vi.mock("electron", () => ({
  BrowserWindow: {
    fromWebContents: (contents: { owner: unknown }) => contents.owner,
  },
}));

function subscriber(route: string, minimized = false) {
  const owner = Object.assign(new EventEmitter(), {
    isVisible: () => !minimized,
    isMinimized: () => minimized,
    isDestroyed: () => false,
    setContentProtection: vi.fn(),
    minimize: vi.fn(() => {
      minimized = true;
    }),
    restore: vi.fn(() => {
      minimized = false;
    }),
  });
  const contents = Object.assign(new EventEmitter(), {
    owner,
    send: vi.fn<(channel: string, payload: unknown) => void>(),
    getURL: () => "file:///app.html#" + route,
    isDestroyed: () => false,
  });
  return {
    owner,
    send: contents.send,
    contents: contents as unknown as WebContents,
    navigate(next: string) {
      route = next;
      contents.emit("did-navigate-in-page");
    },
  };
}

test("protection and minimize follow only the Live Assistant workspace", () => {
  const events = createEventBroadcast(true);
  const main = subscriber("/live-assistant");
  const popup = subscriber("/live-assistant/popup");
  const minimized = subscriber("/live-assistant", true);
  for (const entry of [main, popup, minimized]) events.add(entry.contents);
  expect(main.owner.setContentProtection).toHaveBeenCalledWith(true);
  events.minimize(true);
  events.minimize(false);
  expect(main.owner.restore).toHaveBeenCalledOnce();
  expect(minimized.owner.restore).not.toHaveBeenCalled();
  main.navigate("/job-finder");
  expect(main.owner.setContentProtection).toHaveBeenLastCalledWith(false);
  events.minimize(true);
  expect(main.owner.minimize).toHaveBeenCalledOnce();
  expect(popup.owner.minimize).not.toHaveBeenCalled();
  expect(popup.owner.setContentProtection).not.toHaveBeenCalled();
  main.navigate("/live-assistant?from=jobs");
  expect(main.owner.setContentProtection).toHaveBeenLastCalledWith(true);
  events.protect(false);
  expect(main.owner.setContentProtection).toHaveBeenLastCalledWith(false);
});

test("ending waits for the recording workspace and the matching call", async () => {
  const events = createEventBroadcast(false);
  const main = subscriber("/live-assistant");
  const popup = subscriber("/live-assistant/popup");
  events.add(main.contents);
  events.add(popup.contents);
  const done = vi.fn();
  const finishing = events.finishCapture("session").then(done);
  expect(main.send).toHaveBeenCalledOnce();
  expect(popup.send).not.toHaveBeenCalled();
  events.captureFinished(popup.contents, "session");
  events.captureFinished(main.contents, "old");
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(done).not.toHaveBeenCalled();
  events.captureFinished(main.contents, "session");
  await finishing;
  expect(done).toHaveBeenCalledOnce();
});

test("hide and restore target only that renderer and do not stop call events", () => {
  const events = createEventBroadcast(false);
  const main = subscriber("/live-assistant");
  const popup = subscriber("/live-assistant/popup");
  events.add(main.contents);
  events.add(popup.contents);
  popup.owner.minimize();
  popup.owner.emit("hide");
  popup.owner.emit("minimize");
  events.send({ type: "history" });
  popup.owner.restore();
  popup.owner.emit("restore");
  popup.owner.emit("show");
  expect(main.send).toHaveBeenCalledOnce();
  expect(popup.send.mock.calls.map(([, event]) => event)).toEqual([
    { type: "window-visibility", hidden: true },
    { type: "history" },
    { type: "window-visibility", hidden: false },
  ]);
});
