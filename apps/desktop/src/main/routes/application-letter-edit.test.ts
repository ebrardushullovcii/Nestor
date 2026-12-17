import type {
  ApplicationDetails,
  ApplicationDocumentRevision,
  JobCoverLetter,
  JobDetail,
} from "@nestor/contracts";
import type * as DbApplications from "@nestor/db/applications";
import type { IpcMain } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";

const routeMocks = vi.hoisted(() => {
  const repository = {
    getProfile: vi.fn(() => Promise.resolve({ fullName: "Sam Rivera" })),
    getSettings: vi.fn(() => Promise.resolve({ coverLetter: {} })),
    getSearchPreferences: vi.fn(() => Promise.resolve({ locations: [] })),
  };
  const aiClient = { chatWithTools: vi.fn() };
  return {
    saveLetterEdit: vi.fn(),
    repository,
    aiClient,
    startJobFinderRuntime: vi.fn(() => Promise.resolve({ repository, aiClient })),
    noteExplicitUserStart: vi.fn(),
    getJob: vi.fn(),
    library: {
      getLatestApprovedCoverLetter: vi.fn(),
      getJobCoverLetter: vi.fn(),
      saveJobCoverLetter: vi.fn(),
      draftJobCoverLetter: vi.fn(),
    },
    writeJobCoverLetter: vi.fn(),
    readSavedApplicationAnswers: vi.fn(() => [{ id: "saved-answer" }]),
  };
});
vi.mock("electron", () => ({
  shell: {
    openExternal: vi.fn(),
    openPath: vi.fn(),
    showItemInFolder: vi.fn(),
  },
}));
vi.mock("../services/job-finder/application-store", () => ({
  getApplicationStore: () => ({}),
}));
vi.mock("../services/job-store", () => ({
  getJobStore: () => ({ getJob: routeMocks.getJob }),
}));
vi.mock("../services/job-finder/application-document-library-instance", () => ({
  getApplicationDocumentLibrary: () => routeMocks.library,
}));
vi.mock("@nestor/job-finder/applications", () => ({
  writeJobCoverLetter: routeMocks.writeJobCoverLetter,
}));
vi.mock("@nestor/db/applications", async (importOriginal) => ({
  ...(await importOriginal<typeof DbApplications>()),
  readSavedApplicationAnswers: routeMocks.readSavedApplicationAnswers,
}));
vi.mock("../services/send-guards", () => ({
  getSendGuards: () => ({}),
}));
vi.mock("../services/job-finder/test-api", () => ({
  isDesktopTestApiEnabled: () => false,
}));
vi.mock("../services/applications", () => ({
  getApplicationService: () =>
    Promise.resolve({
      saveLetterEdit: routeMocks.saveLetterEdit,
    }),
}));
vi.mock("../services/job-finder/runtime", () => ({
  startJobFinderRuntime: routeMocks.startJobFinderRuntime,
  noteExplicitUserStart: routeMocks.noteExplicitUserStart,
}));

import { pendingLetterEdit } from "./application-letter-edit";
import {
  executeApplicationStoreCommand,
  registerApplicationStoreRoutes,
} from "./application-store";

const ON_FORM = "Dear team,\n\nThe letter the run put on the form.\n\nSam";
const EDITED = "Dear team,\n\nThe letter Sam corrected.\n\nSam";

function details(
  overrides: Partial<ApplicationDetails["application"]> = {},
  extra: Partial<Pick<ApplicationDetails, "receipt" | "reviewCard">> = {},
): Pick<ApplicationDetails, "application" | "reviewCard" | "receipt"> {
  return {
    application: {
      id: 9,
      jobId: 42,
      mode: "confirm_before_submit",
      title: "Engineer",
      company: "Northfield",
      location: "Remote",
      state: "ready",
      attempt: 1,
      queuedAt: "2026-12-16T09:00:00.000Z",
      updatedAt: "2026-12-16T10:00:00.000Z",
      submittedAt: null,
      error: null,
      ...overrides,
    } as ApplicationDetails["application"],
    reviewCard: {
      letter: { text: ON_FORM, groundedIn: [] },
    } as unknown as ApplicationDetails["reviewCard"],
    receipt: null,
    ...extra,
  };
}

