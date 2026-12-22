import {
  LIVE_ASSISTANT_CHANNELS,
  type LiveAssistantEvent,
  type LivePopupCommand,
} from "@nestor/contracts";
import { screen, type BrowserWindow } from "electron";
import { besideBounds } from "./popup-bounds";
import type { createRegistry } from "./popup-registry";
import { createRecoveryControl } from "./recovery-control";
import { createSettingsWindow } from "./settings-window";
import { stripMenu, STRIP } from "./strip-menu";

type Command = Extract<LivePopupCommand, { toolbar: string }>["toolbar"];

function beside(window: BrowserWindow) {
  const b = window.getBounds();
  const free = besideBounds(b, STRIP);
  if (free) return free;
  const area = screen.getDisplayMatching(b).workArea;
  return {
    ...STRIP,
    height: Math.min(STRIP.height, area.height),
    x: area.x,
    y: Math.max(area.y, Math.min(b.y, area.y + area.height - STRIP.height)),
  };
}

type Registry = ReturnType<typeof createRegistry>;

// Only the controls detach. Keep a single chat renderer and its local attachments.
export class PopupToolbar {
  private controls: BrowserWindow | null = null;
  private collapsed = false;
  private temporary = false;
  private readonly recovery: ReturnType<typeof createRecoveryControl>;
  private readonly menu = stripMenu(() => this.controls);
  private readonly settings: ReturnType<typeof createSettingsWindow>;
  constructor(
    private readonly registry: Registry,
    private readonly chat: () => BrowserWindow | null,
    private readonly openSettings: () => void,
  ) {
    this.recovery = createRecoveryControl(registry);
    this.settings = createSettingsWindow(registry, {
      anchor: () => this.window(),
      clear: () => this.controls,
      changed: () => this.publish(),
    });
  }
  /** The strip stands in for the popup while that is collapsed. */
  window() {
    return this.collapsed ? this.controls : this.chat();
  }
  private publish(panel?: "settings" | "end" | "notes") {
    const live = this.chat();
    if (!live) return;
    this.registry.suppress(live.webContents.id, this.collapsed);
    const side = this.menu.side();
    const event: LiveAssistantEvent = {
      type: "toolbar",
      layout: {
        detached: !!this.controls,
        collapsed: this.collapsed,
        ...(this.settings.open() ? { settings: true } : {}),
        ...(side ? { menu: side } : {}),
        ...(panel ? { panel } : {}),
      },
    };
    for (const target of [live, this.controls, this.settings.window()])
      target?.webContents.send(LIVE_ASSISTANT_CHANNELS.event, event);
  }
  private detach(live: BrowserWindow) {
    if (this.controls) return this.controls;
    this.settings.close();
    const window = this.registry.open(beside(live), "toolbar");
    this.controls = window;
    this.recovery.watch(window);
    window.on("blur", () => {
      if (this.menu.close()) this.publish();
    });
    window.once("closed", () => {
      if (this.controls !== window) return;
      this.menu.forget();
      this.controls = null;
      this.temporary = false;
      this.collapsed = false;
      this.publish();
    });
    return window;
  }
  owns(id: number) {
    return [this.chat(), this.controls, this.settings.window()].some(
      (window) => window?.webContents.id === id,
    );
  }
  private dock() {
    this.collapsed = false;
    if (this.controls && !this.controls.isDestroyed()) this.controls.destroy();
  }
  close() {
    this.settings.close();
    this.dock();
  }
  closeSettings() {
    this.settings.close();
  }
  restore() {
    this.recovery.cancel();
    if (this.temporary) this.dock();
  }
  read(id: number) {
    if (this.controls?.webContents.id === id) this.recovery.read(this.controls);
    if (this.owns(id)) this.publish();
  }
  reveal() {
    if (!this.collapsed) return;
    this.collapsed = false;
    this.publish();
  }
  private clickThrough(live: BrowserWindow) {
    if (!live.isVisible()) return;
    this.settings.close();
    if (!this.controls) this.temporary = true;
    this.recovery.request(this.detach(live));
    this.publish();
  }
  command(id: number, action: Command) {
    const live = this.chat();
    if (!live || !this.owns(id)) return;
    if (action === "menu") {
      this.menu.toggle();
      return this.publish();
    }
    this.menu.close();
    if (action === "all-settings") return this.openSettings();
    if (action === "click-through") return this.clickThrough(live);
    this.arrange(live, action);
  }
  private arrange(live: BrowserWindow, action: Command) {
    this.recovery.cancel();
    this.temporary = false;
    if (action === "dock") return this.dock();
    // Inside the popup only when neither side has room for its own window.
    if (action === "settings")
      return this.publish(this.settings.toggle() ? undefined : action);
    if (action !== "expand") this.settings.close();
    if (action === "detach" || action === "collapse") this.detach(live);
    this.collapsed = action === "collapse";
    this.publish(action === "end" || action === "notes" ? action : undefined);
  }
}
