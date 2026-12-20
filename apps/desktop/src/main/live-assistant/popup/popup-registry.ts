import type { LiveAssistantSettings } from "@nestor/contracts";
import type { BrowserWindow, Rectangle } from "electron";
import { setRendererHidden } from "../event-broadcast";
import { createPopupLayer } from "./popup-layer";
import { applyTo, createWindow, load } from "./popup-native";
type PopupSettings = LiveAssistantSettings["popup"];
interface Entry {
  window: BrowserWindow;
  pinned: boolean;
  ready: boolean;
  suppressed?: boolean;
}

interface RegistryOptions {
  currentDir: string;
  settings: PopupSettings;
}

/** Actual visibility also depends on loading, layer visibility and screenshot capture. */
export function createRegistry(deps: RegistryOptions) {
  const entries = new Map<number, Entry>();
  const layer = createPopupLayer(deps.settings);
  let settings = deps.settings;
  let hidden = false;
  let capturing = false;
  let wanted = false;

  function sync({ window, pinned, ready, suppressed }: Entry) {
    if (!ready || window.isDestroyed()) return;
    const show = !suppressed && !hidden && !capturing && (pinned || wanted);
    if (show === window.isVisible()) return;
    if (!pinned) setRendererHidden(window.webContents, !show);
    if (show) window.showInactive();
    else window.hide();
    layer.visibility(window, show);
  }
  function open(bounds: Rectangle, kind: boolean | "toolbar") {
    const pinned = kind === true;
    const window = createWindow(deps.currentDir, bounds, {
      kind,
      onTop: settings.alwaysOnTop,
    });
    const id = window.webContents.id;
    const entry = { window, pinned, ready: false };
    entries.set(id, entry);
    layer.track(window);
    window.once("closed", () => entries.delete(id));
    applyTo(window, settings);
    window.once("ready-to-show", () => {
      entry.ready = true;
      sync(entry);
    });
    load(window, deps.currentDir, kind);
    return window;
  }
  return {
    entries,
    suppress(id: number, suppressed: boolean) {
      const entry = entries.get(id);
      if (entry) sync(Object.assign(entry, { suppressed }));
    },
    open,
    layer,
    hidden: () => hidden,
    wanted: () => wanted,
    want(next: boolean) {
      wanted = next;
      if (!next) layer.reset();
      entries.forEach(sync);
    },
    apply(next: PopupSettings) {
      const changed = displayChanged(settings, next);
      settings = next;
      layer.apply(next);
      if (!changed) return;
      entries.forEach(({ window }) => applyTo(window, next));
    },
    setHidden(next: boolean) {
      hidden = next;
      if (hidden) layer.reset();
      entries.forEach(sync);
    },
    suspendForCapture() {
      if (capturing) throw new Error("A screenshot is already in progress.");
      capturing = true;
      const restore = () => {
        capturing = false;
        entries.forEach(sync);
      };
      try {
        entries.forEach(sync);
        return restore;
      } catch (error) {
        restore();
        throw error;
      }
    },
  };
}

function displayChanged(old: PopupSettings, next: PopupSettings) {
  return (
    old.alwaysOnTop !== next.alwaysOnTop ||
    old.hideFromScreenShare !== next.hideFromScreenShare
  );
}
