import {
  DEFAULT_DAILY_RUN_TIME_LOCAL,
  SubmissionOutcomeRecordSchema,
  type FoundJob,
} from "@nestor/contracts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { createApplicationStore } from "./applications";
import { createDailyRunStore } from "./daily-run";
import {
  approveOriginalResumesForTests,
  openJobStore,
  type JobStore,
} from "./job-store";

const stores: JobStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const dir of tempDirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function makeJob(n: number): FoundJob {
  return {
    title: `Software Engineer ${n}`,
    company: `Northwind ${n}`,
    location: "Remote",
    workModes: ["remote"],
    url: `https://jobs.example.test/role/${n}`,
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
    description: `Role ${n}`,
  };
}

describe("daily run SQLite store", () => {
  it("persists schedule defaults and updates across database reopen", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "nestor-daily-run-"));
    tempDirs.push(dir);
    const dbPath = path.join(dir, "job-finder.sqlite");

    const store1 = openJobStore(dbPath);
    const daily1 = createDailyRunStore(store1);
    expect(daily1.readSchedule()).toEqual({
      enabled: false,
      cadence: "daily",
      timeLocal: DEFAULT_DAILY_RUN_TIME_LOCAL,
      minFit: null,
      postedWithin: "month",
      dailySendCap: null,
      nextRunAt: null,
      lastRunAt: null,
      activeCycleId: null,
    });

    const nextRunAtMs = Date.UTC(2026, 11, 9, 9, 0, 0);
    daily1.saveSchedule(
      {
        enabled: true,
        timeLocal: "08:30",
        minFit: 75,
        postedWithin: "any",
        dailySendCap: 25,
        nextRunAtMs,
      },
      Date.UTC(2026, 11, 8, 12, 0, 0),
    );
    store1.close();

    const store2 = openJobStore(dbPath);
    stores.push(store2);
    const daily2 = createDailyRunStore(store2);
    expect(daily2.readSchedule()).toEqual({
      enabled: true,
      cadence: "daily",
      timeLocal: "08:30",
      minFit: 75,
      postedWithin: "any",
      dailySendCap: 25,
      nextRunAt: new Date(nextRunAtMs).toISOString(),
      lastRunAt: null,
      activeCycleId: null,
    });
  });

  it("deduplicates concurrent startCycle calls and recovers interrupted cycles without touching applications or uncertain sends", () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const daily = createDailyRunStore(store);
    const applications = createApplicationStore(store);

    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: [makeJob(1), makeJob(2)],
    });
    approveOriginalResumesForTests(store, added);
    applications.applyJobs({ selection: { ids: added } });

    const uncertainOutcome = SubmissionOutcomeRecordSchema.parse({
      id: "uncertain_1",
      preflightId: "preflight_1",
      idempotencyKey: "send_1",
      authorityEnvelopeId: "permission_1",
      authorityRevision: 1,
      jobId: String(added[0]!),
      applicationRecordId: "application_1",
      runId: "application_run_1",
      resultId: "application_1_attempt_1",
      outcome: "outcome_uncertain",
      attemptedAt: new Date().toISOString(),
      verifiedAt: null,
      evidence: [],
      retry: { eligible: false, blockReason: "outcome_uncertain" },
    });
    store
      .sql(
        "UPDATE applications SET state = 'uncertain', submission_outcome_json = ? WHERE job_id = ?",
      )
      .run(JSON.stringify(uncertainOutcome), added[0]!);

    const first = daily.startCycle({
      trigger: "scheduled",
      startedAtMs: 1_700_000_000_000,
      nextRunAtMs: 1_700_086_400_000,
    });
    const second = daily.startCycle({
      trigger: "catch_up",
      startedAtMs: 1_700_000_001_000,
      nextRunAtMs: 1_700_172_800_000,
    });
    expect(second.id).toBe(first.id);
    expect(daily.readSchedule().activeCycleId).toBe(first.id);

    const recovered = daily.recoverInterruptedCycles(1_700_000_050_000);
    expect(recovered).toBe(1);
    expect(daily.readSchedule().activeCycleId).toBeNull();
    expect(daily.getCycle(first.id)?.status).toBe("stopped");

    // Uncertain application remains untouched and is never re-queued.
    const uncertainApp = applications.forJobs([added[0]!])[0]!;
    expect(uncertainApp.state).toBe("uncertain");
    expect(daily.hasUnsettledUncertainSend(added[0]!)).toBe(true);
    expect(
      applications.applyJobs({
        selection: { ids: [added[0]!] },
        bulk: true,
      }).queued,
    ).toBe(0);
  });

  it("blocks re-queueing failed rows carrying outcome_uncertain and filters ineligible or uncertain jobs from auto-shortlist", () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const daily = createDailyRunStore(store);
    const applications = createApplicationStore(store);

    const nowMs = Date.now();
    const { added } = store.saveFoundJobs({
      searchId: "search_1",
      jobs: [makeJob(1), makeJob(2), makeJob(3), makeJob(4)],
    });
    // Job 1: strong fit, eligible -> INCLUDED
    store.setFit([
      {
        id: added[0]!,
        score: 88,
        summary: "Strong match",
        reasons: ["Matches stack"],
        gaps: [],
      },
      // Job 2: below minFit -> EXCLUDED
      {
        id: added[1]!,
        score: 45,
        summary: "Low fit",
        reasons: [],
        gaps: ["Different domain"],
      },
      // Job 3: high score but fit model flagged eligibility limit -> EXCLUDED
      {
        id: added[2]!,
        score: 80,
        summary: "Requires local work authorization",
        reasons: [],
        gaps: ["Eligibility"],
        limit: { kind: "eligibility", countries: ["United States"] },
      },
      // Job 4: high fit, but has failed application with outcome_uncertain -> EXCLUDED & blocked from applyJobs
      {
        id: added[3]!,
        score: 90,
        summary: "Strong match",
        reasons: ["Great fit"],
        gaps: [],
      },
    ]);

    approveOriginalResumesForTests(store, [added[3]!]);
    applications.applyJobs({ selection: { ids: [added[3]!] } });
    const uncertainReceipt = SubmissionOutcomeRecordSchema.parse({
      id: "uncertain_4",
      preflightId: "preflight_4",
      idempotencyKey: "send_4",
      authorityEnvelopeId: "permission_4",
      authorityRevision: 1,
      jobId: String(added[3]!),
      applicationRecordId: "application_4",
      runId: "application_run_4",
      resultId: "application_4_attempt_1",
      outcome: "outcome_uncertain",
      attemptedAt: new Date(nowMs).toISOString(),
      verifiedAt: null,
      evidence: [],
      retry: { eligible: false, blockReason: "outcome_uncertain" },
    });
    store
      .sql(
        "UPDATE applications SET state = 'failed', submission_outcome_json = ? WHERE job_id = ?",
      )
      .run(JSON.stringify(uncertainReceipt), added[3]!);

    expect(daily.hasUnsettledUncertainSend(added[3]!)).toBe(true);
    expect(
      applications.applyJobs({
        selection: { ids: [added[3]!] },
        bulk: true,
      }).queued,
    ).toBe(0);
    expect(
      applications.applyJobs({
        selection: { ids: [added[3]!] },
        bulk: false,
      }).queued,
    ).toBe(0);

    const eligible = daily.findEligibleFoundJobsForCycle({
      searchId: "search_1",
      sinceMs: nowMs - 10_000,
      minFit: 65,
    });
    expect(eligible).toEqual([added[0]!]);
  });

  it("counts confirmed sends since local day start accurately", () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const daily = createDailyRunStore(store);
    const applications = createApplicationStore(store);

    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: [makeJob(1), makeJob(2), makeJob(3)],
    });
    approveOriginalResumesForTests(store, added);
    applications.applyJobs({ selection: { ids: added } });

    const dayStart = Date.UTC(2026, 11, 8, 0, 0, 0);
    store
      .sql(
        "UPDATE applications SET state = 'submitted', submitted_at = ? WHERE job_id = ?",
      )
      .run(dayStart - 60_000, added[0]!);
    store
      .sql(
        "UPDATE applications SET state = 'submitted', submitted_at = ? WHERE job_id = ?",
      )
      .run(dayStart + 3_600_000, added[1]!);
    store
      .sql("UPDATE applications SET state = 'needs_you' WHERE job_id = ?")
      .run(added[2]!);

    expect(daily.countConfirmedSendsSince(dayStart)).toBe(1);
  });

  it("upgrades an existing daily_run_schedule table lacking posted_within to default 'month'", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "nestor-daily-run-upgrade-"));
    tempDirs.push(dir);
    const dbPath = path.join(dir, "job-finder.sqlite");

    const initial = openJobStore(dbPath);
    initial.close();

    // Simulate a pre-Track-D SQLite DB whose daily_run_schedule table predates posted_within.
    const { DatabaseSync } = await import("node:sqlite");
    const raw = new DatabaseSync(dbPath);
    raw.exec(`
      DROP TABLE daily_run_schedule;
      CREATE TABLE daily_run_schedule (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        enabled INTEGER NOT NULL DEFAULT 0,
        cadence TEXT NOT NULL DEFAULT 'daily' CHECK (cadence IN ('daily')),
        time_local TEXT NOT NULL DEFAULT '09:00',
        daily_send_cap INTEGER,
        min_fit INTEGER,
        next_run_at INTEGER,
        last_run_at INTEGER,
        active_cycle_id TEXT,
        updated_at INTEGER NOT NULL DEFAULT 0
      );
      INSERT INTO daily_run_schedule (id, enabled, cadence, time_local, daily_send_cap, min_fit, updated_at)
        VALUES (1, 1, 'daily', '09:00', 30, 65, 100);
    `);
    raw.close();

    const upgraded = openJobStore(dbPath);
    stores.push(upgraded);
    const daily = createDailyRunStore(upgraded);
    expect(daily.readSchedule()).toMatchObject({
      enabled: true,
      timeLocal: "09:00",
      dailySendCap: 30,
      minFit: 65,
      postedWithin: "month",
    });
  });

  it("un-strands older Found backlog across prior searches, honors postedWithin while keeping active-openings ATS roles, and orders by fit_score DESC, found_at DESC, id DESC", () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const daily = createDailyRunStore(store);

    const nowMs = Date.UTC(2026, 11, 9, 12, 0, 0);
    const dayMs = 86_400_000;
    const { added } = store.saveFoundJobs({
      searchId: "older_search_14",
      jobs: [
        {
          ...makeJob(1),
          url: "https://generic-board.example.test/jobs/1",
          postedAt: new Date(nowMs - 45 * dayMs).toISOString(),
        },
        {
          ...makeJob(2),
          url: "https://jobs.greenhouse.io/acme/jobs/2",
          postedAt: new Date(nowMs - 60 * dayMs).toISOString(),
        },
        {
          ...makeJob(3),
          url: "https://generic-board.example.test/jobs/3",
          postedAt: null,
        },
        {
          ...makeJob(4),
          url: "https://generic-board.example.test/jobs/4",
          postedAt: new Date(nowMs - 5 * dayMs).toISOString(),
        },
      ],
    });
    const [oldGeneric, oldAts, undated, recentSameFit] = added as [
      number,
      number,
      number,
      number,
    ];
    // Backdate seen_at and set distinct found_at timestamps for tie-break ordering.
    store
      .sql("UPDATE jobs SET seen_at = ?, found_at = ? WHERE id = ?")
      .run(nowMs - 20 * dayMs, nowMs - 20 * dayMs, oldGeneric);
    store
      .sql("UPDATE jobs SET seen_at = ?, found_at = ? WHERE id = ?")
      .run(nowMs - 15 * dayMs, nowMs - 15 * dayMs, oldAts);
    store
      .sql("UPDATE jobs SET seen_at = ?, found_at = ? WHERE id = ?")
      .run(nowMs - 10 * dayMs, nowMs - 10 * dayMs, undated);
    store
      .sql("UPDATE jobs SET seen_at = ?, found_at = ? WHERE id = ?")
      .run(nowMs - 5 * dayMs, nowMs - 5 * dayMs, recentSameFit);

    store.setFit([
      { id: oldGeneric, score: 98, summary: "Old generic", reasons: [], gaps: [] },
      { id: oldAts, score: 85, summary: "Old ATS", reasons: [], gaps: [] },
      { id: undated, score: 90, summary: "Undated", reasons: [], gaps: [] },
      {
        id: recentSameFit,
        score: 90,
        summary: "Newer tie",
        reasons: [],
        gaps: [],
      },
    ]);

    const eligible = daily.findEligibleFoundJobsForCycle({
      searchId: "brand_new_search_17",
      sinceMs: nowMs,
      minFit: 65,
      postedAfterMs: nowMs - 30 * dayMs,
      isActiveOpeningsJob: ({ url }) => url.includes("greenhouse.io"),
    });

    // oldGeneric excluded (>30d non-active-openings); recentSameFit beats undated (same fit 90, newer found_at),
    // followed by oldAts (fit 85, exempted by isActiveOpeningsJob).
    expect(eligible).toEqual([recentSameFit, undated, oldAts]);
  });
});
