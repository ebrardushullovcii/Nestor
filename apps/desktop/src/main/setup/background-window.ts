import { app, type BrowserWindow } from "electron";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { showAppNotification } from "./finished-work-notifier-instance";
import { resolveDesktopUserDataDirectory } from "./user-data-directory";

export function showWindow(window: BrowserWindow | undefined): void {
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

/** Closing the window leaves Nestor running: calls, applications and searches go on. */
export function hideWindow(window: BrowserWindow, inCall: boolean): void {
  // A full-screen Mac window leaves an empty black space behind when hidden.
  if (process.platform === "darwin" && window.isFullScreen()) {
    window.once("leave-full-screen", () => window.hide());
    window.setFullScreen(false);
  } else window.hide();
  explainOnce(window, inCall);
}

function explainOnce(window: BrowserWindow, inCall: boolean) {
  const seen = path.join(
    resolveDesktopUserDataDirectory(app),
    "close-note-shown",
  );
  if (existsSync(seen)) return;
  try {
    writeFileSync(seen, "");
  } catch {
    // It would only be said again next time.
  }
  const mac = process.platform === "darwin";
  showAppNotification(
    {
      title: inCall ? "Your call goes on" : "Nestor is still running",
      body: mac
        ? "Open Nestor from its icon in the menu bar. To quit, press Command-Q."
        : "Open Nestor from its icon near the clock. To quit, right-click it.",
    },
    () => showWindow(window),
  );
}
