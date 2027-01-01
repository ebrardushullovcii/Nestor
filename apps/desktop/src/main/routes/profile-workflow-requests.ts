import { BrowserWindow, dialog } from "electron";
import type { IpcMain, IpcMainInvokeEvent, OpenDialogOptions } from "electron";
import { stat } from "node:fs/promises";
import path from "node:path";
import {
  CancelResumeImportRequestSchema,
  ImportResumeRequestSchema,
  RESUME_IMPORT_EXTENSIONS,
  ResumeImportProgressEventSchema,
  SourceDebugProgressEventSchema,
  type ResumeImportRun,
  type SourceDebugRunRecord,
} from "@nestor/contracts";
import {
  importResumeFromSourcePath,
  retryInterruptedResumeImport,
  type ImportedResume,
} from "../services/job-finder/resume-import/import-resume";
import { getProfileService } from "../services/job-finder/startup/runtime";
import { notifyJobFinderChange } from "../services/job-finder/changes";

/**
 * Resume import and site checks started from a window: the file picker,
 * cancellation and progress events, for the Profile workflow routes.
 */

const activeResumeImportRequests = new WeakMap<
  object,
  {
    requestId: string;
    cancelled: boolean;
    phase: "picking" | "processing";
  }
>();

/**
 * Imports the resume the person picks, or with `retryInterrupted` the
 * working copy a stopped import saved. Null when nothing was imported (the
 * picker was cancelled or closed).
 */
export async function importResumeForRequest(
  ipcMain: Pick<IpcMain, "on" | "removeListener">,
  event: IpcMainInvokeEvent,
  payload: unknown,
  latestRun: () => Promise<ResumeImportRun | null>,
): Promise<ImportedResume | null> {
  const importRequest = ImportResumeRequestSchema.parse(payload ?? {});
  const requestId = importRequest.requestId ?? null;
  const abortController = new AbortController();
  const request: {
    requestId: string;
    cancelled: boolean;
    phase: "picking" | "processing";
  } | null = requestId
    ? { requestId, cancelled: false, phase: "picking" }
    : null;
  if (request) {
    activeResumeImportRequests.set(event.sender, request);
  }

  const cancelHandler = request
    ? (cancelEvent: Electron.IpcMainEvent, cancelPayload: unknown) => {
        const cancelRequest =
          CancelResumeImportRequestSchema.safeParse(cancelPayload);
        const activeRequest = activeResumeImportRequests.get(
          cancelEvent.sender,
        );
        if (
          activeRequest === request &&
          cancelRequest.success &&
          cancelRequest.data.requestId === request.requestId &&
          (request.phase === "picking" ||
            cancelRequest.data.stopProcessing === true)
        ) {
          // Ignore a late picker choice, or stop processing before it can
          // apply results. The listener stays installed until this request
          // settles, so manual setup can stop an in-flight model read.
          request.cancelled = true;
          abortController.abort();
        }
      }
    : null;
  if (cancelHandler) {
    ipcMain.on("job-finder:cancel-import-resume", cancelHandler);
  }

  const reportProgress = requestId
    ? (
        progress: Parameters<typeof ResumeImportProgressEventSchema.parse>[0],
      ) => {
        const parsedProgress = ResumeImportProgressEventSchema.parse(progress);

        // A native picker can outlive the renderer that opened it. Do not
        // let a progress notification race turn a successful import into a
        // rejected IPC request after a reload or window close.
        try {
          if (event.sender.isDestroyed()) {
            return;
          }
          event.sender.send(
            `job-finder:resume-import-progress:${requestId}`,
            parsedProgress,
          );
        } catch (error) {
          // The sender may be destroyed between the check and send. Preserve
          // import persistence for that expected lifecycle race, while still
          // surfacing unexpected send failures.
          if (!event.sender.isDestroyed()) {
            throw error;
          }
        }
      }
    : undefined;
  const dialogOptions: OpenDialogOptions = {
    properties: ["openFile"],
    filters: [
      {
        name: "Resume documents",
        extensions: [...RESUME_IMPORT_EXTENSIONS],
      },
      { name: "All files", extensions: ["*"] },
    ],
  };
  const parentWindow = BrowserWindow.fromWebContents(event.sender);
  try {
    // Starting a stopped import again reads the working copy it saved, so
    // there is no picker to wait on.
    if (importRequest.retryInterrupted === true) {
      if (request) {
        request.phase = "processing";
      }
      return await retryInterruptedResumeImport(await latestRun(), {
        ...(reportProgress ? { onProgress: reportProgress } : {}),
        signal: abortController.signal,
      });
    }
    // A file dropped on the import card skips the picker: the person
    // already chose it. Only a regular file of a resume kind is read.
    if (importRequest.droppedFilePath) {
      const dropped = await readableDroppedResume(
        importRequest.droppedFilePath,
      );
      if (request?.cancelled) return null;
      if (request) request.phase = "processing";
      return await importResumeFromSourcePath(dropped, {
        signal: abortController.signal,
        ...(reportProgress ? { onProgress: reportProgress } : {}),
      });
    }
    const usableParentWindow =
      parentWindow && !parentWindow.isDestroyed() ? parentWindow : null;
    if (usableParentWindow) {
      // A hidden or backgrounded renderer can otherwise leave the native
      // picker behind another window where automation and users cannot see
      // Escape/cancel feedback.
      usableParentWindow.show();
      usableParentWindow.focus();
    }
    const selection = usableParentWindow
      ? await dialog.showOpenDialog(usableParentWindow, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions);

    const sourcePath = selection.filePaths[0];
    if (request?.cancelled || selection.canceled || !sourcePath) {
      return null;
    }

    if (request) {
      // A valid selection transfers ownership from the native picker to the
      // importer synchronously, before any further await can let a
      // route-change cancellation race discard real processing.
      request.phase = "processing";
    }
    return await importResumeFromSourcePath(sourcePath, {
      signal: abortController.signal,
      ...(reportProgress ? { onProgress: reportProgress } : {}),
    });
  } finally {
    if (cancelHandler) {
      ipcMain.removeListener("job-finder:cancel-import-resume", cancelHandler);
    }
    if (request && activeResumeImportRequests.get(event.sender) === request) {
      activeResumeImportRequests.delete(event.sender);
    }
  }
}

