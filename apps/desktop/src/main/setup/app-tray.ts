import {
  app,
  Menu,
  nativeImage,
  Tray,
  type MenuItemConstructorOptions,
} from "electron";
import { resolveBrandIconPaths } from "./brand-icons";

/** The running call, as far as the menu needs it. */
export interface TrayCall {
  readonly paused: boolean;
  readonly sound: "heard" | "quiet" | "muted" | "broken";
  readonly popupShown: boolean;
  togglePopup(): void;
  togglePause(): void;
  end(): void;
}

const SOUND = {
  heard: "in a call",
  quiet: "in a call, no sound from it",
  muted: "in a call, your microphone is silent",
  broken: "in a call, can’t hear it",
} as const;
const callState = (call: TrayCall) =>
  call.paused ? "call paused" : SOUND[call.sound];
const sentence = (text: string) => text[0]?.toUpperCase() + text.slice(1);

function callItems(call: TrayCall | null): MenuItemConstructorOptions[] {
  if (!call) return [{ label: "No call right now", enabled: false }];
  return [
    { label: sentence(callState(call)), enabled: false },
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
}): { update: () => void } | null {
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
      { label: "Quit Nestor", click: () => app.quit() },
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
  return { update };
}
