import { app } from "electron";
import { loadDesktopEnvironment } from "./env";
import {
  configureDesktopUserDataDirectory,
  getDesktopStartupDiagnosticsPath,
  nameDesktopApp,
} from "./user-data-directory";

loadDesktopEnvironment();
// Chromium applies this to persistent sessions, including the embedded browser.
app.commandLine.appendSwitch("disk-cache-size", String(64 * 1024 * 1024));
// On macOS, GPU-drawn Retina tiles sit in the GPU process as textures and grow
// it by about 130 MB while a window keeps repainting, as in a call. Raster
// threads draw them in shared memory instead, at the same CPU time.
if (process.platform === "darwin")
  app.commandLine.appendSwitch("disable-gpu-rasterization");
// userData is settled before its lock is taken.
configureDesktopUserDataDirectory(app);
nameDesktopApp(app);
export const hasSingleInstanceLock = app.requestSingleInstanceLock();
export const startupDiagnosticsPath = getDesktopStartupDiagnosticsPath();