/** The dropped path when it is a regular file of a resume kind. */
async function readableDroppedResume(filePath: string): Promise<string> {
  const extension = path.extname(filePath).slice(1).toLowerCase();
  if (
    !path.isAbsolute(filePath) ||
    !(RESUME_IMPORT_EXTENSIONS as readonly string[]).includes(extension)
  )
    throw new Error(
      "Drop a PDF, DOCX, TXT or Markdown file, or choose one instead.",
    );
  const info = await stat(filePath).catch(() => null);
  if (!info?.isFile())
    throw new Error("That file could not be read. Choose it instead.");
  return filePath;
}

/**
 * Checks how to read one job site, reporting progress to the window that
 * asked. Null when the check was stopped, or met a page that would not load
 * after the workflow already recorded that.
 */
export async function checkSiteForRequest(
  event: IpcMainInvokeEvent,
  input: { targetId: string; requestId: string | null },
  signal: AbortSignal,
): Promise<SourceDebugRunRecord | null> {
  const { targetId, requestId } = input;
  const service = await getProfileService();
  try {
    return await service.runSourceDebug(
      targetId,
      signal,
      requestId
        ? (progressEvent) => {
            event.sender.send(
              `job-finder:source-debug-progress:${requestId}`,
              SourceDebugProgressEventSchema.parse(progressEvent),
            );
            notifyJobFinderChange();
          }
        : undefined,
    );
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    if (
      !(error instanceof Error && error.name === "AbortError") &&
      !/(?:ApplicationNavigationError|page\.(?:goto|waitFor)|navigation.*(?:failed|timeout)|Timeout \d+ms exceeded|net::ERR_)/iu.test(
        detail,
      )
    )
      throw error;
    // The workflow records a screen-safe result before this is reached;
    // the Sources tab reads it instead of Electron's transport wrapper.
    return (await service.listSourceDebugRuns(targetId))[0] ?? null;
  } finally {
    notifyJobFinderChange();
  }
}
