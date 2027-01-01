import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { BrowserWindow } from "electron";

export const DEFAULT_PDF_RENDER_CONCURRENCY = 2;

export const MAX_PDF_RENDER_CONCURRENCY = 2;

export function throwIfPreviewAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) {
    return;
  }

  throw new DOMException("Resume preview was superseded.", "AbortError");
}

interface PdfRenderWaiter {
  capacity: () => number;
  resolve: () => void;
}

/**
 * Shared Chromium print-to-PDF pool bounded to at most 2 concurrent hidden
 * BrowserWindow renderers so simultaneous resume writes never spawn 6+
 * Chromium renderers at once and freeze Electron's UI/GPU processes.
 */
function createDynamicPdfRenderPool() {
  let active = 0;
  const waiting: PdfRenderWaiter[] = [];

  function normalize(capacity: () => number): number {
    const value = capacity();
    return Number.isFinite(value)
      ? Math.min(MAX_PDF_RENDER_CONCURRENCY, Math.max(1, Math.floor(value)))
      : DEFAULT_PDF_RENDER_CONCURRENCY;
  }

  function wakeNext(): void {
    while (waiting.length > 0) {
      const next = waiting[0]!;
      if (active >= normalize(next.capacity)) break;
      waiting.shift();
      active += 1;
      next.resolve();
    }
  }

  async function acquire(capacity: () => number): Promise<() => void> {
    wakeNext();
    if (waiting.length === 0 && active < normalize(capacity)) {
      active += 1;
    } else {
      await new Promise<void>((resolve) => {
        waiting.push({ capacity, resolve });
      });
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      active -= 1;
      wakeNext();
    };
  }

  return {
    async run<T>(
      capacity: () => number,
      operation: () => Promise<T>,
    ): Promise<T> {
      const release = await acquire(capacity);
      try {
        return await operation();
      } finally {
        release();
      }
    },
  };
}

const pdfRendering = createDynamicPdfRenderPool();

export async function renderPdfFromHtml(
  html: string,
  htmlPath: string,
  targetPath: string,
  maxConcurrentPdfRenders: () => number,
  signal?: AbortSignal,
  onQueueWait?: (milliseconds: number) => void,
): Promise<void> {
  throwIfPreviewAborted(signal);
  const queuedAt = performance.now();
  await pdfRendering.run(maxConcurrentPdfRenders, async () => {
    onQueueWait?.(performance.now() - queuedAt);
    throwIfPreviewAborted(signal);
    await mkdir(path.dirname(htmlPath), { recursive: true });
    throwIfPreviewAborted(signal);
    const exportWindow = new BrowserWindow({
      show: false,
      webPreferences: {
        backgroundThrottling: false,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });

    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () =>
        reject(
          new DOMException("Resume preview was superseded.", "AbortError"),
        );
      signal?.addEventListener("abort", onAbort, { once: true });
    });
    // Cancellation can arrive while the HTML file write is still pending.
    void aborted.catch(() => {});
    const waitFor = <T>(operation: Promise<T>) =>
      Promise.race([operation, aborted]);
    try {
      await writeFile(htmlPath, html, "utf8");
      throwIfPreviewAborted(signal);
      await waitFor(exportWindow.loadFile(htmlPath));
      await waitFor(
        exportWindow.webContents.executeJavaScript(
          "new Promise((resolve) => { if (document.fonts?.ready) { document.fonts.ready.finally(resolve); } else { resolve(); } })",
          true,
        ),
      );

      const pdfBuffer = await waitFor(
        exportWindow.webContents.printToPDF({
          margins: {
            top: 0,
            bottom: 0,
            left: 0,
            right: 0,
          },
          printBackground: true,
          pageSize: "Letter",
          preferCSSPageSize: true,
        }),
      );

      throwIfPreviewAborted(signal);
      await writeFile(targetPath, pdfBuffer);
    } finally {
      if (onAbort) signal?.removeEventListener("abort", onAbort);
      if (!exportWindow.isDestroyed()) {
        exportWindow.destroy();
      }
    }
  });
}
