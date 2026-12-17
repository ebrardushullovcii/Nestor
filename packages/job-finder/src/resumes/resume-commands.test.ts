import { createDeterministicJobFinderAiClient } from "@nestor/ai-providers";
import {
  ResumeDraftSchema,
  type FoundJob,
  type ResumeRenderDocument,
} from "@nestor/contracts";
import { createResumeStore, openJobStore } from "@nestor/db/job-store";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createSeed } from "../test-fixtures";
import { createResumeCommandRunner } from "./resume-commands";
import {
  createResumeService,
  type ResumeService,
  type ResumeServiceDeps,
} from "./resume-service";

function foundJob(n: number): FoundJob {
  return {
    title: `Staff Engineer ${n}`,
    company: `Northstar ${n}`,
    location: "Remote",
    workModes: ["remote"],
    url: `https://board.example.test/jobs/${n}`,
    applyUrl: null,
    sourceId: "board",
    sourceLabel: "Example Board",
    sourceJobId: String(n),
    facts: { fullListingRead: true },
    postedAt: null,
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: null,
    summary: null,
    description: "Build reliable desktop workflows.",
  };
}

function sampleDraft(jobId: number) {
  const at = "2026-12-17T10:00:00.000Z";
  return ResumeDraftSchema.parse({
    id: `draft_${jobId}`,
    jobId: String(jobId),
    status: "draft",
    templateId: "classic_ats",
    identity: {
      fullName: "Jordan Patel",
      headline: "Staff Engineer",
      location: "Remote",
      email: "jordan@example.test",
      phone: null,
      portfolioUrl: null,
      linkedinUrl: null,
      githubUrl: null,
      personalWebsiteUrl: null,
      additionalLinks: [],
    },
    sections: [
      {
        id: "section_summary",
        kind: "summary",
        label: "Summary",
        text: "Focused on dependable local-first software.",
        bullets: [],
        entries: [],
        origin: "ai_generated",
        locked: false,
        included: true,
        sortOrder: 0,
        entryOrderMode: "chronology",
        profileRecordId: null,
        sourceRefs: [],
        updatedAt: at,
      },
    ],
    createdAt: at,
    updatedAt: at,
  });
}

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function setup(
  writeResumeDocx?: (
    renderDocument: ResumeRenderDocument,
    targetPath: string,
  ) => Promise<string>,
) {
  const store = openJobStore(":memory:");
  const seed = createSeed();
  const service = createResumeService({
    store,
    aiClient: createDeterministicJobFinderAiClient(),
    documentManager: {
      listResumeTemplates: () => [],
      renderResumeArtifact:
        vi.fn<ResumeServiceDeps["documentManager"]["renderResumeArtifact"]>(),
      renderResumePreview:
        vi.fn<ResumeServiceDeps["documentManager"]["renderResumePreview"]>(),
    },
    readInputs: () =>
      Promise.resolve({
        profile: seed.profile,
        searchPreferences: seed.searchPreferences,
        settings: seed.settings,
      }),
    ...(writeResumeDocx ? { writeResumeDocx } : {}),
  });
  cleanups.push(() => {
    service.stop();
    store.close();
  });
  const [jobId] = store.saveFoundJobs({
    searchId: null,
    jobs: [foundJob(1)],
  }).added;
  return { store, resumes: createResumeStore(store), service, jobId: jobId! };
}