function approved(
  content: string,
  overrides: Partial<ApplicationDocumentRevision> = {},
): ApplicationDocumentRevision {
  return {
    kind: "cover_letter",
    content,
    status: "approved",
    approvedAt: "2026-12-16T11:00:00.000Z",
    ...overrides,
  } as ApplicationDocumentRevision;
}

describe("the letter the next fill or send will use", () => {
  it("is shown when it differs from what the run recorded on the form", () => {
    expect(pendingLetterEdit(details(), approved(EDITED))).toEqual({
      text: EDITED,
      savedAt: "2026-12-16T11:00:00.000Z",
    });
  });

  it("is shown when the form had no letter recorded yet", () => {
    expect(
      pendingLetterEdit(
        details({}, { reviewCard: null }),
        approved(EDITED),
      ),
    ).toMatchObject({ text: EDITED });
  });

  it("disappears once a run puts the same words on the form", () => {
    expect(pendingLetterEdit(details(), approved(`${ON_FORM}\n`))).toBeUndefined();
  });

  it("is never shown on a sent application, whatever was saved later", () => {
    expect(
      pendingLetterEdit(details({ state: "submitted" }), approved(EDITED)),
    ).toBeUndefined();
    expect(
      pendingLetterEdit(
        details({ state: "uncertain", submittedAt: "2026-12-16T12:00:00.000Z" }),
        approved(EDITED),
      ),
    ).toBeUndefined();
    expect(
      pendingLetterEdit(
        details({}, {
          receipt: { outcome: "submitted" } as ApplicationDetails["receipt"],
        }),
        approved(EDITED),
      ),
    ).toBeUndefined();
  });

  it("needs an approved letter", () => {
    expect(pendingLetterEdit(details(), null)).toBeUndefined();
    expect(
      pendingLetterEdit(details(), approved(EDITED, { approvedAt: null })),
    ).toBeUndefined();
  });
});

describe("save-application-letter IPC route", () => {
  beforeEach(() => {
    routeMocks.saveLetterEdit.mockReset();
    routeMocks.startJobFinderRuntime.mockClear();
    routeMocks.noteExplicitUserStart.mockClear();
  });

  it("registers job-finder:save-application-letter, starts runtime without explicit user start, and delegates to saveLetterEdit", async () => {
    const handlers = new Map<
      string,
      (_event: unknown, input: unknown) => Promise<unknown>
    >();
    const ipcMain = {
      handle: vi.fn(
        (
          channel: string,
          listener: (_event: unknown, input: unknown) => Promise<unknown>,
        ) => {
          handlers.set(channel, listener);
        },
      ),
    } as unknown as IpcMain;

    registerApplicationStoreRoutes(ipcMain);
    const handler = handlers.get("job-finder:save-application-letter");
    expect(handler).toBeTypeOf("function");

    routeMocks.saveLetterEdit.mockResolvedValueOnce({ saved: true });
    await expect(
      handler!({}, { id: 9, text: EDITED }),
    ).resolves.toEqual({ saved: true });

    expect(routeMocks.startJobFinderRuntime).toHaveBeenCalledTimes(1);
    expect(routeMocks.noteExplicitUserStart).not.toHaveBeenCalled();
    expect(routeMocks.saveLetterEdit).toHaveBeenCalledExactlyOnceWith(
      9,
      EDITED,
    );
  });

  it("returns refusal reasons and rejects invalid input payloads", async () => {
    routeMocks.saveLetterEdit.mockResolvedValueOnce({
      saved: false,
      reason:
        "This application was already sent, so its letter can no longer change.",
    });

    await expect(
      executeApplicationStoreCommand("save-application-letter", {
        id: 9,
        text: EDITED,
      }),
    ).resolves.toEqual({
      saved: false,
      reason:
        "This application was already sent, so its letter can no longer change.",
    });

    await expect(
      executeApplicationStoreCommand("save-application-letter", {
        id: "not-a-number",
        text: EDITED,
      }),
    ).rejects.toThrow();
    expect(routeMocks.saveLetterEdit).toHaveBeenCalledTimes(1);
  });
});

