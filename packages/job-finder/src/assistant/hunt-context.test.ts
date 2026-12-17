import { randomUUID } from "node:crypto";
import {
  AssistantContextReferenceSchema,
  type AssistantResultSet,
} from "@nestor/contracts";
import { describe, expect, it, vi } from "vitest";
import { createProfileServiceHarness } from "../profile-service.test-support";
import type { AssistantHostPorts } from "./ports";
import { buildContextBlock, screenSelectAll } from "./prompt";
import { followResumeWrites } from "./run-watch";
import type { AssistantToolContext, AssistantTurnSession } from "./tool-kit";
import { followWorkTool } from "./tools/workspace-tools";
import { readAssistantLiveWork } from "./work-state";

/**
 * The whole hunt from the side chat: what the person ticked, and work they
 * started with buttons, reach the model; work the chat starts or is asked to
 * follow reports back by itself.
 */

async function snapshot() {
  const { service } = createProfileServiceHarness();
  return service.read();
}

function listContext(filterSummary: string, selectedIds: string[] = []) {
  return AssistantContextReferenceSchema.parse({
    screen: "discovery",
    capturedAt: "2026-12-16T10:00:00.000Z",
    list: {
      listKind: "jobs",
      selectedIds,
      displayedIds: ["1", "2"],
      totalFilteredCount: 240,
      filterSummary,
    },
  });
}

describe("Select all on a job list", () => {
  it("hands the model the list's own filter selection, not the loaded rows", async () => {
    const filter = {
      stage: "found",
      searchId: null,
      minFit: 65,
      text: "frontend",
      workModes: ["remote"],
    };
    const context = listContext(
      JSON.stringify({ ...filter, allSelected: true, except: [4, 9] }),
    );
    expect(screenSelectAll(context.list!)).toEqual({
      selection: { filter, except: [4, 9] },
    });
    const block = buildContextBlock({
      context,
      resultSets: [],
      snapshot: await snapshot(),
      plan: null,
      grants: [],
      pendingQuestions: [],
      now: "2026-12-16T10:00:00.000Z",
    });
    expect(block).toContain("The person used Select all");
    expect(block).toContain("except 2 they unticked");
    expect(block).toContain(JSON.stringify({ filter, except: [4, 9] }));
    expect(block).not.toContain("No rows are ticked");
  });

  it("prefers the screen's explicit selection and admits a filter cut off at the message limit", () => {
    const filter = { stage: "shortlisted", shortlistStatus: "to_review_unknown" };
    // An explicit selection with an invalid status falls back to the keys.
    expect(
      screenSelectAll(
        listContext(
          JSON.stringify({
            stage: "resume",
            tab: "Approved",
            text: "",
            allSelected: true,
            except: [],
            selection: { filter, except: [] },
          }),
        ).list!,
      ),
    ).toMatchObject({
      selection: { filter: { stage: "resume", text: "" }, except: [] },
    });
    expect(
      screenSelectAll(
        listContext(
          JSON.stringify({
            stage: "resume",
            allSelected: true,
            selection: {
              filter: { stage: "resume", text: "acme" },
              except: [3],
            },
          }),
        ).list!,
      ),
    ).toMatchObject({
      selection: { filter: { stage: "resume", text: "acme" }, except: [3] },
    });
    expect(
      screenSelectAll(
        listContext('{"stage":"found","allSelected":true,"except":[1,2,3').list!,
      ),
    ).toEqual({ selection: null });
    expect(
      screenSelectAll(listContext(JSON.stringify({ stage: "found" })).list!),
    ).toBeNull();
  });

  it("keeps ticked rows as before when Select all is off", async () => {
    const context = listContext(
      JSON.stringify({ stage: "found", allSelected: false, except: [] }),
      ["7", "8"],
    );
    const selected: AssistantResultSet = {
      id: "result_set_ticked",
      conversationId: "c",
      kind: "jobs",
      label: "Selected on screen",
      itemIds: ["7", "8"],
      source: "screen_selection",
      coverage: null,
      pageItems: [],
      pageUrl: null,
      createdAt: "2026-12-16T10:00:00.000Z",
    };
    const block = buildContextBlock({
      context,
      resultSets: [selected],
      snapshot: await snapshot(),
      plan: null,
      grants: [],
      pendingQuestions: [],
      now: "2026-12-16T10:00:00.000Z",
    });
    expect(block).toContain(
      'Rows the person ticked ("these", "the ones I ticked"): result set result_set_ticked (2): 7, 8.',
    );
    expect(block).not.toContain("Select all");
  });
});

