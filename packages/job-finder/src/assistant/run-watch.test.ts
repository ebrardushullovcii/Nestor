import { ApplicationDetailsSchema } from "@nestor/contracts";
import { expect, it, vi } from "vitest";
import type { AssistantHostPorts } from "./ports";
import { readRunStatus } from "./run-watch";

it("follows an exact application through a human handoff, resumed filling and submission", async () => {
  const application = {
    id: 7,
    jobId: 3,
    title: "Designer",
    company: "Synthetic",
    location: "Remote",
    state: "needs_you",
    receiptCheckPending: false,
    attempt: 2,
    mode: "confirm_before_submit",
    queuedAt: "2026-10-01T10:00:00.000Z",
    updatedAt: "2026-10-01T10:00:00.000Z",
    submittedAt: null,
    error: null,
  };
  const details = () =>
    ApplicationDetailsSchema.parse({
      application,
      summary: null,
      detail: null,
      reviewCard: null,
      receipt: null,
      resumeFileName: null,
    });
  const readCommand = vi.fn((name: string) =>
    Promise.resolve(name === "application_needs" ? [] : details()),
  );
  const ports = { readCommand } as unknown as AssistantHostPorts;
  const run = { kind: "apply_run" as const, id: "7", jobIds: ["3"] };
  expect(await readRunStatus(ports, run)).toMatchObject({
    done: true,
    pendingHandoffKey: "7:2:",
  });
  application.state = "running";
  expect(await readRunStatus(ports, run)).toMatchObject({ done: false });
  application.state = "submitting";
  expect(await readRunStatus(ports, run)).toMatchObject({ done: false });
  application.state = "submitted";
  expect(await readRunStatus(ports, run)).toMatchObject({ done: true });
  expect(readCommand).toHaveBeenCalledWith("get_application_details", {
    id: 7,
  });
  application.state = "uncertain";
  application.receiptCheckPending = true;
  const pending = await readRunStatus(ports, run);
  expect(pending.done).toBe(false);
  expect(pending.summary).toContain("receipt");
  expect(pending.details).not.toHaveProperty("recovery");
  application.receiptCheckPending = false;
  expect((await readRunStatus(ports, run)).done).toBe(true);
  expect((await readRunStatus(ports, run)).summary).toContain(
    "do not send again",
  );
});

it("reads search progress from the search command", async () => {
  const readCommand = vi.fn(() =>
    Promise.resolve({
      search: { id: "search", state: "running" },
      sources: [],
      progress: null,
      sourceRevision: 0,
    }),
  );
  const ports = { readCommand } as unknown as AssistantHostPorts;
  expect(
    await readRunStatus(ports, { kind: "discovery", id: "search", jobIds: [] }),
  ).toMatchObject({ done: false });
  expect(readCommand).toHaveBeenCalledWith("search_status", {});
});

it("keeps a check the person asked for unfinished until Apply claims that page", async () => {
  const application = {
    id: 7,
    jobId: 3,
    title: "Designer",
    company: "Synthetic",
    location: "Remote",
    state: "needs_you",
    attempt: 2,
    mode: "confirm_before_submit",
    queuedAt: "2026-10-01T10:00:00.000Z",
    updatedAt: "2026-10-01T10:00:00.000Z",
    submittedAt: null,
    error: null,
  };
  const details = () =>
    ApplicationDetailsSchema.parse({
      application,
      summary: null,
      detail: null,
      reviewCard: null,
      receipt: null,
      resumeFileName: null,
    });
  // The sign-in step is shared with application 8, whose own check is the
  // pending one once application 7 has been read again.
  let pending = [7];
  const readCommand = vi.fn((name: string) =>
    Promise.resolve(
      name === "application_needs"
        ? [{ id: 11, kind: "sign_in", prompt: "Sign in" }]
        : name === "get_need"
          ? {
              applications: [7, 8].map((id) => ({
                id,
                state: "needs_you",
                ...(pending.includes(id) ? { checkPending: true } : {}),
              })),
            }
          : details(),
    ),
  );
  const ports = { readCommand } as unknown as AssistantHostPorts;
  const run = { kind: "apply_run" as const, id: "7", jobIds: ["3"] };
  // However long Apply takes to claim it, the wait is not a result.
  expect(await readRunStatus(ports, run)).toMatchObject({ done: false });
  expect(readCommand).toHaveBeenCalledWith("get_need", { id: 11 });
  application.state = "running";
  application.attempt = 3;
  pending = [8];
  expect(await readRunStatus(ports, run)).toMatchObject({ done: false });
  // Apply read the page and the step is still there: that is the result.
  application.state = "needs_you";
  expect(await readRunStatus(ports, run)).toMatchObject({
    done: true,
    summary: "Designer at Synthetic: waiting on the person. Sign in",
    pendingHandoffKey: "7:3:11",
  });
});

