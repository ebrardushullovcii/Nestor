import { EventEmitter } from "node:events";
import type { BrowserWindowConstructorOptions } from "electron";
import { LiveAssistantSettingsSchema } from "@nestor/contracts";
import { afterEach, vi } from "vitest";

export const windows: FakeWindow[] = [];
class FakeWindow extends EventEmitter {
  webContents = Object.assign(new EventEmitter(), {
    id: windows.length + 1,
    send: vi.fn(),
  });
  setIgnoreMouseEvents = vi.fn();
  setFocusable = vi.fn();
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
export const settings = {
  ...LiveAssistantSettingsSchema.parse({}).popup,
  groupPins: false,
};
