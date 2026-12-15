import type {
  LiveAssistantSettings,
  LivePin,
  LivePopupCommand,
} from "@nestor/contracts";
import type { BrowserWindow, Rectangle } from "electron";
import { liveBounds, pinBounds } from "./popup-bounds";
import { createPopupLayer } from "./popup-layer";
import { applyTo, createWindow, load, rememberBounds } from "./popup-native";

type PopupSettings = LiveAssistantSettings["popup"];

export interface PopupWindow {
  readonly show: () => void;
  readonly toggle: () => void;
  readonly apply: (settings: PopupSettings) => void;
  readonly pin: (snapshot: LivePin) => void;
  readonly readPin: (sender: number) => LivePin | null;
  readonly hidden: () => boolean;
  readonly setHidden: (hidden: boolean) => void;
  readonly command: (sender: number, command: LivePopupCommand) => void;
  readonly suspendForCapture: () => () => void;
  readonly endCall: (closePins?: boolean) => void;
  readonly close: () => void;
}

interface PopupDeps {
  readonly currentDir: string;
  readonly settings: PopupSettings;
  readonly onBounds: (bounds: Rectangle) => void;
}

interface Entry {
  window: BrowserWindow;
  snapshot: LivePin | null;
  ready: boolean;
}

/** Actual visibility also depends on loading, layer visibility and screenshot capture. */
function createRegistry(deps: PopupDeps) {
  const entries = new Map<number, Entry>();
  const layer = createPopupLayer();
  let settings = deps.settings;
  let hidden = false;
  let capturing = false;
  let wanted = false;

  function sync({ window, snapshot, ready }: Entry) {
    if (!ready || window.isDestroyed()) return;
    const show = !hidden && !capturing && (snapshot !== null || wanted);
    if (show === window.isVisible()) return;
    if (show) window.showInactive();
    else window.hide();
  }
  function open(bounds: Rectangle, snapshot: LivePin | null) {
    const window = createWindow(deps.currentDir, bounds, !!snapshot);
    const id = window.webContents.id;
    const entry = { window, snapshot, ready: false };
    entries.set(id, entry);
    layer.track(window);
    window.once("closed", () => entries.delete(id));
    applyTo(window, settings);
    window.once("ready-to-show", () => {
      entry.ready = true;
      sync(entry);
    });
    load(window, deps.currentDir, !!snapshot);
    return window;
  }
  return {
    entries,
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
      settings = next;
      entries.forEach(({ window }) => applyTo(window, next));
    },
    setHidden(next: boolean) {
      hidden = next;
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

export function createPopupWindow(deps: PopupDeps): PopupWindow {
  let settings = deps.settings;
  const registry = createRegistry(deps);
  const { entries, layer } = registry;
  let live: BrowserWindow | null = null;
  function show() {
    if (registry.hidden()) return;
    registry.want(true);
    if (live) return;
    const window = registry.open(liveBounds(settings.bounds), null);
    live = window;
    rememberBounds(window, deps.onBounds);
    window.once("closed", () => {
      if (live !== window) return;
      live = null;
      registry.want(false);
    });
  }
  function closeWindows(includeLive: boolean) {
    for (const { window, snapshot } of entries.values()) {
      if ((snapshot || includeLive) && !window.isDestroyed()) window.destroy();
    }
  }
  return {
    show,
    toggle() {
      if (registry.hidden()) return;
      if (registry.wanted()) registry.want(false);
      else show();
    },
    command: (sender, command) => layer.command(sender, command),
    hidden: registry.hidden,
    setHidden: (hidden) => registry.setHidden(hidden),
    suspendForCapture: () => registry.suspendForCapture(),
    pin(snapshot) {
      const bounds = live?.getBounds() ?? liveBounds(settings.bounds);
      registry.open(pinBounds(bounds, entries.size - Number(!!live)), snapshot);
    },
    readPin: (id) => entries.get(id)?.snapshot ?? null,
    apply(next) {
      settings = next;
      registry.apply(next);
    },
    endCall(closePins = !settings.keepPinsAfterCall) {
      registry.want(false);
      if (closePins) closeWindows(false);
      registry.setHidden(false);
    },
    close() {
      closeWindows(true);
      registry.setHidden(false);
    },
  };
}