it("follows the search and the picked applications the chat started, so their results come back unasked", async () => {
  const { followApplications, followStartedSearch } =
    await import("./run-watch");
  const watchRun = vi.fn(() => Promise.resolve());
  const session = { watchRun };
  const running = {
    search: {
      id: "search_1",
      state: "running",
      sourcesTotal: 2,
    },
  } as unknown as Parameters<typeof followStartedSearch>[0];
  const started = await followStartedSearch(running, session, "The search");
  expect(watchRun).toHaveBeenCalledWith(
    { kind: "discovery", id: "search_1", jobIds: [] },
    "The search (2 sites)",
  );
  expect(started.summary).toContain("continues with its results when it ends");
  expect(started.summary).toContain("finish this turn");
  expect(started.summary).toContain("search_status");
  watchRun.mockClear();
  const idle = await followStartedSearch(
    { search: null, parked: null } as unknown as Parameters<
      typeof followStartedSearch
    >[0],
    session,
    "The search",
  );
  expect(watchRun).not.toHaveBeenCalled();
  expect(idle.summary).toBe("No search is running.");

  const row = (id: number, state: string, receiptCheckPending = false) =>
    ({
      id,
      jobId: id + 10,
      receiptCheckPending,
      title: "Role",
      company: "Quayside",
      state,
    }) as never;
  expect(
    await followApplications(
      [row(1, "queued"), row(2, "submitted"), row(3, "running"), row(4, "uncertain", true), row(5, "uncertain")],
      session,
      "The application the person asked for",
      { follow: true },
    ),
  ).toEqual([1, 3, 4]);
  expect(watchRun).toHaveBeenCalledWith(
    { kind: "apply_run", id: "1", jobIds: ["11"] },
    "The application the person asked for",
    { follow: true },
  );
  expect(watchRun).toHaveBeenCalledTimes(3);
});

