import type { LiveAssistantSettings } from "@nestor/contracts";
import type { BrowserWindow, Rectangle } from "electron";
import { hidePopup, keepFocusedControl } from "../../setup/background-window";
import { setRendererHidden } from "../windows/event-broadcast";
import { createPopupLayer } from "./popup-layer";
import {
  applyTo,
  createWindow,
  keepPage,
  type PopupKind,
} from "./popup-native";
type PopupSettings = LiveAssistantSettings["popup"];
interface Entry {
  window: BrowserWindow;
  pinned: boolean;
  /** Seen also while the popup is hidden, until everything is. */
  stays: boolean;
  ready: boolean;
  suppressed?: boolean;
}

interface RegistryOptions {
  currentDir: string;
  settings: PopupSettings;
  /** A window was opened, shown, hidden or closed. */
  changed: () => void;
  /** A window kept crashing, so it was closed. */
  gaveUp: () => void;
}

/** Actual visibility also depends on loading and on the layer being hidden. */
export function createRegistry(deps: RegistryOptions) {
  const entries = new Map<number, Entry>();
  const layer = createPopupLayer(deps.settings);
  let settings = deps.settings;
  let hidden = false;
  let wanted = false;

  function sync({ window, pinned, stays, ready, suppressed }: Entry) {
    if (!ready || window.isDestroyed()) return;
    const show = !suppressed && !hidden && (stays || wanted);
    if (show === window.isVisible()) return;
    if (!pinned) setRendererHidden(window.webContents, !show);
    if (show) {
      keepFocusedControl(window);
      window.showInactive();
    } else hidePopup(window);
    deps.changed();
  }
  /** `chosen`: what the person wants, where this screen has no room for it. */
  function open(bounds: Rectangle, kind: PopupKind, chosen?: Rectangle) {
    const pinned = kind === "pinned";
    const window = createWindow(deps.currentDir, bounds, {
      kind,
      chosen,
    });
    const id = window.webContents.id;
    const stays = pinned || kind === "shortcuts";
    const entry = { window, pinned, stays, ready: false };
    entries.set(id, entry);
    layer.track(window, kind === "settings");
    window.once("closed", () => {
      entries.delete(id);
      deps.changed();
    });
    applyTo(window, settings);
    window.once("ready-to-show", () => {
      entry.ready = true;
      sync(entry);
    });
    keepPage(window, deps.currentDir, { kind, gaveUp: deps.gaveUp });
    deps.changed();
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
      const changed = settings.hideFromScreenShare !== next.hideFromScreenShare;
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
  };
}
