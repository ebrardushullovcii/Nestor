import type { IpcMain, IpcMainInvokeEvent } from "electron";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { openJobStore } from "@nestor/db/job-store";
import { RESUMES_EXPORT_PDF_CHANNEL } from "@nestor/contracts";

const { get, exportPdf, choose, start, defaultPath } = vi.hoisted(() => ({
  start: vi.fn(() => Promise.resolve()),
  defaultPath: vi.fn(() => "/documents/resume.pdf"),
  get: vi.fn(
    (): {
      job: { title: string; company: string; stage?: string };
      resume: { level: string; state?: string; draft: object | null } | null;
    } => ({
      job: { title: "Designer", company: "Example" },
      resume: { level: "light", draft: {} },
    }),
  ),
  exportPdf: vi.fn((_id: number, target: string) => Promise.resolve(target)),
  choose: vi.fn<() => Promise<string | null>>(),
}));
vi.mock("../services/job-finder/runtime", () => ({
  startJobFinderRuntime: start,
}));
vi.mock("../services/job-store", () => ({ getJobStore: () => jobs }));
vi.mock("../services/resumes", () => ({
  getResumeService: () => ({ get, exportPdf }),
}));
vi.mock("./resume-export-path", () => ({
  chooseResumeExportPath: choose,
  buildResumeExportDefaultPath: defaultPath,
}));

import { registerResumeRoutes, runResumeCommand } from "./resumes";
const jobs = openJobStore(":memory:");
afterAll(() => jobs.close());

beforeEach(() => {
  vi.clearAllMocks();
  choose.mockResolvedValue("/chosen/resume.pdf");
  get.mockReturnValue({
    job: { title: "Designer", company: "Example" },
    resume: { level: "light", draft: {} },
  });
});

it("keeps store reads independent of the AI runtime after adding export", async () => {
  await expect(runResumeCommand("get_resume", { jobId: 99 })).rejects.toThrow(
    "no longer exists",
  );
  expect(start).not.toHaveBeenCalled();
  expect(get).not.toHaveBeenCalled();
});

it("exports the saved resume through the same command from chat and Download PDF", async () => {
  expect(await runResumeCommand("export_resume_pdf", { jobId: 12 })).toEqual({
    outputPath: "/chosen/resume.pdf",
  });
  expect(exportPdf).toHaveBeenCalledWith(12, "/chosen/resume.pdf");
  expect(choose).toHaveBeenLastCalledWith(null, "/documents/resume.pdf");

  const handle = vi.fn<IpcMain["handle"]>();
  registerResumeRoutes({ handle } as Pick<IpcMain, "handle"> as IpcMain);
  const download = handle.mock.calls.find(
    ([channel]) => channel === RESUMES_EXPORT_PDF_CHANNEL,
  )![1];
  const frame = {};
  const event = {
    senderFrame: frame,
    sender: { mainFrame: frame },
  } as IpcMainInvokeEvent;
  expect(await download(event, { jobId: 12 })).toEqual({
    outputPath: "/chosen/resume.pdf",
  });
  expect(exportPdf).toHaveBeenCalledTimes(2);
  expect(choose).toHaveBeenLastCalledWith(
    event.sender,
    "/documents/resume.pdf",
  );
});

it("leaves the resume and file alone when the person cancels", async () => {
  choose.mockResolvedValue(null);
  expect(await runResumeCommand("export_resume_pdf", { jobId: 12 })).toEqual({
    outputPath: null,
  });
  expect(exportPdf).not.toHaveBeenCalled();
});

it("rejects a model-supplied destination before opening a dialog", async () => {
  await expect(
    runResumeCommand("export_resume_pdf", {
      jobId: 12,
      outputPath: "/unapproved/path.pdf",
    }),
  ).rejects.toThrow();
  expect(choose).not.toHaveBeenCalled();
  expect(exportPdf).not.toHaveBeenCalled();
});

it("reports a failed export instead of claiming a file was saved", async () => {
  exportPdf.mockRejectedValueOnce(new Error("Disk full"));
  await expect(
    runResumeCommand("export_resume_pdf", { jobId: 12 }),
  ).rejects.toThrow("Disk full");
});

it.each(["original", "light", "tailored", "aggressive"])(
  "names a %s PDF for the job, never after the internal level",
  async (level) => {
    get.mockReturnValue({
      job: { title: "Designer", company: "Example" },
      resume: { level, draft: {} },
    });
    await runResumeCommand("export_resume_pdf", { jobId: 12 });
    expect(defaultPath).toHaveBeenLastCalledWith(
      "Resume",
      "Designer",
      "Example",
    );
  },
);

it.each([
  [
    "has no resume",
    { title: "Designer", company: "Example", stage: "found" },
    null,
    /has no saved resume.*The job is in Find jobs\./su,
  ],
  [
    "is still writing",
    { title: "Designer", company: "Example", stage: "shortlisted" },
    { level: "light", state: "writing", draft: null },
    /still being written/u,
  ],
  [
    "failed to write",
    { title: "Designer", company: "Example", stage: "shortlisted" },
    { level: "tailored", state: "failed", draft: null },
    /failed, so there is no saved draft/u,
  ],
  [
    "uses the imported file",
    { title: "Designer", company: "Example", stage: "shortlisted" },
    { level: "original", state: "ready", draft: null },
    /imported resume file/u,
  ],
])(
  "says why a job that %s has nothing to export, before any Save dialog",
  async (_case, job, resume, reason) => {
    get.mockReturnValue({ job, resume });
    await expect(
      runResumeCommand("export_resume_pdf", { jobId: 12 }),
    ).rejects.toThrow(reason);
    await expect(
      runResumeCommand("export_resume_pdf", { jobId: 12 }),
    ).rejects.toThrow("No PDF was exported and no file was written.");
    expect(choose).not.toHaveBeenCalled();
    expect(exportPdf).not.toHaveBeenCalled();
  },
);
