import { rmdirSync, unlinkSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FileChooser, Page } from "playwright";
import type { ApplyUploadFile } from "@nestor/contracts";

const pendingCleanup = new Set<() => void>();
const pageSelections = new WeakMap<Page, Set<() => void>>();

// Chromium reads a disk-backed File lazily, even on a much later form POST.
// Keep it until the tab closes, including across same-document wizard steps.
function trackSelection(directory: string, path: string): () => void {
  const cleanup = () => {
    try {
      unlinkSync(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return;
    }
    try {
      rmdirSync(directory);
      pendingCleanup.delete(cleanup);
      if (!pendingCleanup.size) process.off("exit", cleanupSelections);
    } catch {
      // An open browser handle can delay deletion. Retry at process exit.
    }
  };
  if (!pendingCleanup.size) process.once("exit", cleanupSelections);
  pendingCleanup.add(cleanup);
  return cleanup;
}

function cleanupSelections(): void {
  for (const cleanup of pendingCleanup) cleanup();
}

/**
 * Playwright's buffer overload dispatches synthetic input/change events even
 * after a real chooser click. Give Chromium the chosen bytes as a local file
 * for its native selection events. Never pass a path back to the caller.
 */
export async function selectNativeFile(
  page: Page,
  chooser: FileChooser,
  file: ApplyUploadFile,
): Promise<void> {
  // The filename is document metadata, never a path or a Windows data stream.
  if (
    !file.name ||
    file.name === "." ||
    file.name === ".." ||
    /[\\/:\0]/u.test(file.name)
  )
    throw new Error(
      "The document needs a plain filename for the file chooser.",
    );
  let cleanup: (() => void) | undefined;
  try {
    const directory = await mkdtemp(join(tmpdir(), "nestor-selection-"));
    const path = join(directory, file.name);
    cleanup = trackSelection(directory, path);
    await writeFile(path, file.bytes, { flag: "wx", mode: 0o600 });
    await chooser.setFiles(path, { timeout: 0 });
    if (page.isClosed()) return cleanup();
    let selections = pageSelections.get(page);
    if (!selections) {
      selections = new Set();
      pageSelections.set(page, selections);
      page.once("close", () => {
        for (const dispose of pageSelections.get(page) ?? []) dispose();
        pageSelections.delete(page);
      });
    }
    selections.add(cleanup);
  } catch {
    cleanup?.();
    throw new Error(
      "The browser could not select the local file. Try the file input directly.",
    );
  }
}
