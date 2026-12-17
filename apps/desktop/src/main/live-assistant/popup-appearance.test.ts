import {
  LiveAssistantSettingsPatchSchema,
  LivePopupCommandSchema,
} from "@nestor/contracts";
import { expect, test, vi } from "vitest";
import { windows, settings } from "./popup-fixture";
import { createPopupWindow } from "./popup-window";

const pin = { kind: "answer", title: "Sample", answer: "Test" } as const;
const pass = LivePopupCommandSchema.parse({ toolbar: "click-through" });
function setup() {
  vi.useFakeTimers();
  const popup = createPopupWindow({
    currentDir: "/test",
    settings,
    onBounds: vi.fn(),
  });
  popup.show();
  popup.pin(pin);
  for (const window of windows) window.emit("ready-to-show");
  const chat = windows[0]!,
    note = windows[1]!;
  return { popup, chat, note, id: chat.webContents.id };
}

test("dim opacity is bounded and updates existing and new windows", () => {
  expect(settings.dimOpacity).toBe(42);
  for (const dimOpacity of [19, 100.1, 101, 61.1])
    expect(
      LiveAssistantSettingsPatchSchema.safeParse({ popup: { dimOpacity } })
        .success,
    ).toBe(false);
  const { popup, chat, note, id } = setup();
  popup.command(id, "focus");
  for (const dimOpacity of [20, 100, 63]) {
    popup.apply({ ...settings, dimOpacity });
    expect(chat.setOpacity).toHaveBeenLastCalledWith(1);
    expect(note.setOpacity).toHaveBeenLastCalledWith(dimOpacity / 100);
  }
  popup.pin(pin);
  windows[2]!.emit("ready-to-show");
  expect(windows[2]!.setOpacity).toHaveBeenLastCalledWith(0.63);
  popup.close();
});

test("idle dimming shares one timer, wakes on activity and preserves manual focus", () => {
  const { popup, chat, note, id } = setup();
  expect(settings.autoDim).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
  popup.apply({ ...settings, autoDim: true });
  expect(vi.getTimerCount()).toBe(1);
  vi.advanceTimersByTime(9500);
  chat.webContents.emit("before-input-event");
  vi.advanceTimersByTime(900);
  expect(note.setOpacity).toHaveBeenLastCalledWith(1);
  vi.advanceTimersByTime(9100);
  expect(chat.setOpacity).toHaveBeenLastCalledWith(0.42);
  expect(note.setIgnoreMouseEvents).not.toHaveBeenCalled();
  note.webContents.emit("before-mouse-event");
  expect(chat.setOpacity).toHaveBeenLastCalledWith(1);
  popup.command(id, "focus");
  vi.advanceTimersByTime(10000);
  expect(chat.setOpacity).toHaveBeenLastCalledWith(0.42);
  chat.emit("focus");
  expect(note.setOpacity).toHaveBeenLastCalledWith(0.42);
  expect(chat.setOpacity).toHaveBeenLastCalledWith(1);
  popup.command(id, "restore");
  vi.advanceTimersByTime(10000);
  popup.apply(settings);
  expect(note.setOpacity).toHaveBeenLastCalledWith(1);
  expect(chat.webContents.listenerCount("before-mouse-event")).toBe(0);
  popup.apply({ ...settings, autoDim: true });
  popup.setHidden(true);
  expect(vi.getTimerCount()).toBe(0);
  popup.setHidden(false);
  expect(vi.getTimerCount()).toBe(1);
  popup.close();
  expect(vi.getTimerCount()).toBe(0);
});

test("click-through waits for usable controls, includes new pins and restores the dock", () => {
  const { popup, chat, note, id } = setup();
  popup.command(note.webContents.id, pass);
  popup.command(999, pass);
  expect(windows).toHaveLength(2);
  popup.command(id, pass);
  const controls = windows[2]!;
  expect(chat.setIgnoreMouseEvents).not.toHaveBeenCalled();
  controls.emit("ready-to-show");
  expect(chat.setIgnoreMouseEvents).not.toHaveBeenCalled();
  popup.command(controls.webContents.id, "read");
  expect(controls.visible).toBe(true);
  expect(controls.webContents.send).toHaveBeenCalledWith(
    "live-assistant:popup-view",
    "click-through",
  );
  expect(controls.setIgnoreMouseEvents).not.toHaveBeenCalled();
  popup.pin(pin);
  windows[3]!.emit("ready-to-show");
  popup.command(windows[3]!.webContents.id, "read");
  const resume = popup.suspendForCapture();
  expect(controls.visible).toBe(false);
  resume();
  expect(controls.visible).toBe(true);
  popup.command(999, "restore");
  for (const target of [chat, note, windows[3]!]) {
    expect(target.setOpacity).toHaveBeenLastCalledWith(0.42);
    expect(target.setIgnoreMouseEvents).toHaveBeenLastCalledWith(true);
    expect(target.setFocusable).toHaveBeenLastCalledWith(false);
  }
  popup.command(controls.webContents.id, "restore");
  expect(controls.destroyed).toBe(true);
  expect(chat.setFocusable).toHaveBeenLastCalledWith(true);
  expect(note.setIgnoreMouseEvents).toHaveBeenLastCalledWith(false);
  expect(note.setOpacity).toHaveBeenLastCalledWith(1);
  popup.close();
});

test("existing toolbar survives restore and closing it makes the windows interactive", () => {
  const { popup, chat, note, id } = setup();
  popup.command(id, { toolbar: "detach" });
  const controls = windows[2]!;
  popup.command(controls.webContents.id, "read");
  controls.emit("ready-to-show");
  popup.command(id, pass);
  popup.command(controls.webContents.id, "restore");
  expect(controls.visible).toBe(true);
  expect(note.setIgnoreMouseEvents).toHaveBeenLastCalledWith(false);
  popup.command(id, pass);
  controls.webContents.emit("render-process-gone");
  expect(controls.destroyed).toBe(true);
  expect(chat.setFocusable).toHaveBeenLastCalledWith(true);
  expect(note.setOpacity).toHaveBeenLastCalledWith(1);
  popup.close();
});

test("hotkeys, failed toolbar load and end with retained pins never strand a window", () => {
  const { popup, chat, note, id } = setup();
  popup.command(id, pass);
  windows[2]!.destroy();
  expect(chat.setIgnoreMouseEvents).not.toHaveBeenCalled();
  popup.command(id, pass);
  windows[3]!.emit("ready-to-show");
  popup.command(windows[3]!.webContents.id, "read");
  popup.toggle();
  expect(note.setIgnoreMouseEvents).toHaveBeenLastCalledWith(false);
  popup.toggle();
  popup.command(id, pass);
  windows[4]!.emit("ready-to-show");
  popup.command(windows[4]!.webContents.id, "read");
  popup.setHidden(true);
  popup.setHidden(false);
  expect(chat.setIgnoreMouseEvents).toHaveBeenLastCalledWith(false);
  popup.command(id, pass);
  windows[5]!.emit("ready-to-show");
  popup.command(windows[5]!.webContents.id, "read");
  popup.endCall(false);
  expect(note.visible).toBe(true);
  expect(note.setIgnoreMouseEvents).toHaveBeenLastCalledWith(false);
  expect(note.setFocusable).toHaveBeenLastCalledWith(true);
  popup.close();
});
