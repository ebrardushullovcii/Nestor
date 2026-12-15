import { EventEmitter } from "node:events";
import type { BrowserWindowConstructorOptions } from "electron";
import { LiveAssistantSettingsSchema, LivePinSchema } from "@nestor/contracts";
import { afterEach, expect, test, vi } from "vitest";
import { createPopupWindow } from "./popup-window";

const windows: FakeWindow[] = [];
class FakeWindow extends EventEmitter {
  webContents = { id: windows.length + 1, send: vi.fn() };
  setOpacity = vi.fn();
  isVisible() {
    return this.visible;
  }
  visible = false;
  destroyed = false;
  setContentProtection = vi.fn();
  setAlwaysOnTop = vi.fn();
  loadURL = vi.fn().mockResolvedValue(undefined);
  loadFile = vi.fn().mockResolvedValue(undefined);
  removeMenu = vi.fn();
  constructor(readonly options: BrowserWindowConstructorOptions) {
    super();
    windows.push(this);
  }
  isDestroyed() {
    return this.destroyed;
  }
  getBounds() {
    return { width: 420, height: 560, x: 900, y: 24 };
  }
  showInactive() {
    this.visible = true;
  }
  hide() {
    this.visible = false;
  }
  destroy() {
    this.visible = false;
    this.destroyed = true;
    this.emit("closed");
  }
}
vi.mock("electron", () => {
  const display = { workArea: { x: 0, y: 0, width: 1400, height: 900 } };
  return {
    get BrowserWindow() {
      return FakeWindow;
    },
    screen: {
      getCursorScreenPoint: () => ({ x: 600, y: 400 }),
      getDisplayMatching: () => display,
      getPrimaryDisplay: () => display,
      getAllDisplays: () => [display],
    },
  };
});
afterEach(() => {
  windows.length = 0;
  vi.useRealTimers();
});
const settings = {
  ...LiveAssistantSettingsSchema.parse({}).popup,
  groupPins: false,
};
const pin = LivePinSchema.parse({
  kind: "answer",
  title: "Example question",
  answer: "A fixed answer.",
});

test("pins are independent, resizable and private to each requesting window", () => {
  vi.useFakeTimers();
  const onBounds = vi.fn();
  const popup = createPopupWindow({ currentDir: "/test", settings, onBounds });
  popup.show();
  popup.pin(pin);
  popup.pin({ ...pin, kind: "brief", title: "Brief" });
  expect(windows).toHaveLength(3);
  expect(windows[0]?.options.webPreferences?.preload).toMatch(/popup\.cjs$/);
  expect(windows[0]?.loadFile).toHaveBeenCalledWith(
    expect.stringMatching(/popup\.html$/),
    { hash: "/live-assistant/popup" },
  );
  expect(windows[0]?.options.webPreferences?.sandbox).toBe(true);
  expect(windows[1]?.options.webPreferences?.preload).toMatch(/pin\.cjs$/);
  expect(windows[1]?.options.webPreferences).toMatchObject({
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
  });
  expect(windows[1]?.loadFile).toHaveBeenCalledWith(
    expect.stringMatching(/pin\.html$/),
    { hash: "/live-assistant/popup/pinned" },
  );
  for (const target of windows) {
    expect(target.options.resizable).toBe(true);
    target.emit("ready-to-show");
    expect(target.visible).toBe(true);
  }
  const live = windows[0]!,
    first = windows[1]!,
    second = windows[2]!;
  expect(first.options.x).not.toBe(second.options.x);
  expect(popup.readPins(live.webContents.id)).toBeNull();
  expect(popup.readPins(first.webContents.id)?.notes[0]?.pin).toEqual(pin);
  expect(popup.readPins(second.webContents.id)?.notes[0]?.pin.title).toBe(
    "Brief",
  );
  first.emit("resize");
  vi.advanceTimersByTime(500);
  expect(onBounds).not.toHaveBeenCalled();
  live.emit("resize");
  vi.advanceTimersByTime(500);
  expect(onBounds).toHaveBeenCalledWith(live.getBounds());
  popup.toggle();
  expect(live.visible).toBe(false);
  expect(live.webContents.send).toHaveBeenLastCalledWith(
    "live-assistant:event",
    { type: "window-visibility", hidden: true },
  );
  expect(first.visible).toBe(true);
  popup.apply({ ...settings, hideFromScreenShare: true, alwaysOnTop: false });
  for (const target of windows) {
    expect(target.setContentProtection).toHaveBeenLastCalledWith(true);
    expect(target.setAlwaysOnTop).toHaveBeenLastCalledWith(
      false,
      "screen-saver",
    );
  }
  first.destroy();
  expect(popup.readPins(first.webContents.id)).toBeNull();
  expect(second.visible).toBe(true);
  popup.endCall();
  expect(second.destroyed).toBe(true);
  expect(live.destroyed).toBe(true);
  popup.close();
});

test("kept references outlast calls, while delayed loads cannot reopen the live popup", () => {
  const popup = createPopupWindow({
    currentDir: "/test",
    settings: { ...settings, keepPinsAfterCall: true },
    onBounds: vi.fn(),
  });
  popup.pin(pin);
  popup.show();
  popup.endCall();
  const reference = windows[0]!,
    live = windows[1]!;
  reference.emit("ready-to-show");
  live.emit("ready-to-show");
  expect(reference.visible).toBe(true);
  expect(live.visible).toBe(false);
  expect(live.destroyed).toBe(true);
  popup.show();
  const next = windows[2]!;
  next.emit("ready-to-show");
  expect(next.visible).toBe(true);
  popup.close();
  expect(windows.every((target) => target.destroyed)).toBe(true);
  expect(popup.readPins(reference.webContents.id)).toBeNull();
});

