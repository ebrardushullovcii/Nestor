import {
  AI_ACCESS_MESSAGES,
  JobSearchSettingsSchema,
  NESTOR_REQUEST_REJECTED_MESSAGE,
  type FoundJob,
} from "@nestor/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createActivityControlStore } from "./activity-control";
import { createActivityStore } from "./activity";
import { openJobStore, type JobStore } from "./job-store";

const NOW = Date.parse("2026-10-26T12:00:00.000Z");
const HOUR = 3_600_000;

let store: JobStore;
let ids: number[];

function job(n: number): FoundJob {
  return {
    title: `Analyst ${n}`,
    company: `Spool ${n}`,
    location: "Remote",
    workModes: ["remote"],
    url: `https://board.example.test/jobs/${n}`,
    applyUrl: null,
    sourceId: "board",
    sourceLabel: "Example Board",
    sourceJobId: String(n),
    postedAt: null,
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: null,
    summary: null,
    description: `Listing ${n}`,
  };
}

function resume(jobId: number, state: string, at: number) {
  store
    .sql(
      "INSERT INTO resumes (job_id, level, state, updated_at) VALUES (?, 'tailored', ?, ?)",
    )
    .run(jobId, state, at);
}

function application(jobId: number, state: string, at: number) {
  store
    .sql(
      `INSERT INTO applications (job_id, mode, state, queued_at, updated_at)
       VALUES (?, 'confirm_before_submit', ?, ?, ?)`,
    )
    .run(jobId, state, at, at);
}

beforeEach(() => {
  store = openJobStore(":memory:");
  ({ added: ids } = store.saveFoundJobs({
    searchId: null,
    jobs: Array.from({ length: 9 }, (_, n) => job(n + 1)),
  }));
});

afterEach(() => store.close());

