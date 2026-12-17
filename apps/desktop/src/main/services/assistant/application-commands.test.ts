import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  AssistantMessageSchema,
  type ApplicationApplyMode,
  type AssistantInstructionGrant,
  type FoundJob,
  type JobSelectionInput,
} from "@nestor/contracts";
import {
  approveOriginalResumesForTests,
  openJobStore,
} from "@nestor/db/job-store";
import { createApplicationStore } from "@nestor/db/applications";
import {
  buildAssistantToolCatalog,
  type AssistantToolContext,
} from "@nestor/job-finder";

vi.mock("../job-finder/application-store", () => ({
  getApplicationStore: () => applications,
}));
vi.mock("../job-store", () => ({ getJobStore: () => jobs }));
vi.mock("../job-finder/runtime", () => ({
  noteExplicitUserStart: () => {},
  startJobFinderRuntime: () =>
    Promise.resolve({
      repository: {
        getSettings: () => Promise.resolve({ applicationAutomationMode: mode }),
        getActivityControl: () => Promise.resolve({ paused }),
      },
    }),
}));
vi.mock("../job-finder/test-api", () => ({
  isDesktopTestApiEnabled: () => false,
}));
vi.mock("../applications", () => ({
  getApplicationService: () =>
    Promise.resolve({
      sendPrepared: (id: number, callId?: string) => send(id, callId),
      open: (id: number) => open(id),
      stopApplication: (id: number) => Promise.resolve(applications.stop(id)),
    }),
}));
vi.mock("../browser/embedded-browser", () => ({
  getEmbeddedBrowser: () => ({ command: browser }),
}));

import { assistantApplicationCommands } from "./application-commands";
const recordInstructionTool = buildAssistantToolCatalog({
  mode: "flat",
  browserAvailable: false,
}).find((t) => t.name === "record_instruction")!;

let jobs: ReturnType<typeof openJobStore>;
let applications: ReturnType<typeof createApplicationStore>;
let mode: ApplicationApplyMode;
let paused: boolean;
const send = vi.fn((id: number, callId?: string) => {
  void callId;
  return Promise.resolve(id < 0);
});
const open = vi.fn((id: number) =>
  Promise.resolve({ opened: id > 0, retained: id > 0 }),
);
const browser = vi.fn(() => Promise.resolve());
beforeEach(() => {
  jobs = openJobStore(":memory:");
  applications = createApplicationStore(jobs);
  mode = "confirm_before_submit";
  paused = false;
  vi.clearAllMocks();
});
afterEach(() => jobs.close());

function add(count: number) {
  const start = jobs.listJobs({ stage: "resume" }).total;
  const { added } = jobs.saveFoundJobs({
    searchId: null,
    jobs: Array.from(
      { length: count },
      (_, offset): FoundJob => ({
        title: `Engineer ${start + offset}`,
        company: `Replica ${start + offset}`,
        location: "Remote",
        workModes: ["remote"],
        url: `http://127.0.0.1/job/${start + offset}`,
        applyUrl: null,
        sourceId: "replica",
        sourceLabel: "Replica",
        sourceJobId: String(start + offset),
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "Synthetic listing.",
      }),
    ),
  });
  approveOriginalResumesForTests(jobs, added);
  return added;
}