describe("export_resume_docx command and ResumeService.exportDocx", () => {
  it.each([
    [
      "has no saved resume in Find jobs",
      () => {},
      /has no saved resume\. No Word document was exported and no file was written\. The job is in Find jobs\./u,
    ],
    [
      "is still being written",
      (store: ReturnType<typeof openJobStore>, resumes: ReturnType<typeof createResumeStore>, jobId: number) => {
        store.setStage([jobId], "shortlisted");
        resumes.startWritingLease(jobId, "tailored");
      },
      /still being written, so there is no saved draft yet\. No Word document was exported and no file was written\./u,
    ],
    [
      "failed while writing",
      (store: ReturnType<typeof openJobStore>, resumes: ReturnType<typeof createResumeStore>, jobId: number) => {
        store.setStage([jobId], "shortlisted");
        const lease = resumes.startWritingLease(jobId, "tailored")!;
        resumes.failWriting(jobId, "Model error", lease);
      },
      /failed, so there is no saved draft\. No Word document was exported and no file was written\./u,
    ],
    [
      "uses the original imported resume",
      (store: ReturnType<typeof openJobStore>, resumes: ReturnType<typeof createResumeStore>, jobId: number) => {
        store.setStage([jobId], "shortlisted");
        const lease = resumes.startWritingLease(jobId, "original")!;
        resumes.finishWriting(jobId, null, lease);
      },
      /uses the imported resume file as is \(level original\), so there is no written resume to export\. No Word document was exported and no file was written\./u,
    ],
  ])(
    "refuses export_resume_docx cleanly when the job %s",
    async (_label, prepare, expectedMessage) => {
      const { store, resumes, service, jobId } = setup();
      prepare(store, resumes, jobId);
      const exportDocx = vi.fn<
        (resumes: ResumeService, id: number) => Promise<{ outputPath: string | null }>
      >();
      const run = createResumeCommandRunner(
        () => Promise.resolve(service),
        undefined,
        undefined,
        exportDocx,
      );

      await expect(run("export_resume_docx", { jobId })).rejects.toThrow(
        expectedMessage,
      );
      expect(exportDocx).not.toHaveBeenCalled();
    },
  );

  it("explains when no file chooser is wired for Word export", async () => {
    const { store, resumes, service, jobId } = setup();
    store.setStage([jobId], "shortlisted");
    const lease = resumes.startWritingLease(jobId, "tailored")!;
    resumes.finishWriting(jobId, sampleDraft(jobId), lease);

    const run = createResumeCommandRunner(() => Promise.resolve(service));
    await expect(run("export_resume_docx", { jobId })).rejects.toThrow(
      "Word document export needs the app's file chooser.",
    );
  });

  it("renders the saved draft through writeResumeDocx in ResumeService.exportDocx", async () => {
    const received: Array<{
      document: ResumeRenderDocument;
      targetPath: string;
    }> = [];
    const { store, resumes, service, jobId } = setup((document, targetPath) => {
      received.push({ document, targetPath });
      return Promise.resolve(targetPath);
    });
    store.setStage([jobId], "shortlisted");
    const lease = resumes.startWritingLease(jobId, "tailored")!;
    resumes.finishWriting(jobId, sampleDraft(jobId), lease);

    const run = createResumeCommandRunner(
      () => Promise.resolve(service),
      undefined,
      undefined,
      async (resumesService, id) => ({
        outputPath: await resumesService.exportDocx(
          id,
          "/exports/Resume - Staff Engineer 1 - Northstar 1.docx",
        ),
      }),
    );

    expect(await run("export_resume_docx", { jobId })).toEqual({
      outputPath: "/exports/Resume - Staff Engineer 1 - Northstar 1.docx",
    });
    expect(received).toHaveLength(1);
    expect(received[0]?.document.fullName).toBe("Jordan Patel");
    expect(received[0]?.document.sections[0]?.text).toBe(
      "Focused on dependable local-first software.",
    );
  });

  it("throws cleanly if ResumeService.exportDocx is called without a configured writer or draft", async () => {
    const { store, resumes, service, jobId } = setup();
    store.setStage([jobId], "shortlisted");

    await expect(
      service.exportDocx(jobId, "/exports/missing.docx"),
    ).rejects.toThrow("This job sends your imported resume file.");

    const lease = resumes.startWritingLease(jobId, "tailored")!;
    resumes.finishWriting(jobId, sampleDraft(jobId), lease);
    await expect(
      service.exportDocx(jobId, "/exports/unconfigured.docx"),
    ).rejects.toThrow("Word document export is not configured.");
  });
});
