import { mkdir } from "node:fs/promises";
import path from "node:path";
import {
  app,
  BrowserWindow,
  dialog,
  type SaveDialogOptions,
  type WebContents,
} from "electron";

import { isDesktopTestApiEnabled } from "../services/job-finder/test-api";

/**
 * Where an export writes. A person picks the file in the save dialog; a
 * test-API run, which cannot answer a native dialog, saves under the app's own
 * data folder so the export still writes a real file.
 */
export async function chooseSavePath(
  sender: WebContents | null,
  defaultPath: string,
  kind: { name: string; extension: string; title: string },
): Promise<string | null> {
  if (isDesktopTestApiEnabled()) {
    const directory = path.join(app.getPath("userData"), "exports");
    await mkdir(directory, { recursive: true });
    return path.join(directory, path.basename(defaultPath));
  }
  const options: SaveDialogOptions = {
    defaultPath,
    filters: [{ name: kind.name, extensions: [kind.extension] }],
    properties: ["createDirectory", "showOverwriteConfirmation"],
    title: kind.title,
  };
  const browserWindow = sender ? BrowserWindow.fromWebContents(sender) : null;
  const result = browserWindow
    ? await dialog.showSaveDialog(browserWindow, options)
    : await dialog.showSaveDialog(options);
  if (result.canceled || !result.filePath) return null;
  const suffix = `.${kind.extension}`;
  return result.filePath.toLowerCase().endsWith(suffix)
    ? result.filePath
    : `${result.filePath}${suffix}`;
}
