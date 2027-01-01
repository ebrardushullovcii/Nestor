import { getJobStore } from "../services/job-store";
import {
  RESUMES_EXPORT_PDF_CHANNEL,
  RESUMES_PREVIEW_CHANNEL,
  RESUMES_RUN_CHANNEL,
  ResumePreviewInputSchema,
  type ResumeCommandName,
  type ResumeDocxExportResult,
  type ResumePdfExportResult,
  type ResumePreviewResult,
} from "@nestor/contracts";
import type { RunResumeCommand } from "@nestor/job-finder/resumes";
import type { IpcMain, IpcMainInvokeEvent, WebContents } from "electron";

import {
  buildResumeExportDefaultPath,
  chooseResumeDocxExportPath,
  chooseResumeExportPath,
} from "./resume-export-path";

/**
 * The resume service starts with the Job Finder runtime (AI client and
 * renderer); it and the resume code load on first use, so registering these
 * routes at startup stays cheap.
 */
async function resumeService() {
  const { startJobFinderRuntime } =
    await import("../services/job-finder/startup/runtime");
  await startJobFinderRuntime();
  const { getResumeService } = await import("../services/resumes");
  return getResumeService();
}

let runner: RunResumeCommand | null = null;

async function exportResumePdf(
  service: Awaited<ReturnType<typeof resumeService>>,
  jobId: number,
  sender: WebContents | null = null,
): Promise<ResumePdfExportResult> {
  const { job } = service.get(jobId);
  const target = await chooseResumeExportPath(
    sender,
    // The file an employer sees carries the person's name and the job, never
    // the internal resume level. "Aggressive Resume - .pdf" told a recruiter
    // how the document was made before they read it.
    buildResumeExportDefaultPath("Resume", job.title, job.company),
  );
  if (!target) return { outputPath: null };
  return { outputPath: await service.exportPdf(jobId, target) };
}

async function exportResumeDocx(
  service: Awaited<ReturnType<typeof resumeService>>,
  jobId: number,
  sender: WebContents | null = null,
): Promise<ResumeDocxExportResult> {
  const { job } = service.get(jobId);
  const target = await chooseResumeDocxExportPath(
    sender,
    // Keep exported filenames recruiter-clean: never include internal levels.
    buildResumeExportDefaultPath("Resume", job.title, job.company, "docx"),
  );
  if (!target) return { outputPath: null };
  return { outputPath: await service.exportDocx(jobId, target) };
}

async function createRunner(sender: WebContents | null = null) {
  const [
    { createResumeCommandRunner, createResumeCommandReads },
    { listLocalResumeTemplates },
  ] = await Promise.all([
    import("@nestor/job-finder/resumes"),
    import("../../shared/job-finder-resume-renderer"),
  ]);
  return createResumeCommandRunner(
    resumeService,
    () =>
      Promise.resolve(
        createResumeCommandReads(getJobStore(), listLocalResumeTemplates),
      ),
    (service, jobId) => exportResumePdf(service, jobId, sender),
    (service, jobId) => exportResumeDocx(service, jobId, sender),
  );
}

/** The same commands the Shortlisted screen uses; the Assistant calls this. */
export async function runResumeCommand<K extends ResumeCommandName>(
  name: K,
  input: unknown,
  sender: WebContents | null = null,
) {
  // Bind the initiating window per export; concurrent windows must not share a sender.
  if (sender && (name === "export_resume_pdf" || name === "export_resume_docx"))
    return (await createRunner(sender))(name, input);
  runner ??= await createRunner();
  return runner(name, input);
}

function fromMainFrame(event: IpcMainInvokeEvent): boolean {
  return event.senderFrame === event.sender.mainFrame;
}

export function registerResumeRoutes(ipcMain: IpcMain): void {
  ipcMain.handle(RESUMES_RUN_CHANNEL, (event, request: unknown) => {
    if (!fromMainFrame(event)) throw new Error("Not allowed.");
    const { name, input } = (request ?? {}) as {
      name?: unknown;
      input?: unknown;
    };
    return runResumeCommand(
      String(name) as ResumeCommandName,
      input,
      event.sender,
    );
  });

  // The live preview renders every few keystrokes; a newer render for the
  // same window and job replaces the one still running without aborting
  // concurrent background prefetches or the active job's preview.
  const previews = new Map<string, AbortController>();
  const watchedSenders = new Set<number>();
  ipcMain.handle(
    RESUMES_PREVIEW_CHANNEL,
    async (event, payload: unknown): Promise<ResumePreviewResult> => {
      if (!fromMainFrame(event)) throw new Error("Not allowed.");
      const { jobId, draft } = ResumePreviewInputSchema.parse(payload);
      const senderId = event.sender.id;
      const key = `${senderId}:${jobId}`;
      if (!watchedSenders.has(senderId)) {
        watchedSenders.add(senderId);
        event.sender.once("destroyed", () => {
          watchedSenders.delete(senderId);
          const prefix = `${senderId}:`;
          for (const [entryKey, active] of previews) {
            if (entryKey.startsWith(prefix)) {
              active.abort();
              previews.delete(entryKey);
            }
          }
        });
      }
      previews.get(key)?.abort();
      const controller = new AbortController();
      previews.set(key, controller);
      try {
        const service = await resumeService();
        const preview = await service.preview(jobId, draft, controller.signal);
        return { html: preview.html, pageCount: preview.pageCount ?? null };
      } finally {
        if (previews.get(key) === controller) {
          previews.delete(key);
        }
      }
    },
  );

  ipcMain.handle(
    RESUMES_EXPORT_PDF_CHANNEL,
    async (event, payload: unknown): Promise<ResumePdfExportResult> => {
      if (!fromMainFrame(event)) throw new Error("Not allowed.");
      return runResumeCommand("export_resume_pdf", payload, event.sender);
    },
  );
}
