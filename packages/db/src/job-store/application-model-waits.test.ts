import type { FoundJob, JobChange } from "@nestor/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createActivityStore } from "./activity";
import { createApplicationStore } from "./applications";
import { openJobStore, type JobStore } from "./job-store";
import { createTrackerStore } from "./tracker";

const NOW = Date.parse("2026-12-14T12:00:00.000Z");

let store: JobStore;
let jobIds: number[];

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

function application(jobId: number, state: string, attempt = 1): number {
  store
    .sql(
      `INSERT INTO applications (job_id, mode, state, attempt, queued_at, updated_at)
       VALUES (?, 'confirm_before_submit', ?, ?, ?, ?)`,
    )
    .run(jobId, state, attempt, NOW, NOW);
  store
    .sql(
      `INSERT INTO tracker (job_id, status, status_at) VALUES (?, 'applying', ?)
       ON CONFLICT(job_id) DO UPDATE SET status = 'applying'`,
    )
    .run(jobId, NOW);
  return (
    store.sql("SELECT id FROM applications WHERE job_id = ?").get(jobId) as {
      id: number;
    }
  ).id;
}

function views(jobId: number) {
  const applications = createApplicationStore(store);
  const [row] = applications.forJobs([jobId]);
  return {
    row: row?.modelWait,
    activity: createActivityStore(store)
      .feed(NOW)
      .applications.find((item) => item.jobId === jobId)?.modelWait,
    tracker: createTrackerStore(store)
      .list({})
      .rows.find((item) => item.id === jobId)?.modelWait,
  };
}

beforeEach(() => {
  store = openJobStore(":memory:");
  ({ added: jobIds } = store.saveFoundJobs({
    searchId: null,
    jobs: Array.from({ length: 3 }, (_, n) => job(n + 1)),
  }));
});

afterEach(() => store.close());

describe("application model waits", () => {
  it("shows a running attempt's wait in every view and clears it", () => {
    const jobId = jobIds[0]!;
    const id = application(jobId, "running", 2);
    const applications = createApplicationStore(store);
    const changes: JobChange[] = [];
    const stop = store.onChange((change) => changes.push(change));

    expect(views(jobId)).toEqual({
      row: undefined,
      activity: undefined,
      tracker: undefined,
    });
    applications.setModelWait(id, 2, "waiting");
    expect(views(jobId)).toEqual({
      row: "waiting",
      activity: "waiting",
      tracker: "waiting",
    });
    applications.setModelWait(id, 2, "waiting");
    applications.setModelWait(id, 2, "reconnecting");
    expect(views(jobId).activity).toBe("reconnecting");
    applications.setModelWait(id, 2, null);
    applications.setModelWait(id, 2, null);
    expect(views(jobId)).toEqual({
      row: undefined,
      activity: undefined,
      tracker: undefined,
    });
    // Each transition refreshes live status without announcing a stage or
    // queue change to the scheduler, counts or job lists.
    expect(changes).toEqual(
      Array(3).fill({
        cause: "application_progress",
        stages: [],
        ids: [jobId],
        searchId: null,
      }),
    );
    // Status only: nothing in the database changed.
    expect(
      store
        .sql("SELECT state, updated_at FROM applications WHERE id = ?")
        .get(id),
    ).toEqual({ state: "running", updated_at: NOW });
    stop();
  });

  it("sending and receipt checks keep their own words", () => {
    const sending = application(jobIds[0]!, "submitting");
    const checking = application(jobIds[1]!, "uncertain");
    store
      .sql(
        "INSERT INTO application_receipt_checks (application_id, attempt) VALUES (?, 1)",
      )
      .run(checking);
    const applications = createApplicationStore(store);
    applications.setModelWait(sending, 1, "reconnecting");
    applications.setModelWait(checking, 1, "waiting");
    expect(views(jobIds[0]!)).toEqual({
      row: undefined,
      activity: undefined,
      tracker: undefined,
    });
    expect(views(jobIds[1]!)).toEqual({
      row: undefined,
      activity: undefined,
      tracker: undefined,
    });
  });

  it("an ended attempt never clears or shows over the next one", () => {
    const jobId = jobIds[0]!;
    const id = application(jobId, "running", 1);
    const applications = createApplicationStore(store);
    applications.setModelWait(id, 1, "reconnecting");
    store.sql("UPDATE applications SET attempt = 2 WHERE id = ?").run(id);
    // The old attempt's wait is not shown for the new attempt.
    expect(views(jobId).row).toBeUndefined();
    applications.setModelWait(id, 2, "waiting");
    const late: JobChange[] = [];
    const stop = store.onChange((change) => late.push(change));
    applications.setModelWait(id, 1, "reconnecting");
    applications.setModelWait(id, 1, null);
    expect(views(jobId)).toEqual({
      row: "waiting",
      activity: "waiting",
      tracker: "waiting",
    });
    expect(late).toEqual([]);
    stop();
  });
});