describe("work the person started with buttons", () => {
  const reads = (overrides: Record<string, unknown> = {}) =>
    vi.fn((name: string) => {
      if (name in overrides) {
        const value = overrides[name];
        return value instanceof Error
          ? Promise.reject(value)
          : Promise.resolve(value);
      }
      return Promise.reject(new Error(`Unexpected read ${name}`));
    });

  it("puts a running search, Apply work, resume writing and Needs you in the context", async () => {
    const readCommand = reads({
      search_status: {
        search: {
          id: "search_1",
          state: "running",
          startedAt: "2026-12-16T09:58:00.000Z",
          finishedAt: null,
          sourcesDone: 2,
          sourcesTotal: 5,
          added: 7,
        },
        parked: null,
      },
      list_applications: {
        counts: { applying: 3, ready: 1, needs_you: 2, applied: 9 },
      },
      needs_you_counts: {
        question: 2,
        sign_in: 0,
        captcha: 0,
        mfa: 0,
        other: 0,
        total: 2,
      },
      count_jobs: { total: 4 },
    });
    const ports = { readCommand } as unknown as AssistantHostPorts;
    const work = await readAssistantLiveWork(ports, await snapshot());
    expect(work).toMatchObject({
      resumeImport: { active: false },
      search: {
        state: "running",
        sitesChecked: "2/5",
        newJobs: 7,
        followedByThisChat: false,
      },
      applications: { applying: 3, readyToSend: 1, needsYou: 2 },
      needsYouWaiting: 2,
      resumesWriting: 4,
    });
    expect(readCommand).toHaveBeenCalledWith("count_jobs", {
      stage: "shortlisted",
      shortlistStatus: "writing",
    });
    const block = buildContextBlock({
      context: null,
      resultSets: [],
      snapshot: await snapshot(),
      work,
      plan: null,
      grants: [],
      pendingQuestions: [],
      now: "2026-12-16T10:00:00.000Z",
    });
    expect(block).toContain('"sitesChecked":"2/5"');
    expect(block).toContain("call follow_work");
    const followed = await readAssistantLiveWork(ports, await snapshot(), {
      searchIds: new Set(["search_1"]),
    });
    expect(followed.search).toMatchObject({ followedByThisChat: true });
  });

  it("leaves out a part it cannot read instead of failing the turn or saying nothing runs", async () => {
    const ports = {
      readCommand: reads({
        search_status: new Error("busy"),
        list_applications: { rows: [] },
        needs_you_counts: null,
        count_jobs: { total: 0 },
      }),
    } as unknown as AssistantHostPorts;
    const work = await readAssistantLiveWork(ports, await snapshot());
    expect(work).not.toHaveProperty("search");
    expect(work).not.toHaveProperty("applications");
    expect(work).not.toHaveProperty("needsYouWaiting");
    expect(work).toMatchObject({ resumesWriting: 0 });
  });
});

function followSession() {
  const sets = new Map<string, AssistantResultSet>();
  const session = {
    assertCurrent: () => undefined,
    watchRun: vi.fn(() => Promise.resolve()),
    createResultSet: vi.fn(
      (input: Parameters<AssistantTurnSession["createResultSet"]>[0]) => {
        const set = {
          coverage: null,
          pageItems: [],
          pageUrl: null,
          ...input,
          itemIds: [...input.itemIds],
          id: randomUUID(),
          conversationId: "c",
          createdAt: "2026-12-16T10:00:00.000Z",
        } as AssistantResultSet;
        sets.set(set.id, set);
        return Promise.resolve(set);
      },
    ),
    saveResultSet: vi.fn((set: AssistantResultSet) => {
      sets.set(set.id, set);
      return Promise.resolve();
    }),
  };
  return { session, sets };
}