describe("save-application-letter input and result contract", () => {
  beforeEach(() => {
    routeMocks.saveLetterEdit.mockReset();
  });

  it("hands the service the trimmed words", async () => {
    routeMocks.saveLetterEdit.mockResolvedValueOnce({ saved: true });
    await expect(
      executeApplicationStoreCommand("save-application-letter", {
        id: 9,
        text: `  ${EDITED}\n`,
      }),
    ).resolves.toEqual({ saved: true });
    expect(routeMocks.saveLetterEdit).toHaveBeenCalledExactlyOnceWith(9, EDITED);
  });

  it.each([
    ["an empty letter", { id: 9, text: "   " }],
    ["a letter past 12,000 characters", { id: 9, text: "x".repeat(12_001) }],
    ["no application", { text: EDITED }],
    ["an unknown field", { id: 9, text: EDITED, send: true }],
  ])("rejects %s before reaching the service", async (_label, input) => {
    await expect(
      executeApplicationStoreCommand("save-application-letter", input),
    ).rejects.toThrow();
    expect(routeMocks.saveLetterEdit).not.toHaveBeenCalled();
  });

  it("never passes on a result outside the contract", async () => {
    routeMocks.saveLetterEdit.mockResolvedValueOnce({ saved: true, sent: true });
    await expect(
      executeApplicationStoreCommand("save-application-letter", {
        id: 9,
        text: EDITED,
      }),
    ).rejects.toThrow();
  });
});

const JOB = {
  id: 42,
  url: "https://jobs.northfield.example.test/42",
  title: "Product Engineer",
  company: "Northfield",
  description: "Build scheduling tools for clinics.",
  summary: null,
  facts: {
    keySkills: ["Scheduling"],
    responsibilities: [],
    minimumQualifications: [],
    preferredQualifications: [],
  },
} as unknown as JobDetail;
const LETTER: JobCoverLetter = {
  text: EDITED,
  savedAt: "2026-12-17T09:00:00.000Z",
  authorship: "user_edited",
  revision: 2,
};
const LINEAGE = {
  id: "42",
  sourceJobId: "42",
  canonicalUrl: JOB.url,
  title: JOB.title,
  company: JOB.company,
  description: JOB.description,
};

function libraryRefusal(message: string) {
  return Object.assign(new Error(message), {
    name: "ApplicationDocumentLibraryError",
  });
}

