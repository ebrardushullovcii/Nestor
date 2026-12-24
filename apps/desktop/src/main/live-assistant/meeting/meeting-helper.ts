import { app } from "electron";
import path from "node:path";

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