function context(ids: number[] = []) {
  const grants: AssistantInstructionGrant[] = [];
  let setCounter = 0;
  const ctx = {
    ports: {
      resolveReadyJobs: (selection: JobSelectionInput) =>
        Promise.resolve(applications.selectedJobIds(selection)),
      readCommand: vi.fn((name: string, input: { jobId?: number }) => {
        if (name === "get_resume" && input.jobId !== undefined) {
          const row = jobs
            .sql("SELECT level, state, approved_at, error FROM resumes WHERE job_id = ?")
            .get(input.jobId) as
            | {
                level: string;
                state: string;
                approved_at: number | null;
                error: string | null;
              }
            | undefined;
          return Promise.resolve({
            job: { id: input.jobId, title: `Engineer ${input.jobId}`, company: "Replica" },
            resume: row
              ? {
                  level: row.level,
                  state: row.state,
                  approvedAt: row.approved_at
                    ? new Date(row.approved_at).toISOString()
                    : null,
                  error: row.error,
                }
              : null,
          });
        }
        return Promise.resolve(null);
      }),
    },
    session: {
      assertCurrent: () => undefined,
      watchRun: vi.fn(() => Promise.resolve()),
      createResultSet: vi.fn(
        (input: { kind: string; label: string; itemIds: readonly string[] }) =>
          Promise.resolve({
            id: `result_set_${++setCounter}`,
            conversationId: "conversation",
            kind: input.kind,
            label: input.label,
            itemIds: [...input.itemIds],
            source: "tool_query",
            coverage: null,
            pageItems: [],
            pageUrl: null,
            createdAt: "2026-10-25T15:00:00Z",
          }),
      ),
      signal: new AbortController().signal,
      conversationId: "conversation",
      now: () => "2026-10-25T15:00:00Z",
      createId: () => `grant_${grants.length}`,
      listResultSets: () => Promise.resolve([]),
      grants: {
        list: () => Promise.resolve(grants),
        save: (grant: AssistantInstructionGrant) => {
          grants.push(grant);
          return Promise.resolve();
        },
      },
      sourceMessage: AssistantMessageSchema.parse({
        id: "message",
        conversationId: "conversation",
        role: "user",
        origin: "sidebar",
        createdAt: "2026-10-25T15:00:00Z",
        parts: [{ type: "text", text: "Apply to these" }],
        context: {
          screen: "review_queue",
          route: "/job-finder/review-queue",
          capturedAt: "2026-10-25T15:00:00Z",
          sectionLabel: null,
          focus: null,
          editor: null,
          browser: null,
          selectedText: null,
          mentions: [],
          attachments: [],
          list: {
            listKind: "shortlist",
            selectedIds: ids.map(String),
            displayedIds: ids.map(String),
            filteredIds: [],
            totalFilteredCount: ids.length,
            filterSummary: null,
            campaignId: null,
          },
        },
      }),
    },
  } as unknown as AssistantToolContext;
  return { ctx, grants };
}

async function record(
  ctx: AssistantToolContext,
  selection: JobSelectionInput,
  action:
    | "prepare"
    | "prepare_and_send"
    | "apply_saved_mode" = "apply_saved_mode",
) {
  await recordInstructionTool.execute(
    recordInstructionTool.input.parse({
      selection,
      action,
      quote: "Apply to these",
    }),
    ctx,
  );
}

it("freezes all approved jobs across pages, respects exclusions and keeps later arrivals out through the shared executor", async () => {
  const ids = add(205);
  const { ctx } = context();
  const selection = { filter: { stage: "resume" as const }, except: [ids[0]!] };
  await record(ctx, selection);
  const later = add(1)[0]!;
  const tools = assistantApplicationCommands();
  {
    const result = await tools
      .find((t) => t.name === "apply_to_jobs")!
      .execute({ selection }, ctx);
    expect(result.data).toEqual({
      queued: 204,
      unchanged: 0,
      notReady: 0,
      refused: 1,
      followed: [],
      // A filter-wide batch is tracked as one durable apply_batch watch.
      batchId: "result_set_1",
    });
    expect(result.summary).toContain("tracks the batch automatically");
    const { watchRun } = ctx.session as unknown as {
      watchRun: ReturnType<typeof vi.fn>;
    };
    expect(watchRun).toHaveBeenCalledTimes(1);
    expect(watchRun).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "apply_batch",
        id: "result_set_1",
      }),
      "The filtered Apply batch the person started",
      undefined,
    );
    expect(applications.forJobs([ids[0]!, later])).toEqual([]);
    expect(
      applications
        .listApplications({ limit: 200 })
        .rows.every((r) => r.mode === "confirm_before_submit"),
    ).toBe(true);
  }
});

it("Assistant Apply all keeps a skipped job skipped; naming the job brings it back", async () => {
  const ids = add(2);
  applications.applyJobs({ selection: { ids: [ids[0]!] } });
  const work = applications.claimNext()!;
  expect(
    applications.skip(
      work.id,
      work.attempt,
      "Neither saved option is offered.",
    ),
  ).toBe(true);
  const { ctx } = context(ids);
  const everything = { filter: { stage: "resume" as const }, except: [] };
  await record(ctx, everything);
  const tool = assistantApplicationCommands().find(
    (t) => t.name === "apply_to_jobs",
  )!;
  // The Assistant expands the filter into ids; that is still Apply all.
  await tool.execute({ selection: everything }, ctx);
  expect(applications.getApplication(work.id)?.state).toBe("skipped");
  expect(applications.forJobs([ids[1]!])[0]?.state).toBe("queued");
  await record(ctx, { ids: [ids[0]!] });
  await tool.execute({ selection: { ids: [ids[0]!] } }, ctx);
  expect(applications.getApplication(work.id)?.state).toBe("queued");
});