describe("activity feed", () => {
  it("does not show an answered application awaiting resume approval as running", () => {
    const jobId = ids[0]!;
    store.sql("UPDATE jobs SET stage='shortlisted' WHERE id=?").run(jobId);
    resume(jobId, "ready", NOW);
    store
      .sql("UPDATE resumes SET level='aggressive' WHERE job_id=?")
      .run(jobId);
    application(jobId, "queued", NOW);
    const feed = createActivityStore(store).feed(NOW);
    expect(feed.applications).toEqual([]);
    expect(feed.running).toBe(0);
    expect(feed.resumes).toMatchObject([{ jobId, needsApproval: true }]);
  });

  it("lists running work and what finished in the last day, leaving waiting-on-you to Needs you", () => {
    resume(ids[0]!, "writing", NOW - HOUR);
    resume(ids[1]!, "ready", NOW - 2 * HOUR);
    resume(ids[2]!, "ready", NOW - 30 * HOUR);
    application(ids[3]!, "running", NOW - HOUR);
    application(ids[4]!, "needs_you", NOW - HOUR);
    application(ids[5]!, "submitted", NOW - 3 * HOUR);
    application(ids[6]!, "failed", NOW - 26 * HOUR);
    const search = store.searches.start(JobSearchSettingsSchema.parse({}), 4);

    const feed = createActivityStore(store).feed(NOW);

    expect(feed.searches.map((row) => [row.id, row.state])).toEqual([
      [search.id, "running"],
    ]);
    expect(feed.resumes.map((row) => [row.jobId, row.state])).toEqual([
      [ids[0], "writing"],
      [ids[1], "ready"],
    ]);
    expect(feed.resumes[0]?.title).toBe("Analyst 1");
    expect(feed.resumes[0]?.stage).toBe("found");
    expect(feed.applications.map((row) => [row.jobId, row.state])).toEqual([
      [ids[3], "running"],
      [ids[5], "submitted"],
    ]);
    expect(feed.running).toBe(3);
  });

  it("counts one worker for six chosen jobs and keeps the other five visible", () => {
    application(ids[0]!, "running", NOW - HOUR);
    for (const id of ids.slice(1, 6)) application(id, "queued", NOW);
    const feed = createActivityStore(store).feed(NOW);
    expect(feed.running).toBe(1);
    expect(feed.applications.map((item) => item.state)).toEqual([
      "running",
      "queued",
      "queued",
      "queued",
      "queued",
      "queued",
    ]);
    expect(feed.offlineHeld).toBeUndefined();
  });

  it("keeps refused work in the queue past the finished history window", () => {
    application(ids[0]!, "failed", NOW - 30 * HOUR);
    store
      .sql("UPDATE applications SET error=?")
      .run(AI_ACCESS_MESSAGES.permission);
    resume(ids[1]!, "failed", NOW - 30 * HOUR);
    store
      .sql("UPDATE resumes SET posting_result_json=?")
      .run(JSON.stringify({ failure: { stage: "write", kind: "ai_access" } }));
    const activity = createActivityStore(store).feed(NOW);
    expect(activity.running).toBe(0);
    expect(activity.applications).toMatchObject([
      { jobId: ids[0], error: AI_ACCESS_MESSAGES.permission },
    ]);
    expect(activity.resumes).toMatchObject([
      { jobId: ids[1], failure: { kind: "ai_access" } },
    ]);
  });

  it("keeps older active work in view ahead of large queues and counts the overflow", () => {
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: Array.from({ length: 20 }, (_, n) => job(n + 10)),
    });
    for (const id of added) {
      application(id, "queued", NOW);
      resume(id, "queued", NOW);
    }
    application(ids[0]!, "running", NOW - HOUR);
    application(ids[1]!, "submitting", NOW - HOUR);
    resume(ids[2]!, "writing", NOW - HOUR);
    const feed = createActivityStore(store).feed(NOW);
    expect(feed.running).toBe(3);
    expect(
      feed.applications
        .slice(0, 2)
        .map((row) => row.state)
        .sort(),
    ).toEqual(["running", "submitting"]);
    expect(feed.resumes[0]?.state).toBe("writing");
    expect(feed.applications).toHaveLength(12);
    expect(feed.resumes).toHaveLength(11);
    expect(feed.moreQueuedApplications).toBe(10);
    expect(feed.moreQueuedResumes).toBe(10);
  });

  it("notifies Activity of a pause while the current job keeps running", () => {
    application(ids[0]!, "running", NOW);
    application(ids[1]!, "queued", NOW);
    const activity = createActivityStore(store);
    const updates: number[] = [];
    const unsubscribe = activity.onChange(() =>
      updates.push(activity.feed(NOW).running),
    );
    const control = createActivityControlStore(store);
    control.save({
      paused: true,
      pauseBehavior: "finish_current",
      pausedAt: null,
      reason: null,
    });
    expect(activity.feed(NOW).applyPaused).toBe(true);
    control.save({ paused: false, pausedAt: null, reason: null });
    expect(activity.feed(NOW).applyPaused).toBeUndefined();
    expect(updates).toEqual([1, 1]);
    unsubscribe();
  });

  it("counts a receipt check only while the worker is investigating", async () => {
    application(ids[0]!, "queued", NOW - HOUR);
    application(ids[1]!, "running", NOW - HOUR);
    application(ids[2]!, "uncertain", NOW - HOUR);
    application(ids[3]!, "queued", NOW - HOUR);
    application(ids[4]!, "uncertain", NOW - HOUR);
    const [uncertain] = store
      .sql("SELECT id FROM applications WHERE job_id = ?")
      .all(ids[2]!) as { id: number }[];
    store
      .sql(
        "INSERT INTO application_receipt_checks (application_id, attempt) VALUES (?, 1)",
      )
      .run(uncertain!.id);
    // Parked work waits for a restart, not the connection.
    store
      .sql("UPDATE applications SET error = ? WHERE job_id = ?")
      .run(NESTOR_REQUEST_REJECTED_MESSAGE, ids[3]!);
    resume(ids[5]!, "writing", NOW - HOUR);

    const activity = createActivityStore(store);
    const feed = activity.feed(NOW);
    expect(feed.running).toBe(2);
    expect(feed.offlineHeld).toBeUndefined();
    const updates: number[] = [];
    const unsubscribe = activity.onChange(() =>
      updates.push(activity.feed(NOW).running),
    );
    const check = Promise.reject(new Error("Provider unavailable"));
    createActivityStore(store).trackReceiptCheck(uncertain!.id, check);
    const checking = activity.feed(NOW);
    expect(checking.running).toBe(3);
    expect(checking.offlineHeld).toBe(1);
    expect(
      checking.applications.find((row) => row.jobId === ids[2])
        ?.receiptCheckRunning,
    ).toBe(true);
    await expect(check).rejects.toThrow("Provider unavailable");
    expect(updates).toEqual([3, 2]);
    unsubscribe();
    expect(activity.feed(NOW).offlineHeld).toBeUndefined();
    expect(feed.requestRejected).toBe(true);
    expect(
      feed.applications.find((row) => row.jobId === ids[2])
        ?.receiptCheckPending,
    ).toBe(true);
    // An uncertain send with no check pending is neither running nor held.
    expect(
      feed.applications.find((row) => row.jobId === ids[4])
        ?.receiptCheckPending,
    ).toBeUndefined();
  });

  it("leaves offlineHeld out when nothing waits on the connection", () => {
    application(ids[0]!, "running", NOW - HOUR);
    const feed = createActivityStore(store).feed(NOW);
    expect(feed.running).toBe(1);
    expect(feed.offlineHeld).toBeUndefined();
  });

  it("marks a resume that uses the imported file as original", () => {
    resume(ids[0]!, "ready", NOW - HOUR);
    resume(ids[1]!, "ready", NOW - HOUR);
    store
      .sql("UPDATE resumes SET level = 'original' WHERE job_id = ?")
      .run(ids[0]!);
    const resumes = createActivityStore(store).feed(NOW).resumes;
    expect(resumes.find((row) => row.jobId === ids[0])?.original).toBe(true);
    expect(
      resumes.find((row) => row.jobId === ids[1])?.original,
    ).toBeUndefined();
  });

  it("counts a job moved away and back again as moved on since", () => {
    const first = store.moveJobs({
      selection: { ids: [ids[0]!] },
      to: "hidden",
    });
    store.moveJobs({ selection: { ids: [ids[0]!] }, to: "found" });
    store.moveJobs({ selection: { ids: [ids[0]!] }, to: "hidden" });

    const moves = createActivityStore(store).feed().moves;

    expect(moves.find((move) => move.id === first.moveId)?.stillThere).toBe(0);
    expect(moves[0]?.stillThere).toBe(1);
  });

  it("lists the person's moves of the day, and how many jobs each still holds", () => {
    const shortlist = store.moveJobs({
      selection: { ids: [ids[0]!, ids[1]!] },
      to: "shortlisted",
    });
    const hide = store.moveJobs({
      selection: { ids: [ids[2]!] },
      to: "hidden",
    });
    // Something else moved one shortlisted job on since.
    store.setStage([ids[1]!], "applied");

    const moves = createActivityStore(store).feed().moves;

    expect(
      moves.map((move) => [move.id, move.to, move.count, move.stillThere]),
    ).toEqual([
      [hide.moveId, "hidden", 1, 1],
      [shortlist.moveId, "shortlisted", 2, 1],
    ]);
    expect(moves[1]).toMatchObject({
      from: ["found"],
      title: "Analyst 1",
      company: "Spool 1",
    });

    store.undoMove(hide.moveId!);
    expect(
      createActivityStore(store)
        .feed()
        .moves.map((move) => move.id),
    ).toEqual([shortlist.moveId]);
  });

  it("keeps a finished search for a day", () => {
    const search = store.searches.start(JobSearchSettingsSchema.parse({}), 2);
    store.searches.finish(search.id, "done");
    const finishedAt = Date.now();
    const activity = createActivityStore(store);
    expect(activity.feed(finishedAt + HOUR).searches[0]?.state).toBe("done");
    expect(activity.feed(finishedAt + 25 * HOUR).searches).toEqual([]);
    expect(activity.feed(finishedAt + HOUR).running).toBe(0);
  });

  it("includes structured posting verdicts, failure metadata, and Aggressive approval state on resume activity rows", () => {
    store
      .sql(
        `INSERT INTO resumes (job_id, level, state, approved_at, updated_at, error, recoverable_read, posting_result_json)
         VALUES (?, 'aggressive', 'ready', NULL, ?, NULL, 0, NULL)`,
      )
      .run(ids[0]!, NOW - 10_000);
    store
      .sql(
        `INSERT INTO resumes (job_id, level, state, updated_at, error, recoverable_read, posting_result_json)
         VALUES (?, 'tailored', 'failed', ?, 'The posting is excluded: Cooldown.', 0, ?)`,
      )
      .run(
        ids[1]!,
        NOW - 20_000,
        JSON.stringify({
          category: "person_exclusion",
          reason: "90-day cooldown active.",
          exclusionKind: "cooldown",
        }),
      );
    store
      .sql(
        `INSERT INTO resumes (job_id, level, state, updated_at, error, recoverable_read, posting_result_json)
         VALUES (?, 'tailored', 'failed', ?, 'Security check blocked access.', 1, ?)`,
      )
      .run(
        ids[2]!,
        NOW - 30_000,
        JSON.stringify({
          failure: { stage: "verify", kind: "site_protection" },
        }),
      );
    store
      .sql(
        `INSERT INTO resumes (job_id, level, state, updated_at, error, recoverable_read, posting_result_json)
         VALUES (?, 'tailored', 'failed', ?, 'Legacy timeout', 0, NULL)`,
      )
      .run(ids[3]!, NOW - 40_000);

    const resumes = createActivityStore(store).feed(NOW).resumes;
    expect(resumes.find((r) => r.jobId === ids[0])).toMatchObject({
      state: "ready",
      needsApproval: true,
    });
    expect(resumes.find((r) => r.jobId === ids[1])).toMatchObject({
      state: "failed",
      postingResult: {
        category: "person_exclusion",
        reason: "90-day cooldown active.",
        exclusionKind: "cooldown",
      },
    });
    expect(resumes.find((r) => r.jobId === ids[2])).toMatchObject({
      state: "failed",
      recoverableRead: true,
      failure: { stage: "verify", kind: "site_protection" },
    });
    const legacy = resumes.find((r) => r.jobId === ids[3])!;
    expect(legacy.state).toBe("failed");
    expect(legacy.postingResult).toBeUndefined();
    expect(legacy.recoverableRead).toBeUndefined();
    expect(legacy.failure).toBeUndefined();
  });
});