describe("following background work", () => {
  it("reports resumes written in one turn together, under one saved job list", async () => {
    const { session, sets } = followSession();
    const first = await followResumeWrites({
      jobIds: [5],
      session: session as unknown as AssistantTurnSession,
      what: "The resume writing the person asked for",
    });
    const second = await followResumeWrites({
      jobIds: [6, 5],
      session: session as unknown as AssistantTurnSession,
      what: "The resume writing the person asked for",
    });
    expect(second?.batchId).toBe(first?.batchId);
    expect(second?.trackedJobCount).toBe(2);
    expect(session.createResultSet).toHaveBeenCalledTimes(1);
    expect(sets.get(first!.batchId)).toMatchObject({
      itemIds: ["5", "6"],
      label: "Resumes being written (2 jobs)",
    });
    expect(session.watchRun).toHaveBeenLastCalledWith(
      { kind: "apply_queue", id: first!.batchId, jobIds: ["5", "6"] },
      "The resume writing the person asked for",
      undefined,
    );
    // A new turn starts a new list.
    const { session: next } = followSession();
    const third = await followResumeWrites({
      jobIds: [7],
      session: next as unknown as AssistantTurnSession,
      what: "x",
    });
    expect(third?.batchId).not.toBe(first?.batchId);
  });

  it("follows a search the person started with Search without owning it", async () => {
    const { session } = followSession();
    const readCommand = vi.fn(() =>
      Promise.resolve({
        search: {
          id: "search_9",
          state: "running",
          sourcesDone: 1,
          sourcesTotal: 3,
          added: 2,
        },
        parked: null,
      }),
    );
    const result = await followWorkTool.execute({ search: true }, {
      session,
      ports: { readCommand },
    } as unknown as AssistantToolContext);
    expect(session.watchRun).toHaveBeenCalledWith(
      { kind: "discovery", id: "search_9", jobIds: [] },
      expect.stringContaining("asked this chat to follow"),
      { follow: true },
    );
    expect(result.summary).toContain("Following the running search");
  });

  it("follows the person's Apply work and resume writing by job, and says what is not running", async () => {
    const { session } = followSession();
    const row = (jobId: number, state: string) => ({
      id: 100 + jobId,
      jobId,
      title: `Engineer ${jobId}`,
      company: `Co ${jobId}`,
      location: "Remote",
      state,
      receiptCheckPending: false,
    });
    const readCommand = vi.fn((name: string, input: { jobId?: number }) => {
      if (name === "applications_for_jobs")
        return Promise.resolve([row(1, "running"), row(3, "submitted")]);
      if (name === "get_resume")
        return Promise.resolve({
          job: { id: input.jobId },
          resume: input.jobId === 2 ? { state: "writing" } : { state: "ready" },
        });
      return Promise.reject(new Error(name));
    });
    const result = await followWorkTool.execute({ jobIds: [1, 2, 3] }, {
      session,
      ports: { readCommand },
    } as unknown as AssistantToolContext);
    expect(session.watchRun).toHaveBeenCalledWith(
      { kind: "apply_run", id: "101", jobIds: ["1"] },
      expect.any(String),
      { follow: true },
    );
    expect(session.watchRun).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "apply_queue", jobIds: ["2"] }),
      expect.any(String),
      { follow: true },
    );
    expect(result.summary).toContain("Following 1 application");
    expect(result.summary).toContain("Following 1 resume being written");
    expect(result.summary).toContain("Nothing is running for 1 job");
  });

  it("asks for something to follow", async () => {
    await expect(
      followWorkTool.execute({}, {
        session: followSession().session,
        ports: {},
      } as unknown as AssistantToolContext),
    ).rejects.toThrow("Pass search true, jobIds, or both.");
  });

  it("checks and follows more than 200 writing resumes without a hidden cutoff", async () => {
    const { session } = followSession();
    const jobIds = Array.from({ length: 240 }, (_, index) => index + 1);
    const readCommand = vi.fn((name: string, input: { jobId?: number }) => {
      if (name === "applications_for_jobs") return Promise.resolve([]);
      if (name === "get_resume")
        return Promise.resolve({
          job: { id: input.jobId },
          resume: { state: "writing" },
        });
      return Promise.reject(new Error(name));
    });
    const parsed = followWorkTool.input.parse({ jobIds });
    const result = await followWorkTool.execute(parsed, {
      session,
      ports: { readCommand },
    } as unknown as AssistantToolContext);

    expect(result.summary).toContain("Following 240 resumes being written");
    expect(result.summary).not.toContain("Nothing is running");
    expect(result.data).toMatchObject({
      jobs: {
        followedApplications: 0,
        followedResumes: 240,
        notRunning: [],
      },
    });
    expect(session.watchRun).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "apply_queue",
        jobIds: jobIds.map(String),
      }),
      expect.any(String),
      { follow: true },
    );
  });

  it("reports failed resume reads as unreadable rather than idle", async () => {
    const { session } = followSession();
    const readCommand = vi.fn((name: string, input: { jobId?: number }) => {
      if (name === "applications_for_jobs") return Promise.resolve([]);
      if (name === "get_resume") {
        if (input.jobId === 2) return Promise.reject(new Error("store busy"));
        return Promise.resolve({
          job: { id: input.jobId },
          resume: input.jobId === 1 ? { state: "writing" } : { state: "ready" },
        });
      }
      return Promise.reject(new Error(name));
    });
    const result = await followWorkTool.execute({ jobIds: [1, 2, 3] }, {
      session,
      ports: { readCommand },
    } as unknown as AssistantToolContext);

    expect(result.summary).toContain("Following 1 resume being written");
    expect(result.summary).toContain("Nothing is running for 1 job");
    expect(result.summary).toContain("Could not read resume status for 1 job");
    expect(result.data).toMatchObject({
      jobs: {
        followedResumes: 1,
        notRunning: [3],
        unreadable: [2],
      },
    });
  });

  it("accepts more than 500 jobIds without an arbitrary schema cap", () => {
    const ids = Array.from({ length: 525 }, (_, index) => index + 1);
    const parsed = followWorkTool.input.parse({ jobIds: ids });
    expect(parsed.jobIds).toHaveLength(525);
  });
});