it("uses one/selected ids, applies with an unapproved ready resume, counts one still writing as not ready, and never upgrades or duplicates existing Fill work", async () => {
  const ids = add(4);
  const { ctx } = context(ids);
  const { watchRun } = ctx.session as unknown as {
    watchRun: ReturnType<typeof vi.fn>;
  };
  const selection = { ids: ids.slice(0, 2) };
  await record(ctx, selection, "prepare");
  const tool = assistantApplicationCommands().find(
    (t) => t.name === "apply_to_jobs",
  )!;
  const first = await tool.execute({ selection }, ctx);
  // Jobs the person named are followed in this chat until they settle.
  const followed = applications.forJobs(ids.slice(0, 2)).map((r) => r.id);
  expect(first.data).toMatchObject({ queued: 2, followed });
  expect(first.summary).toContain("This chat continues when each one is sent");
  expect(watchRun).toHaveBeenCalledWith(
    {
      kind: "apply_run",
      id: String(followed[0]),
      jobIds: [String(ids[0])],
    },
    "The application the person asked for",
    undefined,
  );
  mode = "autonomous_submit";
  await record(ctx, selection, "prepare_and_send");
  expect((await tool.execute({ selection }, ctx)).data).toMatchObject({
    queued: 0,
    unchanged: 2,
  });
  expect(applications.forJobs(ids).map((r) => r.mode)).toEqual([
    "confirm_before_submit",
    "confirm_before_submit",
  ]);
  // To review: written, never approved. Apply takes it as it is.
  unapprove(ids[2]!);
  await record(ctx, { ids: [ids[2]!] });
  expect(
    (await tool.execute({ selection: { ids: [ids[2]!] } }, ctx)).data,
  ).toMatchObject({ queued: 1, notReady: 0 });
  expect(applications.forJobs([ids[2]!])[0]?.state).toBe("queued");
  unapprove(ids[3]!, "writing");
  await record(ctx, { ids: [ids[3]!] });
  expect(
    (await tool.execute({ selection: { ids: [ids[3]!] } }, ctx)).data,
  ).toMatchObject({ queued: 0, notReady: 1, resumePrepBatchId: "result_set_1" });
  expect(watchRun).toHaveBeenCalledWith(
    {
      kind: "apply_queue",
      id: "result_set_1",
      jobIds: [String(ids[3])],
    },
    "Resumes finishing for the Apply request the person started",
  );
});

it("tracks named multi-job batches (>2 jobs) as one apply_batch watch instead of spamming individual watches", async () => {
  const ids = add(5);
  const { ctx } = context(ids);
  const { watchRun } = ctx.session as unknown as {
    watchRun: ReturnType<typeof vi.fn>;
  };
  await record(ctx, { ids }, "prepare");
  const result = await assistantApplicationCommands()
    .find((t) => t.name === "apply_to_jobs")!
    .execute({ selection: { ids } }, ctx);
  expect(result.data).toMatchObject({
    queued: 5,
    followed: [],
    batchId: "result_set_1",
  });
  expect(watchRun).toHaveBeenCalledTimes(1);
  expect(watchRun).toHaveBeenCalledWith(
    {
      kind: "apply_batch",
      id: "result_set_1",
      jobIds: ids.map(String),
    },
    "The Apply batch the person started",
    undefined,
  );
});

it("freezes every To review job with a ready resume through the shortlisted filter", async () => {
  const ids = add(3);
  unapprove(ids[0]!);
  unapprove(ids[1]!);
  unapprove(ids[2]!, "writing");
  const { ctx } = context();
  const selection = { filter: { stage: "shortlisted" as const }, except: [] };
  await record(ctx, selection);
  const result = await assistantApplicationCommands()
    .find((t) => t.name === "apply_to_jobs")!
    .execute({ selection }, ctx);
  expect(result.data).toMatchObject({ queued: 2, notReady: 0 });
  expect(
    applications
      .forJobs(ids)
      .map((row) => row.jobId)
      .sort(),
  ).toEqual([ids[0], ids[1]].sort());
});

