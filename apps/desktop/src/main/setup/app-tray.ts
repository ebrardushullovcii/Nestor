import {
  app,
  Menu,
  nativeImage,
  Tray,
  type MenuItemConstructorOptions,
} from "electron";
import type { LiveSoundState } from "@nestor/contracts";
import { resolveBrandIconPaths } from "./brand-icons";

/** The running call, as far as the menu needs it. */
export interface TrayCall {
  /** The last words are being written down. */
  readonly ending: boolean;
  readonly paused: boolean;
  readonly sound: "heard" | LiveSoundState;
  readonly popupShown: boolean;
  readonly stealth: boolean;
  togglePopup(): void;
  togglePause(): void;
  end(): void;
}

const DEAF = "in a call, can’t hear it";
const LATE = "in a call, captions are behind";
const NO_SOUND = "in a call, no sound from it";
const SOUND: Record<TrayCall["sound"], string> = {
  heard: "in a call",
  refused: DEAF,
  lost: DEAF,
  reconnecting: DEAF,
  stopped: "in a call, captions stopped",
  unread: "in a call, can’t make out words",
  muted: "in a call, your microphone is silent",
  behind: LATE,
  starting: LATE,
  silent: NO_SOUND,
  quiet: NO_SOUND,
};
const callState = (call: TrayCall) => {
  if (call.ending) return "ending the call and saving it";
  return call.paused ? "call paused" : SOUND[call.sound];
};
const sentence = (text: string) => text[0]?.toUpperCase() + text.slice(1);

function callItems(call: TrayCall | null): MenuItemConstructorOptions[] {
  if (!call) return [{ label: "No call right now", enabled: false }];
  const state = { label: sentence(callState(call)), enabled: false };
  if (call.ending) return [state];
  return [
    state,
    {
      label: call.popupShown ? "Hide popup" : "Show popup",
      click: () => call.togglePopup(),
    },
    {
      label: call.paused ? "Resume listening" : "Pause listening",
      click: () => call.togglePause(),
    },
    { label: "End call", click: () => call.end() },
  ];
}

/**
 * Nestor in the menu bar or the notification area: the way back after its
 * window is closed. Null when this desktop has nowhere to show it.
 */
export function createAppTray(nestor: {
  open: () => void;
  call: () => TrayCall | null;
  /** Quitting now would lose unsaved edits without asking. */
  loses: () => boolean;
  quit: () => void;
}): { update: () => void; remove: () => void } | null {
  const icons = resolveBrandIconPaths(app.getAppPath());
  if (!icons) return null;
  const mac = process.platform === "darwin";
  const icon = nativeImage.createFromPath(
    mac ? icons.trayTemplate : icons.trayWhite,
  );
  if (icon.isEmpty()) return null;
  if (mac) icon.setTemplateImage(true);
  let tray: Tray;
  try {
    tray = new Tray(icon);
  } catch {
    return null;
  }
  const menu = () =>
    Menu.buildFromTemplate([
      { label: "Open Nestor", click: nestor.open },
      { type: "separator" },
      ...callItems(nestor.call()),
      { type: "separator" },
      {
        label: nestor.loses()
          ? "Quit Nestor and lose unsaved edits"
          : "Quit Nestor",
        click: nestor.quit,
      },
    ]);
  const update = () => {
    const call = nestor.call();
    tray.setToolTip(call ? "Nestor: " + callState(call) : "Nestor");
    // Linux shows only a menu it already has. The others get a fresh one.
    if (process.platform === "linux") tray.setContextMenu(menu());
  };
  const open = () => tray.popUpContextMenu(menu());
  tray.on("right-click", open);
  tray.on("click", mac ? open : nestor.open);
  update();
  return { update, remove: () => tray.destroy() };
}
