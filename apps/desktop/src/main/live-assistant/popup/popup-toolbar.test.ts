import { test, expect, vi } from "vitest";
import { windows, settings } from "./popup-fixture";
import { createPopupWindow } from "./popup-window";
test("only controls detach, with the same capture and end lifecycle as the single chat", () => {
  const popup = createPopupWindow({
    currentDir: "/test",
    settings: { ...settings, hideFromScreenShare: true },
    onBounds: vi.fn(),
  });
  popup.show();
  const chat = windows[0]!;
  chat.emit("ready-to-show");
  const id = chat.webContents.id;
  popup.command(id, { toolbar: "detach" });
  popup.command(id, { toolbar: "detach" });
  expect(windows).toHaveLength(2);
  const controls = windows[1]!;
  controls.emit("ready-to-show");
  expect(controls.setContentProtection).toHaveBeenCalledWith(true);
  expect(controls.loadFile).toHaveBeenCalledWith(
    expect.stringMatching(/popup\.html$/),
    { hash: "/live-assistant/popup/toolbar" },
  );
  popup.command(controls.webContents.id, { toolbar: "collapse" });
  expect(chat.visible).toBe(false);
  expect(controls.visible).toBe(true);
  const resume = popup.suspendForCapture();
  expect(controls.visible).toBe(false);
  resume();
  expect(chat.visible).toBe(false);
  popup.show();
  expect(chat.visible).toBe(true);
  popup.command(id, { toolbar: "dock" });
  expect(controls.destroyed).toBe(true);
  expect(chat.destroyed).toBe(false);
  popup.command(id, { toolbar: "collapse" });
  popup.endCall();
  expect(windows.every((w) => w.destroyed)).toBe(true);
});