it("follows every job still writing its resume, past the first 200, so the chat continues for all of them", async () => {
  const ids = add(205);
  for (const id of ids) unapprove(id, "writing");
  const { ctx } = context(ids);
  const { watchRun } = ctx.session as unknown as {
    watchRun: ReturnType<typeof vi.fn>;
  };
  await record(ctx, { ids });
  const result = await assistantApplicationCommands()
    .find((t) => t.name === "apply_to_jobs")!
    .execute({ selection: { ids } }, ctx);
  expect(result.data).toMatchObject({
    queued: 0,
    notReady: 205,
    resumePrepBatchId: "result_set_1",
  });
  expect(result.data).not.toHaveProperty("resumePrepBatchIds");
  expect(result.summary).toContain("205 jobs are still writing resumes");
  expect(watchRun).toHaveBeenCalledTimes(1);
  const [ref, what] = watchRun.mock.calls[0] as [
    { kind: string; id: string; jobIds: string[] },
    string,
  ];
  expect(ref).toMatchObject({ kind: "apply_queue", id: "result_set_1" });
  expect([...ref.jobIds].sort()).toEqual(ids.map(String).sort());
  expect(what).toBe(
    "Resumes finishing for the Apply request the person started",
  );
});

/** The job back in To review with its resume not approved (or still writing). */
function unapprove(id: number, state: "ready" | "writing" = "ready") {
  jobs
    .sql("UPDATE resumes SET approved_at = NULL, state = ? WHERE job_id = ?")
    .run(state, id);
  jobs.setStage([id], "shortlisted");
}

it("a model Send reaches the common executor in every mode; Open and Stop use the work id", async () => {
  const ids = add(1);
  const { ctx } = context(ids);
  const tools = assistantApplicationCommands();
  await record(ctx, { ids });
  await tools
    .find((t) => t.name === "apply_to_jobs")!
    .execute({ selection: { ids } }, ctx);
  const target = { id: applications.forJobs(ids)[0]!.id };
  const sendTool = tools.find((t) => t.name === "send_application")!;
  Object.assign(ctx.session, { callId: "provider-sidebar-send-1" });
  await sendTool.execute(target, ctx);
  mode = "autonomous_submit";
  await sendTool.execute(target, ctx);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenCalledWith(target.id, "provider-sidebar-send-1");
  await tools.find((t) => t.name === "open_application")!.execute(target, ctx);
  expect(open).toHaveBeenCalledWith(target.id);
  expect(browser).not.toHaveBeenCalled(); // The service shows the retained page or opens its URL.
  await record(ctx, { ids }, "prepare_and_send");
  await sendTool.execute(target, ctx);
  expect(send).toHaveBeenCalledTimes(3);
  await tools.find((t) => t.name === "stop_application")!.execute(target, ctx);
  expect(applications.getApplication(target.id)?.state).toBe("stopped");
});

it("keeps the person's pause and refuses a host-generated instruction", async () => {
  const ids = add(1);
  const { ctx } = context(ids);
  await record(ctx, { ids });
  paused = true;
  await expect(
    assistantApplicationCommands()
      .find((t) => t.name === "apply_to_jobs")!
      .execute({ selection: { ids } }, ctx),
  ).rejects.toThrow("paused");
  expect(applications.forJobs(ids)).toEqual([]);
  ctx.session.sourceMessage = { ...ctx.session.sourceMessage!, origin: "host" };
  await expect(record(ctx, { ids }, "prepare_and_send")).rejects.toThrow(
    "typed in this sidebar",
  );
});

it("reports the actual guard refusal without claiming an unconfirmed send attempt", async () => {
  const ids = add(1);
  applications.applyJobs({ selection: { ids } });
  const row = applications.claimNext()!;
  applications.finishPreparation({
    id: row.id,
    attempt: row.attempt,
    state: "ready",
  });
  const { ctx } = context(ids);
  await record(ctx, { ids }, "prepare_and_send");
  send.mockImplementationOnce(() => {
    applications.submissionRefused(
      row.id,
      row.attempt,
      "The permission to send this application changed.",
    );
    return Promise.resolve(false);
  });
  const result = await assistantApplicationCommands()
    .find((tool) => tool.name === "send_application")!
    .execute({ id: row.id }, ctx);
  expect(result.summary).toBe(
    "Not sent: The permission to send this application changed.",
  );
  expect(result.data).toMatchObject({
    application: {
      state: "ready",
      error: "The permission to send this application changed.",
    },
  });
});