it("tracks multi-job apply_batch progress with non-spammy milestones and a complete summary", async () => {
  const { followApplicationBatch } = await import("./run-watch");
  const watchRun = vi.fn(() => Promise.resolve());
  const createResultSet = vi.fn((input: { itemIds: readonly string[] }) =>
    Promise.resolve({
      id: "result_set_batch_1",
      conversationId: "c1",
      kind: "jobs" as const,
      label: "Apply batch",
      itemIds: [...input.itemIds],
      source: "tool_query" as const,
      coverage: null,
      pageItems: [],
      pageUrl: null,
      createdAt: "2026-12-15T10:00:00.000Z",
    }),
  );
  const tracked = await followApplicationBatch({
    jobIds: [101, 102, 103, 104],
    session: { watchRun, createResultSet },
    what: "The filtered Apply batch",
  });
  expect(tracked).toEqual({ batchId: "result_set_batch_1", trackedJobCount: 4 });
  expect(watchRun).toHaveBeenCalledWith(
    {
      kind: "apply_batch",
      id: "result_set_batch_1",
      jobIds: ["101", "102", "103", "104"],
    },
    "The filtered Apply batch",
    undefined,
  );

  const states: Record<number, string> = {
    101: "submitted",
    102: "running",
    103: "queued",
    104: "queued",
  };
  const ports = {
    readCommand: vi.fn((name: string, input: { jobIds?: number[] }) => {
      if (name !== "applications_for_jobs") throw new Error(name);
      return Promise.resolve(
        (input.jobIds ?? []).map((jobId, index) => ({
          id: index + 1,
          jobId,
          title: `Engineer ${jobId}`,
          company: `Co ${jobId}`,
          location: "Remote",
          state: states[jobId],
          receiptCheckPending: false,
          attempt: 1,
          mode: "autonomous_submit",
          queuedAt: "2026-12-15T10:00:00.000Z",
          updatedAt: "2026-12-15T10:01:00.000Z",
          submittedAt: null,
          error: states[jobId] === "failed" ? "Site 500" : null,
        })),
      );
    }),
  } as unknown as AssistantHostPorts;

  const run = {
    kind: "apply_batch" as const,
    id: "result_set_batch_1",
    jobIds: ["101", "102", "103", "104"],
  };

  // 1 of 4 settled -> liveActivity only, no premature milestone spam.
  const early = await readRunStatus(ports, run);
  expect(early.done).toBe(false);
  expect(early.liveActivity).toContain("1/4 settled");
  expect(early.milestone).toBeUndefined();

  // 2 of 4 settled -> halfway milestone fires once.
  states[102] = "ready";
  const halfway = await readRunStatus(ports, run);
  expect(halfway.done).toBe(false);
  expect(halfway.milestone).toMatchObject({ key: "batch_half" });
  expect(halfway.milestone?.text).toContain("2/4 settled");

  // A needs_you arrives while 104 is still running -> surfaces immediately.
  states[103] = "needs_you";
  const blocker = await readRunStatus(ports, run);
  expect(blocker.done).toBe(false);
  expect(blocker.milestone).toMatchObject({ key: "batch_needs_you:first" });
  expect(blocker.milestone?.text).toContain("waiting on you");

  // Final job fails -> batch completes with crisp breakdown and attention rows.
  states[104] = "failed";
  const finished = await readRunStatus(ports, run);
  expect(finished.done).toBe(true);
  expect(finished.summary).toBe(
    "Apply batch finished (4 jobs): 1 sent, 1 ready to send, 1 waiting on you, 1 failed.",
  );
  expect(finished.details).toMatchObject({
    batchId: "result_set_batch_1",
    counts: { total: 4, active: 0, submitted: 1, ready: 1, needsYou: 1, failed: 1 },
  });
});

it("tracks apply_queue resume prep until resumes finish writing for Apply", async () => {
  const resumes: Record<
    number,
    { state: string; level: string; approvedAt: string | null; error: string | null }
  > = {
    201: { state: "writing", level: "tailored", approvedAt: null, error: null },
    202: { state: "ready", level: "tailored", approvedAt: null, error: null },
    203: { state: "ready", level: "aggressive", approvedAt: null, error: null },
    204: { state: "failed", level: "light", approvedAt: null, error: "Parse failed" },
  };
  const ports = {
    readCommand: vi.fn((name: string, input: { jobId: number }) => {
      if (name !== "get_resume") throw new Error(name);
      return Promise.resolve({
        job: { id: input.jobId, title: `Role ${input.jobId}`, company: "Co" },
        resume: resumes[input.jobId],
      });
    }),
  } as unknown as AssistantHostPorts;

  const run = {
    kind: "apply_queue" as const,
    id: "rs_prep_1",
    jobIds: ["201", "202", "203", "204"],
  };

  const waiting = await readRunStatus(ports, run);
  expect(waiting.done).toBe(false);
  expect(waiting.liveActivity).toContain("3/4 ready; 1 writing");
  expect(waiting.milestone).toMatchObject({ key: "resume_half" });

  resumes[201]!.state = "ready";
  const done = await readRunStatus(ports, run);
  expect(done.done).toBe(true);
  expect(done.summary).toContain("2 ready for Apply");
  expect(done.summary).toContain("1 Aggressive awaiting your approval");
  expect(done.summary).toContain("1 failed");
  expect(done.details).toMatchObject({
    kind: "resume_prep",
    readyToApplyJobIds: [201, 202],
    needsApprovalJobIds: [203],
  });
});