test("hiding the layer survives delayed loads and new answers and preserves individual visibility", () => {
  const popup = createPopupWindow({
    currentDir: "/test",
    settings,
    onBounds: vi.fn(),
  });
  expect(settings.hideFromScreenShare).toBe(true);
  popup.show();
  popup.pin(pin);
  popup.setHidden(true);
  const [live, reference] = windows;
  for (const window of windows) window.emit("ready-to-show");
  popup.show();
  expect(windows.every((window) => !window.visible)).toBe(true);
  popup.setHidden(false);
  expect(windows.every((window) => window.visible)).toBe(true);
  popup.toggle();
  popup.setHidden(true);
  popup.show();
  popup.setHidden(false);
  expect(live?.visible).toBe(false);
  expect(reference?.visible).toBe(true);
  popup.apply({ ...settings, keepPinsAfterCall: true });
  popup.setHidden(true);
  popup.endCall(true);
  expect(reference?.destroyed).toBe(true);
  expect(popup.hidden()).toBe(false);
  popup.close();
});

test("focus, dim and restore apply to every popup including new pins", () => {
  const popup = createPopupWindow({
    currentDir: "/test",
    settings,
    onBounds: vi.fn(),
  });
  popup.show();
  popup.pin(pin);
  const live = windows[0]!,
    reference = windows[1]!;
  for (const window of windows) window.emit("ready-to-show");
  popup.command(reference.webContents.id, "focus");
  expect(reference.setOpacity).toHaveBeenLastCalledWith(1);
  expect(reference.webContents.send).toHaveBeenLastCalledWith(
    "live-assistant:popup-view",
    "focused",
  );
  expect(live.setOpacity).toHaveBeenLastCalledWith(0.42);
  popup.command(999, "restore");
  expect(live.setOpacity).toHaveBeenLastCalledWith(0.42);
  popup.pin(pin);
  windows[2]!.emit("ready-to-show");
  expect(windows[2]!.setOpacity).toHaveBeenLastCalledWith(0.42);
  reference.destroy();
  expect(live.setOpacity).toHaveBeenLastCalledWith(1);
  popup.command(live.webContents.id, "dim");
  for (const window of [live, windows[2]!])
    expect(window.setOpacity).toHaveBeenLastCalledWith(0.42);
  popup.command(live.webContents.id, "restore");
  expect(windows[2]!.setOpacity).toHaveBeenLastCalledWith(1);
  popup.close();
});

test("capture respects new, loading, individually closed and hidden windows", () => {
  const popup = createPopupWindow({
    currentDir: "/test",
    settings,
    onBounds: vi.fn(),
  });
  popup.show();
  const live = windows[0]!;
  live.emit("ready-to-show");
  popup.pin(pin);
  const restore = popup.suspendForCapture();
  expect(live.visible).toBe(false);
  expect(() => popup.suspendForCapture()).toThrow("already in progress");
  popup.pin(pin);
  windows[1]!.emit("ready-to-show");
  windows[2]!.emit("ready-to-show");
  expect(windows.every((w) => !w.visible)).toBe(true);
  windows[2]!.destroy();
  popup.toggle();
  restore();
  expect(windows.map((w) => w.visible)).toEqual([false, true, false]);
  const again = popup.suspendForCapture();
  popup.setHidden(true);
  again();
  expect(windows.every((w) => !w.visible)).toBe(true);
  popup.close();
});

test("ending immediately after a resize saves the final bounds just once", () => {
  vi.useFakeTimers();
  const onBounds = vi.fn();
  const popup = createPopupWindow({ currentDir: "/test", settings, onBounds });
  popup.show();
  const live = windows[0]!;
  live.emit("resize");
  popup.endCall();
  expect(onBounds).toHaveBeenCalledWith(live.getBounds());
  vi.runAllTimers();
  expect(onBounds).toHaveBeenCalledTimes(1);
});

test("grouped pins share one window, detach independently and survive End by choice", () => {
  const popup = createPopupWindow({
    currentDir: "/test",
    settings: { ...settings, groupPins: true },
    onBounds: vi.fn(),
  });
  popup.pin(pin);
  popup.pin({ ...pin, title: "Second" });
  expect(windows).toHaveLength(1);
  const board = windows[0]!;
  board.emit("ready-to-show");
  const sender = board.webContents.id;
  const [first, second] = popup.readPins(sender)!.notes;
  expect(second?.pin.title).toBe("Second");
  popup.command(999, { pinId: first!.id, action: "close" });
  expect(popup.readPins(sender)?.notes).toHaveLength(2);
  popup.command(sender, { pinId: first!.id, action: "detach" });
  expect(windows).toHaveLength(2);
  expect(popup.readPins(sender)?.notes).toHaveLength(2);
  popup.command(sender, { pinId: first!.id, action: "detach" });
  expect(windows).toHaveLength(2);
  const floating = windows[1]!;
  floating.emit("ready-to-show");
  expect(popup.readPins(floating.webContents.id)).toMatchObject({
    grouped: false,
    notes: [{ pin }],
  });
  expect(popup.readPins(sender)?.notes).toEqual([second]);
  popup.endCall(false);
  expect(floating.visible && board.visible).toBe(true);
  popup.command(sender, { pinId: second!.id, action: "close" });
  expect(board.destroyed).toBe(true);
  expect(floating.visible).toBe(true);
  popup.close();
});
