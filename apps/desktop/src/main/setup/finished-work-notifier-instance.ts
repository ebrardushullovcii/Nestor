import { app, Notification, type BrowserWindow } from "electron";
import { resolveBrandIconPaths } from "./brand-icons";
/** The installer's id; Windows shows a notification under it. */
const WINDOWS_APP_USER_MODEL_ID = "com.nestor.desktop";

let mainWindow: BrowserWindow | null = null;

export function getRegisteredMainWindow(): BrowserWindow | null {
  return mainWindow;
}

/** Register the window shared by desktop actions and system notifications. */
export function registerFinishedWorkWindow(window: BrowserWindow): void {
  mainWindow = window;
  if (process.platform === "win32") {
    // A development run has no Start menu shortcut under the installer's id,
    // so it shows notifications under the executable instead.
    app.setAppUserModelId(
      app.isPackaged ? WINDOWS_APP_USER_MODEL_ID : process.execPath,
    );
  }
  window.on("closed", () => {
    if (mainWindow === window) mainWindow = null;
  });
}

/** One system notification with the app's icon; `onClick` runs when clicked. */
export function showAppNotification(
  notice: { title: string; body: string },
  onClick: () => void,
  silent = true,
): void {
  if (!Notification.isSupported()) return;
  const icon =
    process.platform === "darwin"
      ? undefined
      : resolveBrandIconPaths(app.getAppPath())?.appIcon;
  const notification = new Notification({
    title: notice.title,
    body: notice.body,
    silent,
    ...(icon ? { icon } : {}),
  });
  notification.on("click", onClick);
  notification.show();
}
