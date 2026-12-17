import {
  LIVE_ASSISTANT_CHANNELS,
  type LiveAssistantEvent,
  type LivePopupCommand,
} from "@nestor/contracts";
import { screen, type BrowserWindow } from "electron";
import type { createRegistry } from "./popup-registry";

function beside(window: BrowserWindow) {
  const b = window.getBounds();
  const area = screen.getDisplayMatching(b).workArea;
  const width = 52,
    height = Math.min(400, area.height);
  const right = b.x + b.width + 8;
  const left = right + width <= area.x + area.width ? right : b.x - width - 8;
  return {
    width,
    height,
    x: Math.max(area.x, Math.min(left, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(b.y, area.y + area.height - height)),
  };
}

// The native window can appear before React has mounted its restore control.
// Require both visibility and a subscribed renderer before releasing input.
function createRecoveryControl(registry: ReturnType<typeof createRegistry>) {
  const subscribed = new WeakSet<BrowserWindow>();
  let pending: BrowserWindow | undefined;
  function activate(window: BrowserWindow) {
    if (window !== pending || !subscribed.has(window) || !window.isVisible())
      return;
    pending = undefined;
    registry.layer.clickThrough(window);
  }
  return {
    watch(window: BrowserWindow) {
      window.once("ready-to-show", () => activate(window));
      window.webContents.once("render-process-gone", () => {
        if (!window.isDestroyed()) window.destroy();
      });
      window.once("closed", () => {
        if (window === pending) pending = undefined;
      });
    },
    read(window: BrowserWindow) {
      subscribed.add(window);
      activate(window);
    },
    request(window: BrowserWindow) {
      pending = window;
      activate(window);
    },
    cancel() {
      pending = undefined;
    },
  };
}

// Only the controls detach. Keep a single chat renderer and its local attachments.
export function createToolbar(
  registry: ReturnType<typeof createRegistry>,
  chat: () => BrowserWindow | null,
) {
  let controls: BrowserWindow | null = null;
  let collapsed = false;
  let temporary = false;
  const recovery = createRecoveryControl(registry);
  function publish(panel?: "settings" | "end") {
    const live = chat();
    if (!live) return;
    registry.suppress(live.webContents.id, collapsed);
    const event: LiveAssistantEvent = {
      type: "toolbar",
      layout: { detached: !!controls, collapsed, ...(panel ? { panel } : {}) },
    };
    for (const target of [live, controls])
      target?.webContents.send(LIVE_ASSISTANT_CHANNELS.event, event);
  }
  function detach(live: BrowserWindow) {
    if (controls) return controls;
    const window = registry.open(beside(live), "toolbar");
    controls = window;
    recovery.watch(window);
    window.once("closed", () => {
      if (controls !== window) return;
      controls = null;
      temporary = false;
      collapsed = false;
      publish();
    });
    return window;
  }
  function owns(id: number) {
    return chat()?.webContents.id === id || controls?.webContents.id === id;
  }
  function close() {
    collapsed = false;
    if (controls && !controls.isDestroyed()) controls.destroy();
  }
  return {
    close,
    restore() {
      recovery.cancel();
      if (temporary) close();
    },
    read(id: number) {
      if (controls?.webContents.id === id) recovery.read(controls);
      if (owns(id)) publish();
    },
    reveal() {
      if (collapsed) {
        collapsed = false;
        publish();
      }
    },
    command(
      id: number,
      action: Extract<LivePopupCommand, { toolbar: string }>["toolbar"],
    ) {
      const live = chat();
      if (!live || !owns(id)) return;
      if (action === "click-through") {
        if (live.webContents.id !== id || !live.isVisible()) return;
        if (!controls) temporary = true;
        recovery.request(detach(live));
      } else {
        recovery.cancel();
        temporary = false;
      }
      if (action === "dock") return close();
      if (action === "detach" || action === "collapse") detach(live);
      collapsed = action === "collapse";
      publish(action === "settings" || action === "end" ? action : undefined);
    },
  };
}
