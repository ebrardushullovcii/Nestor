import { app } from "electron";
import path from "node:path";
import { callAudioHelper } from "@nestor/os-integration";

/** The native program that lists, reads and pictures windows. */
export function meetingHelper() {
  if (process.platform !== "win32" && process.platform !== "darwin")
    throw new Error("Meeting windows require macOS or Windows.");
  return path.join(
    app.isPackaged
      ? process.resourcesPath
      : path.join(app.getAppPath(), "dist"),
    process.platform === "win32" ? "meeting-window.exe" : "meeting-window",
  );
}

/** The one that catches keys before other apps get them. */
export function keyCatcher() {
  return path.join(
    app.isPackaged
      ? process.resourcesPath
      : path.join(app.getAppPath(), "dist"),
    process.platform === "win32" ? "key-catcher.exe" : "key-catcher",
  );
}

/** The one that hears a single app. Null where this computer can't. */
export function audioHelper() {
  const helper = callAudioHelper(process.platform, process.getSystemVersion());
  if (!helper) return null;
  return path.join(
    app.isPackaged
      ? process.resourcesPath
      : path.join(app.getAppPath(), "dist"),
    helper,
  );
}
