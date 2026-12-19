import type {
  LiveAssistantSettings,
  LivePin,
  LivePinGroup,
  LivePopupCommand,
} from "@nestor/contracts";
import type { BrowserWindow, Rectangle } from "electron";
import { createRegistry } from "./popup-registry";
import { createPinWindows } from "./pin-windows";
import { liveBounds, pinBounds } from "./popup-bounds";
import { createToolbar } from "./popup-toolbar";
import { rememberBounds } from "./popup-native";

type PopupSettings = LiveAssistantSettings["popup"];

export interface PopupWindow {
  readonly isLive: (sender: number) => boolean;
  readonly show: () => void;
  readonly toggle: () => void;
  readonly apply: (settings: PopupSettings) => void;
  readonly pin: (snapshot: LivePin) => void;
  readonly readPins: (sender: number) => LivePinGroup | null;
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

export function createPopupWindow(deps: PopupDeps): PopupWindow {
  let settings = deps.settings;
  const registry = createRegistry(deps);
  const { entries, layer } = registry;
  let live: BrowserWindow | null = null;
  const toolbar = createToolbar(registry, () => live);
  let flushBounds: (() => void) | undefined;
  const pins = createPinWindows((grouped) => {
    const bounds = live?.getBounds() ?? liveBounds(settings.bounds);
    return registry.open(
      pinBounds(bounds, entries.size - Number(!!live), grouped),
      true,
    );
  });
  function show() {
    if (registry.hidden()) return;
    registry.want(true);
    if (live) return;
    const window = registry.open(liveBounds(settings.bounds), false);
    live = window;
    flushBounds = rememberBounds(window, deps.onBounds);
    window.once("closed", () => {
      if (live !== window) return;
      live = null;
      toolbar.close();
      flushBounds = undefined;
      registry.want(false);
    });
  }
  function closeWindows(closePins: boolean) {
    for (const { window, pinned } of entries.values()) {
      if ((!pinned || closePins) && !window.isDestroyed()) window.destroy();
    }
  }
  return {
    isLive: (sender) => live?.webContents.id === sender,
    show() {
      show();
      toolbar.reveal();
    },
    toggle() {
      if (registry.hidden()) return;
      if (registry.wanted()) {
        toolbar.restore();
        registry.want(false);
      } else show();
    },
    command(sender, command) {
      if (typeof command === "object" && "toolbar" in command)
        return toolbar.command(sender, command.toolbar);
      if (command === "read") toolbar.read(sender);
      if (command === "restore" && entries.has(sender)) toolbar.restore();
      if (typeof command === "object" && "pinId" in command)
        pins.command(sender, command);
      else layer.command(sender, command);
    },
    hidden: registry.hidden,
    setHidden(hidden) {
      if (hidden) toolbar.restore();
      registry.setHidden(hidden);
    },
    suspendForCapture: () => registry.suspendForCapture(),
    pin: (snapshot) => pins.add(snapshot, settings.groupPins),
    readPins: (id) => pins.read(id),
    apply(next) {
      settings = next;
      registry.apply(next);
    },
    endCall(closePins = !settings.keepPinsAfterCall) {
      registry.want(false);
      flushBounds?.();
      closeWindows(closePins);
      registry.setHidden(false);
    },
    close() {
      closeWindows(true);
      registry.setHidden(false);
    },
  };
}