it("clears liveActivity across all settled states and includes open needs on settled apply_batch attention rows", async () => {
  const settledStates = [
    "submitted",
    "needs_you",
    "stopped",
    "failed",
    "uncertain",
    "ready",
  ] as const;
  for (const state of settledStates) {
    const ports = {
      readCommand: vi.fn((name: string) => {
        if (name === "application_needs") {
          return Promise.resolve(
            state === "needs_you"
              ? [
                  {
                    id: 360,
                    kind: "question",
                    prompt: "Apply anyway?",
                    options: ["Apply anyway (this job)", "Skip this job"],
                  },
                ]
              : [],
          );
        }
        return Promise.resolve(
          ApplicationDetailsSchema.parse({
            application: {
              id: 755,
              jobId: 6187,
              title: "Staff Product Engineer",
              company: "Parloa",
              location: "Remote",
              state,
              receiptCheckPending: false,
              attempt: 1,
              mode: "autonomous_submit",
              queuedAt: "2026-12-15T10:00:00.000Z",
              updatedAt: "2026-12-15T10:01:00.000Z",
              submittedAt: null,
              error: null,
            },
            summary: null,
            detail: null,
            reviewCard: null,
            receipt: null,
            resumeFileName: null,
          }),
        );
      }),
    } as unknown as AssistantHostPorts;
    const status = await readRunStatus(ports, {
      kind: "apply_run",
      id: "755",
      jobIds: ["6187"],
    });
    expect(status.done).toBe(true);
    expect(status.liveActivity).toBeUndefined();
  }

  const batchPorts = {
    readCommand: vi.fn((name: string, input: { jobIds?: number[]; id?: number }) => {
      if (name === "applications_for_jobs") {
        return Promise.resolve([
          {
            id: 755,
            jobId: 6187,
            title: "Staff Product Engineer",
            company: "Parloa",
            location: "Berlin",
            state: "needs_you",
            receiptCheckPending: false,
            attempt: 1,
            mode: "autonomous_submit",
            queuedAt: "2026-12-15T10:00:00.000Z",
            updatedAt: "2026-12-15T10:01:00.000Z",
            submittedAt: null,
            error: null,
          },
          {
            id: 756,
            jobId: 9353,
            title: "Senior Software Engineer",
            company: "Aras Corporation",
            location: "Poland",
            state: "needs_you",
            receiptCheckPending: false,
            attempt: 1,
            mode: "autonomous_submit",
            queuedAt: "2026-12-15T10:00:00.000Z",
            updatedAt: "2026-12-15T10:01:00.000Z",
            submittedAt: null,
            error: null,
          },
        ]);
      }
      if (name === "application_needs") {
        return Promise.resolve([
          {
            id: input.id === 755 ? 360 : 361,
            kind: "question",
            prompt:
              input.id === 755
                ? "Parloa requires Berlin eligibility. Apply anyway?"
                : "Aras requires Poland eligibility. Apply anyway?",
            options: [
              "Apply anyway (this job)",
              "Always apply to jobs I pick",
              "Skip this job",
            ],
          },
        ]);
      }
      throw new Error(name);
    }),
  } as unknown as AssistantHostPorts;

  const batchStatus = await readRunStatus(batchPorts, {
    kind: "apply_batch",
    id: "batch_2",
    jobIds: ["6187", "9353"],
  });
  expect(batchStatus.done).toBe(true);
  expect(batchStatus.liveActivity).toBeUndefined();
  expect(batchStatus.details).toMatchObject({
    attention: [
      {
        applicationId: 755,
        company: "Parloa",
        needs: [
          {
            id: 360,
            options: [
              "Apply anyway (this job)",
              "Always apply to jobs I pick",
              "Skip this job",
            ],
          },
        ],
      },
      {
        applicationId: 756,
        company: "Aras Corporation",
        needs: [
          {
            id: 361,
            options: [
              "Apply anyway (this job)",
              "Always apply to jobs I pick",
              "Skip this job",
            ],
          },
        ],
      },
    ],
  });
});