describe("the job's own cover letter IPC routes (Shortlisted, before Apply)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    routeMocks.getJob.mockImplementation((id: number) =>
      id === JOB.id ? JOB : null,
    );
  });

  it("registers get, save and draft on the job-finder channels", () => {
    const channels: string[] = [];
    registerApplicationStoreRoutes({
      handle: (channel: string) => channels.push(channel),
    } as unknown as IpcMain);
    expect(channels).toEqual(
      expect.arrayContaining([
        "job-finder:get-job-cover-letter",
        "job-finder:save-job-cover-letter",
        "job-finder:draft-job-cover-letter",
      ]),
    );
  });

  it("reads the saved letter by job from the library alone, starting no runtime", async () => {
    routeMocks.library.getJobCoverLetter.mockResolvedValueOnce(LETTER);
    await expect(
      executeApplicationStoreCommand("get-job-cover-letter", { jobId: 42 }),
    ).resolves.toEqual(LETTER);
    expect(routeMocks.library.getJobCoverLetter).toHaveBeenCalledExactlyOnceWith(
      "42",
    );
    routeMocks.library.getJobCoverLetter.mockResolvedValueOnce(null);
    await expect(
      executeApplicationStoreCommand("get-job-cover-letter", { jobId: 7 }),
    ).resolves.toBeNull();
    expect(routeMocks.startJobFinderRuntime).not.toHaveBeenCalled();
  });

  it.each([
    ["a text job id", { jobId: "42" }],
    ["no job", {}],
    ["a zero job id", { jobId: 0 }],
    ["an unknown field", { jobId: 42, applicationId: 9 }],
  ])("rejects a read with %s", async (_label, input) => {
    await expect(
      executeApplicationStoreCommand("get-job-cover-letter", input),
    ).rejects.toThrow();
    expect(routeMocks.library.getJobCoverLetter).not.toHaveBeenCalled();
  });

  it("never passes on a stored letter outside the contract", async () => {
    routeMocks.library.getJobCoverLetter.mockResolvedValueOnce({
      ...LETTER,
      sent: true,
    });
    await expect(
      executeApplicationStoreCommand("get-job-cover-letter", { jobId: 42 }),
    ).rejects.toThrow();
  });

  it("saves the trimmed words under the job's lineage, starting no runtime", async () => {
    routeMocks.library.saveJobCoverLetter.mockResolvedValueOnce(LETTER);
    await expect(
      executeApplicationStoreCommand("save-job-cover-letter", {
        jobId: 42,
        text: `  ${EDITED}\n`,
      }),
    ).resolves.toEqual({ saved: true, letter: LETTER });
    expect(routeMocks.library.saveJobCoverLetter).toHaveBeenCalledOnce();
    const saveArg = routeMocks.library.saveJobCoverLetter.mock.calls[0]?.[0] as
      | { job: Record<string, unknown>; text: string }
      | undefined;
    expect(saveArg?.job).toMatchObject(LINEAGE);
    expect(saveArg?.text).toBe(EDITED);
    expect(routeMocks.startJobFinderRuntime).not.toHaveBeenCalled();
  });

  it.each([
    ["an empty letter", { jobId: 42, text: "  \n " }],
    ["a letter past 12,000 characters", { jobId: 42, text: "x".repeat(12_001) }],
    ["no job", { text: EDITED }],
    ["an application instead of a job", { id: 9, text: EDITED }],
    ["an unknown field", { jobId: 42, text: EDITED, send: true }],
  ])("rejects saving %s before reaching the library", async (_label, input) => {
    await expect(
      executeApplicationStoreCommand("save-job-cover-letter", input),
    ).rejects.toThrow();
    expect(routeMocks.library.saveJobCoverLetter).not.toHaveBeenCalled();
  });

  it("accepts a letter of exactly 12,000 characters", async () => {
    routeMocks.library.saveJobCoverLetter.mockResolvedValueOnce(LETTER);
    await executeApplicationStoreCommand("save-job-cover-letter", {
      jobId: 42,
      text: "x".repeat(12_000),
    });
    expect(routeMocks.library.saveJobCoverLetter).toHaveBeenCalledOnce();
  });

  it("says why nothing was saved, in the library's words when it has them", async () => {
    await expect(
      executeApplicationStoreCommand("save-job-cover-letter", {
        jobId: 404,
        text: EDITED,
      }),
    ).resolves.toEqual({ saved: false, reason: "This job is no longer saved." });
    routeMocks.library.saveJobCoverLetter.mockRejectedValueOnce(
      libraryRefusal("The approved document could not be added to candidate assets."),
    );
    await expect(
      executeApplicationStoreCommand("save-job-cover-letter", {
        jobId: 42,
        text: EDITED,
      }),
    ).resolves.toEqual({
      saved: false,
      reason: "The approved document could not be added to candidate assets.",
    });
    routeMocks.library.saveJobCoverLetter.mockRejectedValueOnce(
      new Error("EACCES: /Users/sam/private/index.json"),
    );
    await expect(
      executeApplicationStoreCommand("save-job-cover-letter", {
        jobId: 42,
        text: EDITED,
      }),
    ).resolves.toEqual({
      saved: false,
      reason: "The letter wasn’t saved. Try again.",
    });
  });

  it("drafts with Apply's writer from the saved profile, settings, preferences and answers, then keeps the draft", async () => {
    const drafted = { ...LETTER, authorship: "system_grounded" as const };
    routeMocks.writeJobCoverLetter.mockResolvedValueOnce({
      ok: true,
      text: drafted.text,
    });
    routeMocks.library.draftJobCoverLetter.mockImplementationOnce(
      async (input: { write: () => Promise<unknown> }) => {
        await expect(input.write()).resolves.toEqual({
          ok: true,
          text: drafted.text,
        });
        return { ok: true, letter: drafted };
      },
    );
    await expect(
      executeApplicationStoreCommand("draft-job-cover-letter", { jobId: 42 }),
    ).resolves.toEqual({ drafted: true, letter: drafted });
    expect(routeMocks.startJobFinderRuntime).toHaveBeenCalledOnce();
    expect(routeMocks.noteExplicitUserStart).not.toHaveBeenCalled();
    expect(routeMocks.library.draftJobCoverLetter).toHaveBeenCalledOnce();
    const draftArg = routeMocks.library.draftJobCoverLetter.mock.calls[0]?.[0] as
      | { job: Record<string, unknown>; profile: Record<string, unknown> }
      | undefined;
    expect(draftArg?.job).toMatchObject(LINEAGE);
    expect(draftArg?.profile).toEqual({ fullName: "Sam Rivera" });
    expect(routeMocks.writeJobCoverLetter).toHaveBeenCalledExactlyOnceWith({
      aiClient: routeMocks.aiClient,
      job: JOB,
      profile: { fullName: "Sam Rivera" },
      settings: { coverLetter: {} },
      searchPreferences: { locations: [] },
      reusableAnswers: [{ id: "saved-answer" }],
    });
  });

  it("returns the writer's or library's reason when no draft was kept", async () => {
    routeMocks.library.draftJobCoverLetter.mockResolvedValueOnce({
      ok: false,
      reason: "The AI service didn’t accept your API key.",
    });
    await expect(
      executeApplicationStoreCommand("draft-job-cover-letter", { jobId: 42 }),
    ).resolves.toEqual({
      drafted: false,
      reason: "The AI service didn’t accept your API key.",
    });
    routeMocks.library.draftJobCoverLetter.mockRejectedValueOnce(
      libraryRefusal(
        "Add an approved profile summary, experience, project, proof, or skill before generating a document.",
      ),
    );
    const missingProfileResult = await executeApplicationStoreCommand(
      "draft-job-cover-letter",
      { jobId: 42 },
    );
    expect(missingProfileResult).toEqual({
      drafted: false,
      reason:
        "Add an approved profile summary, experience, project, proof, or skill before generating a document.",
    });
    routeMocks.startJobFinderRuntime.mockRejectedValueOnce(
      new Error("Job Finder is closing."),
    );
    await expect(
      executeApplicationStoreCommand("draft-job-cover-letter", { jobId: 42 }),
    ).resolves.toEqual({
      drafted: false,
      reason: "Job Finder couldn’t write the letter right now. Try again.",
    });
  });

  it("drafts nothing for a job that is gone or an input outside the contract", async () => {
    await expect(
      executeApplicationStoreCommand("draft-job-cover-letter", { jobId: 404 }),
    ).resolves.toEqual({ drafted: false, reason: "This job is no longer saved." });
    await expect(
      executeApplicationStoreCommand("draft-job-cover-letter", {
        jobId: 42,
        prompt: "Write it in French",
      }),
    ).rejects.toThrow();
    expect(routeMocks.startJobFinderRuntime).not.toHaveBeenCalled();
    expect(routeMocks.library.draftJobCoverLetter).not.toHaveBeenCalled();
  });
});
