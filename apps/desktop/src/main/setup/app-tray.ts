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
  readonly popupShown: boolean;
  togglePopup(): void;
  togglePause(): void;
  end(): void;
}

function callItems(call: TrayCall | null): MenuItemConstructorOptions[] {
  if (!call) return [{ label: "No call right now", enabled: false }];
  return [
    { label: call.paused ? "Call paused" : "In a call", enabled: false },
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
    tray.setToolTip(
      call
        ? "Nestor: " + (call.paused ? "call paused" : "in a call")
        : "Nestor",
    );
    // Linux shows only a menu it already has. The others get a fresh one.
    if (process.platform === "linux") tray.setContextMenu(menu());
  };
  const open = () => tray.popUpContextMenu(menu());
  tray.on("right-click", open);
  tray.on("click", mac ? open : nestor.open);
  update();
  return { update };
}
