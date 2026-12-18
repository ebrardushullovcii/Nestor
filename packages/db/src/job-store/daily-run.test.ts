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
import { createResumeStore } from "./resumes";
import { createTrackerStore } from "./tracker";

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
  it("keeps posting restrictions, closures and genuine writing failures distinct after restart and rechecks", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "daily-preparation-"));
    tempDirs.push(dir);
    const file = path.join(dir, "jobs.sqlite");
    const store = openJobStore(file);
    const daily = createDailyRunStore(store);
    const cycle = daily.startCycle({ trigger: "manual", startedAtMs: 1 });
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: Array.from({ length: 6 }, (_, i) => makeJob(i + 1)),
    });
    const [place, closed, failed, moved, queued, later] = added as [
      number, number, number, number, number, number,
    ];
    daily.shortlistWave(cycle.id, added);
    const resumes = createResumeStore(store);
    for (const id of [place, closed, failed, queued]) {
      const lease = resumes.startWritingLease(id, "original")!;
      if (id === queued) resumes.finishWriting(id, null, lease);
      else resumes.failWriting(
        id,
        id === place ? "The posting is region-ineligible: Only in Portugal"
          : id === closed ? "The posting is closed: Intake ended" : "PDF error",
        lease,
        id === place
          ? { postingResult: { category: "place", reason: "Only in Portugal" } }
          : id === closed
            ? { postingResult: { category: "closed", reason: "Intake ended" } }
            : {},
      );
    }
    store.setStage([closed, moved], "hidden");
    daily.deferWave(cycle.id, [later]);
    const applied = createApplicationStore(store).applyJobs(
      { selection: { ids: [place, failed, queued] }, bulk: true, quietNeedsYou: true },
      "confirm_before_submit",
    );
    expect(applied.queuedJobIds).toEqual([queued]);
    daily.recordUnqueued(cycle.id, applied.skipped);
    daily.updateCycle(cycle.id, { shortlistedCount: 5, appliedCount: 1 });
    daily.finishCycle(cycle.id, { status: "completed", finishedAtMs: 2 });
    store.sql("UPDATE resumes SET error = 'New error', posting_result_json = NULL").run();
    store.setStage([failed], "found");
    store.close();
    const reopened = openJobStore(file);
    stores.push(reopened);
    const again = createDailyRunStore(reopened);
    const report = again.readReport({ limit: 2 })!;
    expect(report.total).toBe(1);
    expect(report.preparation).toMatchObject({
      total: 4,
      missing: 0,
      counts: { place: 1, closed: 1, resume_failed: 1, job_moved: 1 },
      jobs: [
        { jobId: place, reason: "place", detail: "Only in Portugal", source: "run" },
        { jobId: closed, reason: "closed", detail: "Intake ended", stage: "hidden" },
      ],
    });
    expect(again.readReport({ preparationOffset: 2 })?.preparation.jobs).toMatchObject([
      { jobId: failed, reason: "resume_failed", detail: "PDF error", stage: "found" },
      { jobId: moved, reason: "job_moved" },
    ]);
  });

  it("keeps run totals separate from current applications after an answer, receipt and restart", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "daily-report-"));
    tempDirs.push(dir);
    const file = path.join(dir, "jobs.sqlite");
    const store = openJobStore(file);
    const daily = createDailyRunStore(store);
    expect(daily.readReport()).toBeNull();
    const time = Date.now();
    const older = daily.startCycle({ trigger: "manual", startedAtMs: time });
    daily.finishCycle(older.id, { status: "completed", finishedAtMs: time });
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: Array.from({ length: 202 }, (_, i) => makeJob(i + 1)),
    });
    const cycle = daily.startCycle({ trigger: "scheduled", startedAtMs: time });
    const ids = added.slice(0, 201);
    daily.shortlistWave(cycle.id, ids);
    const resumes = createResumeStore(store);
    for (const id of ids) {
      const lease = resumes.startWritingLease(id, "original")!;
      resumes.finishWriting(id, null, lease);
    }
    approveOriginalResumesForTests(store, [added[201]!]);
    const apps = createApplicationStore(store);
    apps.applyJobs(
      { selection: { ids: [added[201]!] } },
      "confirm_before_submit",
    );
    const result = apps.applyJobs(
      { selection: { ids }, bulk: true, quietNeedsYou: true },
      "confirm_before_submit",
    );
    expect(result.queued).toBe(201);
    expect(apps.forJobs(ids)).toHaveLength(201);
    store
      .sql("UPDATE applications SET state = 'needs_you' WHERE job_id = ?")
      .run(ids[0]!);
    daily.updateCycle(cycle.id, { appliedCount: 201, needsYouCount: 1 });
    daily.finishCycle(cycle.id, {
      status: "completed",
      finishedAtMs: time + 1,
    });
    expect(daily.readReport()?.current).toEqual({ needs_you: 1, queued: 200 });
    expect(daily.readReport()?.sentAfterRun).toBe(0);
    store
      .sql(
        "UPDATE applications SET state = 'submitted', submitted_at = ? WHERE job_id = ?",
      )
      .run(time + 2, ids[0]!);
    store
      .sql(
        "UPDATE applications SET state = 'stopped', posting_closed = 1 WHERE job_id = ?",
      )
      .run(ids[1]!);
    store.close();

    const db = openJobStore(file);
    stores.push(db);
    const reopened = createDailyRunStore(db);
    const report = reopened.readReport({ limit: 2 })!;
    expect(report.cycle).toMatchObject({
      id: cycle.id,
      appliedCount: 201,
      needsYouCount: 1,
      sentCount: 0,
    });
    expect(report.current).toEqual({ submitted: 1, closed: 1, queued: 199 });
    expect(report.sentAfterRun).toBe(1);
    expect(report.total).toBe(201);
    const closed = reopened.readReport({ state: "closed" });
    expect(closed?.total).toBe(201);
    expect(closed?.applications.map((a) => a.jobId)).toEqual([ids[1]]);
    expect(report.applications.map((a) => a.state)).toEqual([
      "submitted",
      "closed",
    ]);
    expect(
      reopened
        .readReport({ cycleId: cycle.id, offset: 200 })
        ?.applications.map((a) => a.jobId),
    ).toEqual([ids[200]]);
    expect(report.previousCycleId).toBe(older.id);
    expect(reopened.readReport({ cycleId: older.id })).toMatchObject({
      nextCycleId: cycle.id,
      previousCycleId: null,
      total: 0,
      applications: [],
    });
    expect(reopened.readReport({ cycleId: "deleted" })).toBeNull();
  });

  it("counts outstanding steps once across forms and pages, excluding unrelated work", () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const daily = createDailyRunStore(store);
    const time = Date.now();
    const cycle = daily.startCycle({ trigger: "manual", startedAtMs: time });
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: [1, 2, 3, 4].map((n) => makeJob(n)),
    });
    approveOriginalResumesForTests(store, added);
    const apps = createApplicationStore(store);
    apps.applyJobs({ selection: { ids: added } }, "confirm_before_submit");
    const rows = apps.forJobs(added);
    for (const { id } of rows.slice(0, 3)) {
      store
        .sql("INSERT INTO daily_run_applications VALUES (?, ?)")
        .run(cycle.id, id);
    }
    store.sql("UPDATE applications SET state='needs_you'").run();
    expect(apps.block(rows[1]!.id, 0, "Finish in your own browser")).toBe(true);
    const link = (
      n: number,
      kind: string,
      input: string,
      indices: number[],
      parked = false,
    ) => {
      store
        .sql(
          `INSERT INTO needs_you(id,kind,answer_key,country,site_origin,prompt,input,options_json,opened_at,parked_at)
        VALUES(?,?,?,'','','Example',?,'[]',?,?)`,
        )
        .run(n, kind, String(n), input, time, parked ? time : null);
      for (const i of indices)
        store
          .sql(
            "INSERT INTO application_needs_you(application_id, attempt, field_key, task_id) VALUES(?,0,?,?)",
          )
          .run(rows[i]!.id, String(n), n);
    };
    link(1, "question", "text", [0, 1]);
    link(2, "question", "file", [0]);
    link(3, "mfa", "text", [1]);
    link(4, "sign_in", "text", [2], true);
    link(5, "question", "text", [3]);
    expect(daily.readReport()?.current).toEqual({
      needs_you: 1,
      blocked: 1,
      parked: 1,
    });
    expect(
      daily.readReport({ state: "parked" })?.applications.map((a) => a.id),
    ).toEqual([rows[2]!.id]);
    expect(daily.readReport({ limit: 1, state: "blocked" })?.attention).toEqual(
      {
        applications: 2,
        questions: 1,
        files: 1,
        browserSteps: 1,
        parked: 1,
      },
    );
    store
      .sql("UPDATE needs_you SET resolved_at=? WHERE id IN (1,3)")
      .run(time + 1);
    expect(daily.readReport()?.attention).toEqual({
      applications: 1,
      questions: 0,
      files: 1,
      browserSteps: 0,
      parked: 1,
    });
  });

  it("reopens only deferred search hits, then honors the new verdicts", () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const daily = createDailyRunStore(store);
    const { added } = store.saveFoundJobs({
      searchId: "old",
      jobs: [1, 2, 3, 4].map(makeJob),
    });
    const [low, limited, unseen, old] = added as [
      number,
      number,
      number,
      number,
    ];
    const judgments = added.map((id) => ({
      id,
      score: id === limited ? 91 : 14,
      ...(id === limited
        ? { limit: { kind: "eligibility" as const, countries: ["Canada"] } }
        : {}),
      summary: "Fit",
      reasons: [],
      gaps: [],
    }));
    store.sql("UPDATE jobs SET posted_at = 1 WHERE id = ?").run(old);
    store.setFit(judgments);
    store.syncFitContext("changed");
    store.saveFoundJobs({ searchId: "daily", jobs: [1, 2, 4].map(makeJob) });
    const input = { searchId: "daily", minFit: 75, postedAfterMs: 2 };
    expect(daily.findEligibleFoundJobsForCycle(input)).toEqual([limited, low]);
    expect(
      store.requestDeferredFits([limited, low]).sort((a, b) => a - b),
    ).toEqual([low, limited]);
    store.setFit(judgments.filter(({ id }) => id === limited || id === low));
    expect(daily.findEligibleFoundJobsForCycle(input)).toEqual([]);
    expect(store.getJob(unseen)?.fitStale).toBe(true);
  });

  it("commits the move, ownership and count together or rolls the entire wave back", () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const daily = createDailyRunStore(store);
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: [makeJob(1)],
    });
    const cycle = daily.startCycle({
      trigger: "scheduled",
      startedAtMs: Date.now(),
    });
    const observed: number[] = [];
    store.onChange(({ cause }) => {
      if (cause === "move") {
        observed.push(daily.getCycle(cycle.id)!.shortlistedCount);
        expect(daily.waveResumeWork(cycle.id, added).pending).toBe(1);
      }
    });
    store.db
      .exec(`CREATE TEMP TRIGGER fail_membership BEFORE INSERT ON daily_run_shortlist
      BEGIN SELECT RAISE(ABORT, 'write failed'); END`);
    expect(() => daily.shortlistWave(cycle.id, added)).toThrow("write failed");
    expect(store.getJob(added[0]!)?.stage).toBe("found");
    expect(daily.getCycle(cycle.id)?.shortlistedCount).toBe(0);
    expect(observed).toEqual([]);
    store.db.exec("DROP TRIGGER fail_membership");
    daily.shortlistWave(cycle.id, added);
    expect(observed).toEqual([1]);
  });

  it("rechecks the send ledger and existing applications on a recovered wave", () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const daily = createDailyRunStore(store);
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: [1, 2, 3, 4, 5].map(makeJob),
    });
    store.setFit(
      added.map((id) => ({
        id,
        score: 90,
        summary: "Fit",
        reasons: [],
        gaps: [],
      })),
    );
    const cycle = daily.startCycle({
      trigger: "scheduled",
      startedAtMs: Date.now(),
    });
    daily.shortlistWave(cycle.id, added);
    daily.recoverInterruptedCycles();
    for (const [i, outcome] of ["submitted", "outcome_uncertain"].entries()) {
      store
        .sql("INSERT INTO send_outcomes(id,job_id,value) VALUES(?,?,?)")
        .run(
          outcome,
          String(added[i]),
          JSON.stringify({ outcome, idempotencyKey: outcome }),
        );
    }
    store
      .sql(
        "INSERT INTO send_keys(id,idempotency_key,preflight_id,value) VALUES('key','armed','preflight',?)",
      )
      .run(JSON.stringify({ jobId: String(added[2]), status: "armed" }));
    store
      .sql(
        "INSERT INTO applications(job_id,mode,state,queued_at,updated_at) VALUES(?, 'autonomous_submit', 'queued', 1, 1)",
      )
      .run(added[3]!);
    expect(daily.findEligibleFoundJobsForCycle({ minFit: 65 })).toEqual([
      added[4],
    ]);
    expect(daily.waveResumeWork(cycle.id, [added[3]!]).pending).toBe(0);
  });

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

  it("counts a confirmation once across ledger revisions and application recovery", () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const daily = createDailyRunStore(store);
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: [makeJob(1), makeJob(2)],
    });
    const [sent, waiting] = added as [number, number];
    const day = Date.UTC(2026, 11, 8);
    const usage = () => daily.sendUsageSince(day);
    const receipt = (outcome: string) =>
      JSON.stringify({
        outcome,
        idempotencyKey: "send",
        attemptedAt: new Date(day - 1).toISOString(),
        verifiedAt: new Date(day).toISOString(),
      });
    const insert = store.sql("INSERT INTO send_outcomes VALUES (?,?,?)");
    insert.run("yes", String(sent), receipt("submitted"));
    expect(usage()).toEqual({ confirmed: 1, inFlight: 0 });
    insert.run("no", String(sent), receipt("not_submitted"));
    expect(usage()).toEqual({ confirmed: 0, inFlight: 0 });
    store
      .sql("INSERT INTO send_keys VALUES ('key','send','pf',?)")
      .run(JSON.stringify({ outcomeId: "yes", outcome: "submitted" }));
    for (const id of [sent, waiting])
      store
        .sql(
          `INSERT INTO applications(job_id,mode,state,queued_at,updated_at)
           VALUES(?, 'autonomous_submit', 'submitting', ?, ?)`,
        )
        .run(id, day, day);
    expect(usage()).toEqual({ confirmed: 1, inFlight: 1 });
    store
      .sql(
        "UPDATE applications SET state = 'submitted', submitted_at = ? WHERE job_id = ?",
      )
      .run(day, sent);
    expect(usage()).toEqual({ confirmed: 1, inFlight: 1 });
    expect(daily.countConfirmedSendsSince(day + 1)).toBe(0);
  });

  it("holds a slot for an uncertain send on the day it was made and counts it there once confirmed", () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const daily = createDailyRunStore(store);
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: [makeJob(1), makeJob(2), makeJob(3), makeJob(4)],
    });
    const [later, notSent, yesterday, projected] = added as [number, number, number, number];
    const day = Date.UTC(2026, 11, 14);
    const hour = 3_600_000;
    const iso = (ms: number) => new Date(ms).toISOString();
    const insert = store.sql("INSERT INTO send_outcomes VALUES (?,?,?)");
    const receipt = (
      id: string,
      job: number,
      outcome: string,
      attemptedAt: number,
      verifiedAt: number | null,
    ) =>
      insert.run(
        id,
        String(job),
        JSON.stringify({
          outcome,
          idempotencyKey: `key-${job}`,
          attemptedAt: iso(attemptedAt),
          verifiedAt: verifiedAt === null ? null : iso(verifiedAt),
        }),
      );
    receipt("later-1", later, "outcome_uncertain", day + 8 * hour, null);
    receipt("not-1", notSent, "outcome_uncertain", day + 8 * hour, null);
    receipt("old-1", yesterday, "outcome_uncertain", day - hour, null);
    expect(daily.sendUsageSince(day)).toEqual({ confirmed: 0, inFlight: 2 });
    expect(daily.sendUsageSince(day - 24 * hour)).toEqual({ confirmed: 0, inFlight: 3 });

    // Confirmed the next morning: it was sent today, so it stays on today's
    // count and tomorrow's quota is untouched.
    receipt("later-2", later, "submitted", day + 8 * hour, day + 34 * hour);
    receipt("not-2", notSent, "not_submitted", day + 8 * hour, day + 34 * hour);
    expect(daily.sendUsageSince(day)).toEqual({ confirmed: 1, inFlight: 0 });
    expect(daily.sendUsageSince(day + 24 * hour)).toEqual({ confirmed: 0, inFlight: 0 });

    // An uncertain application without its ledger receipt still holds today's slot.
    store
      .sql(
        `INSERT INTO applications(job_id,mode,state,queued_at,updated_at,submission_outcome_json)
         VALUES(?, 'confirm_before_submit', 'uncertain', ?, ?, ?)`,
      )
      .run(
        projected,
        day,
        day,
        JSON.stringify({ outcome: "outcome_uncertain", attemptedAt: iso(day + 9 * hour) }),
      );
    expect(daily.sendUsageSince(day)).toEqual({ confirmed: 1, inFlight: 1 });
    expect(daily.sendUsageSince(day + 24 * hour)).toEqual({ confirmed: 0, inFlight: 0 });
  });

  it("holds today's fill-only Daily forms against the cap across runs and restart, without counting manual or earlier-day forms", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "daily-fill-only-cap-"));
    tempDirs.push(dir);
    const file = path.join(dir, "jobs.sqlite");
    const store = openJobStore(file);
    const day = Date.UTC(2026, 11, 14);
    const hour = 3_600_000;
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: Array.from({ length: 9 }, (_, i) => makeJob(i + 1)),
    });
    const [a1, a2, older, manual, closed, asked, b1, b2, skipped] = added as [
      number, number, number, number, number, number, number, number, number,
    ];
    const daily = createDailyRunStore(store);
    const apps = createApplicationStore(store);
    const resumes = createResumeStore(store);
    const runDaily = (startedAtMs: number, ids: number[]) => {
      const cycle = daily.startCycle({ trigger: "manual", startedAtMs });
      daily.shortlistWave(cycle.id, ids);
      for (const id of ids) {
        const lease = resumes.startWritingLease(id, "original")!;
        resumes.finishWriting(id, null, lease);
      }
      expect(
        apps.applyJobs(
          { selection: { ids }, bulk: true, quietNeedsYou: true },
          "confirm_before_submit",
        ).queuedJobIds,
      ).toEqual(expect.arrayContaining(ids));
      store
        .sql(
          "UPDATE applications SET state = 'ready' WHERE job_id IN (SELECT value FROM json_each(?))",
        )
        .run(JSON.stringify(ids));
      daily.finishCycle(cycle.id, { status: "completed", finishedAtMs: startedAtMs });
      return cycle.id;
    };
    // Yesterday's run left a form waiting; the person filled another by hand.
    runDaily(day - hour, [older]);
    approveOriginalResumesForTests(store, [manual]);
    apps.applyJobs({ selection: { ids: [manual] } }, "confirm_before_submit");
    store.sql("UPDATE applications SET state = 'ready' WHERE job_id = ?").run(manual);
    // Today's first run fills two forms (cap 2).
    runDaily(day + 8 * hour, [a1, a2]);
    expect(daily.sendUsageSince(day)).toEqual({ confirmed: 0, inFlight: 2 });
    store.close();

    // Restart the same day: the new run must still see both slots taken.
    const reopened = openJobStore(file);
    stores.push(reopened);
    const again = createDailyRunStore(reopened);
    expect(again.sendUsageSince(day)).toEqual({ confirmed: 0, inFlight: 2 });
    // The current run's own ids overlap today's forms: still counted once.
    expect(again.sendUsageSince(day, [a1, a2])).toEqual({ confirmed: 0, inFlight: 2 });
    // The earlier-day and manual forms count once the person sends them today.
    reopened
      .sql("UPDATE applications SET state = 'submitted', submitted_at = ? WHERE job_id = ?")
      .run(day + 9 * hour, manual);
    expect(again.sendUsageSince(day)).toEqual({ confirmed: 1, inFlight: 2 });
    // Sending a held form moves it from waiting to sent, once.
    reopened
      .sql("UPDATE applications SET state = 'submitted', submitted_at = ? WHERE job_id = ?")
      .run(day + 9 * hour, a1);
    reopened
      .sql("INSERT INTO send_outcomes VALUES (?,?,?)")
      .run(
        "a1",
        String(a1),
        JSON.stringify({
          outcome: "submitted",
          idempotencyKey: "a1",
          attemptedAt: new Date(day + 9 * hour).toISOString(),
          verifiedAt: new Date(day + 9 * hour).toISOString(),
        }),
      );
    expect(again.sendUsageSince(day)).toEqual({ confirmed: 2, inFlight: 1 });
    // The next day's quota starts clean: yesterday's waiting form holds no slot.
    expect(again.sendUsageSince(day + 24 * hour)).toEqual({ confirmed: 0, inFlight: 0 });

    // Closed, skipped or question-blocked forms are not filled forms, but a
    // form in mid-send always holds its slot.
    const appsAgain = createApplicationStore(reopened);
    const resumesAgain = createResumeStore(reopened);
    const cycle = again.startCycle({ trigger: "manual", startedAtMs: day + 10 * hour });
    again.shortlistWave(cycle.id, [closed, asked, b1, b2, skipped]);
    for (const id of [closed, asked, b1, b2, skipped]) {
      const lease = resumesAgain.startWritingLease(id, "original")!;
      resumesAgain.finishWriting(id, null, lease);
    }
    appsAgain.applyJobs(
      { selection: { ids: [closed, asked, b1, b2, skipped] }, bulk: true, quietNeedsYou: true },
      "confirm_before_submit",
    );
    const setState = (state: string, extra: string, id: number) =>
      reopened.sql(`UPDATE applications SET state = ?${extra} WHERE job_id = ?`).run(state, id);
    setState("ready", ", posting_closed = 1", closed);
    setState("needs_you", "", asked);
    setState("running", "", b1);
    setState("submitting", ", posting_closed = 1", b2);
    setState("ready", ", disposition = 'skipped'", skipped);
    expect(again.sendUsageSince(day)).toEqual({ confirmed: 2, inFlight: 3 });
    // The breakdown covers the same slots: a2 waits for review, b1 is filling
    // and b2 is mid-send.
    expect(again.dailySendUsage(day)).toEqual({
      sent: 2,
      held: { uncertain: 0, sending: 1, review: 1, filling: 1 },
    });
    // Tomorrow only the form still mid-send holds a slot.
    expect(again.dailySendUsage(day + 24 * hour)).toEqual({
      sent: 0,
      held: { uncertain: 0, sending: 1, review: 0, filling: 0 },
    });
  });

  it("breaks held slots down by kind and counts each job once", () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const daily = createDailyRunStore(store);
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: Array.from({ length: 6 }, (_, i) => makeJob(i + 1)),
    });
    const [unsure, armed, both, submitting, queued, sent] = added as [
      number, number, number, number, number, number,
    ];
    const day = Date.UTC(2026, 11, 14);
    const hour = 3_600_000;
    const iso = (ms: number) => new Date(ms).toISOString();
    const outcome = store.sql(
      "INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)",
    );
    for (const job of [unsure, both])
      outcome.run(
        `uncertain-${job}`,
        String(job),
        JSON.stringify({
          outcome: "outcome_uncertain",
          idempotencyKey: `send-${job}`,
          attemptedAt: iso(day + 8 * hour),
          verifiedAt: null,
        }),
      );
    outcome.run(
      "sent",
      String(sent),
      JSON.stringify({
        outcome: "submitted",
        idempotencyKey: `send-${sent}`,
        attemptedAt: iso(day + 8 * hour),
        verifiedAt: iso(day + 8 * hour),
      }),
    );
    const key = store.sql(
      "INSERT INTO send_keys (id, idempotency_key, preflight_id, value) VALUES (?, ?, ?, ?)",
    );
    for (const job of [armed, both])
      key.run(
        `armed-${job}`,
        `armed-${job}`,
        `pf-${job}`,
        JSON.stringify({
          status: "armed",
          jobId: String(job),
          armedAt: iso(day + 9 * hour),
        }),
      );
    const app = store.sql(
      `INSERT INTO applications(job_id, mode, state, queued_at, updated_at)
       VALUES (?, 'autonomous_submit', ?, ?, ?)`,
    );
    app.run(submitting, "submitting", day, day);
    app.run(queued, "queued", day, day);
    // An armed key and the projection for a confirmed send never hold a slot.
    app.run(sent, "submitting", day, day);
    key.run(
      "armed-sent",
      "armed-sent",
      "pf-sent",
      JSON.stringify({ status: "armed", jobId: String(sent), armedAt: iso(day + 9 * hour) }),
    );

    expect(daily.sendUsageSince(day)).toEqual({ confirmed: 1, inFlight: 5 });
    expect(daily.dailySendUsage(day)).toEqual({
      sent: 1,
      held: { uncertain: 2, sending: 2, review: 0, filling: 1 },
    });
    // Tomorrow, only work that is still running holds a slot.
    store
      .sql("UPDATE applications SET state = 'submitted', submitted_at = ? WHERE job_id = ?")
      .run(day + 8 * hour, sent);
    expect(daily.dailySendUsage(day + 24 * hour)).toEqual({
      sent: 0,
      held: { uncertain: 0, sending: 1, review: 0, filling: 1 },
    });
  });

  it("separates sends confirmed after a run from sends made after it, on the day they were sent", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "daily-confirmed-after-"));
    tempDirs.push(dir);
    const file = path.join(dir, "jobs.sqlite");
    const store = openJobStore(file);
    const day = Date.UTC(2026, 11, 14);
    const hour = 3_600_000;
    const iso = (ms: number) => new Date(ms).toISOString();
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: Array.from({ length: 4 }, (_, i) => makeJob(i + 1)),
    });
    const [during, settledLater, afterRun, notSent] = added as [
      number, number, number, number,
    ];
    const daily = createDailyRunStore(store);
    const apps = createApplicationStore(store);
    const resumes = createResumeStore(store);
    const runStart = day + 8 * hour;
    const runEnd = day + 8 * hour + 60_000;
    const cycle = daily.startCycle({ trigger: "manual", startedAtMs: runStart });
    daily.shortlistWave(cycle.id, added);
    for (const id of added) {
      const lease = resumes.startWritingLease(id, "original")!;
      resumes.finishWriting(id, null, lease);
    }
    apps.applyJobs(
      { selection: { ids: added }, bulk: true, quietNeedsYou: true },
      "autonomous_submit",
    );
    const outcome = store.sql(
      "INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)",
    );
    const receipt = (
      id: string,
      job: number,
      result: string,
      attemptedAt: number,
      verifiedAt: number | null,
    ) =>
      outcome.run(
        id,
        String(job),
        JSON.stringify({
          outcome: result,
          idempotencyKey: `send-${job}`,
          attemptedAt: iso(attemptedAt),
          verifiedAt: verifiedAt === null ? null : iso(verifiedAt),
        }),
      );
    const project = (job: number, state: string, submittedAt: number | null, json: object) =>
      store
        .sql(
          `UPDATE applications SET state = ?, submitted_at = ?, submission_outcome_json = ?
           WHERE job_id = ?`,
        )
        .run(state, submittedAt, JSON.stringify(json), job);

    // During the run: one confirmed send, two uncertain sends.
    receipt("during-1", during, "submitted", runStart, runStart);
    project(during, "submitted", runStart, { outcome: "submitted", verifiedAt: iso(runStart) });
    for (const job of [settledLater, notSent]) {
      receipt(`unsure-first-${job}`, job, "outcome_uncertain", runStart, null);
      project(job, "uncertain", null, { outcome: "outcome_uncertain", attemptedAt: iso(runStart) });
    }
    project(afterRun, "needs_you", null, {});
    daily.updateCycle(cycle.id, { appliedCount: 4, sentCount: 1, needsYouCount: 3 });
    daily.finishCycle(cycle.id, { status: "completed", finishedAtMs: runEnd });
    expect(daily.dailySendUsage(day)).toMatchObject({
      sent: 1,
      held: { uncertain: 2 },
    });
    expect(daily.readReport({ cycleId: cycle.id })).toMatchObject({
      sentAfterRun: 0,
      confirmedAfterRun: 0,
      current: { submitted: 1, uncertain: 2, needs_you: 1 },
    });

    // The next morning: one uncertain send is confirmed, the other was not
    // sent, the open question is answered and sent, and the first send is
    // reopened and confirmed again.
    const nextMorning = day + 34 * hour;
    receipt("unsure-settled", settledLater, "submitted", runStart, nextMorning);
    project(settledLater, "submitted", runStart, {
      outcome: "submitted",
      attemptedAt: iso(runStart),
      verifiedAt: iso(nextMorning),
    });
    receipt("unsure-not", notSent, "not_submitted", runStart, nextMorning);
    project(notSent, "stopped", null, { outcome: "not_submitted" });
    receipt("after-1", afterRun, "submitted", nextMorning, nextMorning);
    project(afterRun, "submitted", nextMorning, { outcome: "submitted", verifiedAt: iso(nextMorning) });
    receipt("during-reopened", during, "outcome_uncertain", runStart, null);
    receipt("during-2", during, "submitted", runStart, nextMorning);
    project(during, "submitted", runStart, { outcome: "submitted", verifiedAt: iso(nextMorning) });
    store.close();

    const reopened = openJobStore(file);
    stores.push(reopened);
    const again = createDailyRunStore(reopened);
    const report = again.readReport({ cycleId: cycle.id })!;
    expect(report.cycle.sentCount).toBe(1);
    expect(report.current).toEqual({ submitted: 3, stopped: 1 });
    expect(report.sentAfterRun).toBe(1);
    expect(report.confirmedAfterRun).toBe(1);
    // Every sent application is in exactly one of the three groups.
    expect(report.cycle.sentCount + report.confirmedAfterRun + report.sentAfterRun).toBe(
      report.current.submitted,
    );
    // The settled send counts on the day it was made, not the day it was
    // confirmed: the next day's usage holds only the send made that day.
    expect(again.dailySendUsage(day)).toEqual({
      sent: 3,
      held: { uncertain: 0, sending: 0, review: 0, filling: 0 },
    });
    expect(again.dailySendUsage(day + 24 * hour).sent).toBe(1);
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
      {
        id: oldGeneric,
        score: 98,
        summary: "Old generic",
        reasons: [],
        gaps: [],
      },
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

  it("recovers untouched quota-paused Daily siblings after cooldown expiry, stays gated during cooldown, and survives mid-wave defer and re-pause", () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const daily = createDailyRunStore(store);
    const applications = createApplicationStore(store);
    const resumes = createResumeStore(store);

    const origin = "https://quota-site.example.test";
    const day1Ms = Date.now() - 48 * 3_600_000;
    const { added } = store.saveFoundJobs({
      searchId: "search_day1",
      jobs: [
        {
          ...makeJob(1),
          company: "QuotaFirst Co",
          url: "https://board-a.example.test/roles/1",
          applyUrl: `${origin}/apply/1`,
        },
        {
          ...makeJob(2),
          company: "QuotaSibling Co",
          url: "https://board-b.example.test/roles/2",
          applyUrl: `${origin}/apply/2`,
        },
      ],
    });
    const [firstId, siblingId] = added as [number, number];
    store.setFit([
      { id: firstId, score: 95, summary: "Fit", reasons: [], gaps: [] },
      { id: siblingId, score: 94, summary: "Fit", reasons: [], gaps: [] },
    ]);

    const cycle1 = daily.startCycle({
      trigger: "scheduled",
      startedAtMs: day1Ms,
    });
    expect(daily.shortlistWave(cycle1.id, [firstId, siblingId])).toEqual([
      firstId,
      siblingId,
    ]);
    for (const id of [firstId, siblingId]) {
      const lease = resumes.startWritingLease(id, "original")!;
      resumes.finishWriting(id, null, lease);
    }

    const queued1 = applications.applyJobs(
      {
        selection: { ids: [firstId, siblingId] },
        bulk: true,
        skipEmployersWithOpenNeedsYou: true,
        quietNeedsYou: true,
      },
      "autonomous_submit",
    );
    expect(queued1.queuedJobIds).toEqual([firstId, siblingId]);
    expect(daily.readReport({ cycleId: cycle1.id })?.total).toBe(2);

    // First job is claimed and hits site quota; sibling is paused before attempting.
    const claimedFirst = applications.claimNext()!;
    expect(claimedFirst.jobId).toBe(firstId);
    const cooldown = applications.recordSiteQuotaCooldown({
      origin,
      quote: "Maximum 1 application per 24 hours.",
      scope: "site",
      resetHint: "Try again in 24 hours",
      cooldownHours: 24,
      sourceApplicationId: claimedFirst.id,
      now: day1Ms,
    });
    expect(
      applications.pauseQueuedForSiteQuota(
        cooldown.origin,
        'Paused by site application quota on quota-site.example.test: "Maximum 1 application per 24 hours." (Try again in 24 hours).',
        claimedFirst.id,
      ),
    ).toBe(1);
    applications.finishPreparation({
      id: claimedFirst.id,
      attempt: claimedFirst.attempt,
      state: "stopped",
      error:
        "Site application quota reached: Maximum 1 application per 24 hours.",
    });
    daily.finishCycle(cycle1.id, {
      status: "completed",
      finishedAtMs: day1Ms + 1000,
    });

    // While cooldown is active (+12h), sibling is in intake (never attempted) but blocked by preGate;
    // attempted first job is excluded from intake completely.
    const candidatesDuringCooldown =
      daily.findEligibleFoundJobCandidatesForCycle({ minFit: 70 });
    expect(candidatesDuringCooldown.map((c) => c.id)).toEqual([siblingId]);
    const activeGate = daily.createCyclePreGate({
      nowMs: day1Ms + 12 * 3_600_000,
    });
    expect(activeGate.evaluate(candidatesDuringCooldown[0]!, true)).toBe(
      "site_quota_cooldown",
    );

    // After cooldown expires (+25h), preGate allows sibling.
    const expiredGate = daily.createCyclePreGate({
      nowMs: day1Ms + 25 * 3_600_000,
    });
    expect(expiredGate.evaluate(candidatesDuringCooldown[0]!, true)).toBe(
      "allow",
    );

    // Mid-wave deferWave releases daily_run_shortlist WITHOUT moving the quota-paused job to found
    // or stripping its recoverability.
    const cycle2 = daily.startCycle({
      trigger: "scheduled",
      startedAtMs: day1Ms + 25 * 3_600_000,
    });
    expect(daily.shortlistWave(cycle2.id, [siblingId])).toEqual([siblingId]);
    expect(daily.waveResumeWork(cycle2.id, [siblingId]).pending).toBe(0);
    daily.deferWave(cycle2.id, [siblingId]);
    expect(store.getJob(siblingId)?.stage).toBe("shortlisted");
    expect(daily.findEligibleFoundJobsForCycle({ minFit: 70 })).toEqual([
      siblingId,
    ]);
    daily.finishCycle(cycle2.id, {
      status: "completed",
      finishedAtMs: day1Ms + 25 * 3_600_000 + 1000,
    });

    // Next eligible cycle re-queues sibling cleanly under current mode, clears daily_run_shortlist,
    // and preserves prior_verdict_json = null (never attempted before).
    const cycle3 = daily.startCycle({
      trigger: "scheduled",
      startedAtMs: day1Ms + 48 * 3_600_000,
    });
    expect(daily.shortlistWave(cycle3.id, [siblingId])).toEqual([siblingId]);
    expect(
      daily.findEligibleFoundJobsForCycle({
        minFit: 70,
        wave: { cycleId: cycle3.id, ids: [siblingId] },
      }),
    ).toEqual([siblingId]);
    const queued3 = applications.applyJobs(
      {
        selection: { ids: [siblingId] },
        bulk: true,
        skipEmployersWithOpenNeedsYou: true,
        quietNeedsYou: true,
      },
      "confirm_before_submit",
    );
    expect(queued3.queuedJobIds).toEqual([siblingId]);
    expect(
      store
        .sql("SELECT 1 FROM daily_run_shortlist WHERE job_id = ?")
        .get(siblingId),
    ).toBeUndefined();
    const requeuedApp = applications.forJobs([siblingId])[0]!;
    expect(requeuedApp).toMatchObject({
      state: "queued",
      mode: "confirm_before_submit",
      attempt: 0,
      error: null,
    });
    expect(
      store
        .sql(
          "SELECT prior_verdict_json, daily_run_owned, site_quota_paused FROM applications WHERE id = ?",
        )
        .get(requeuedApp.id),
    ).toEqual({
      prior_verdict_json: null,
      daily_run_owned: 1,
      site_quota_paused: 0,
    });

    // If a second quota hits while still unattempted in cycle 3, sibling stays recoverable again.
    expect(
      applications.pauseQueuedForSiteQuota(origin, "Paused by second quota."),
    ).toBe(1);
    expect(daily.findEligibleFoundJobsForCycle({ minFit: 70 })).toEqual([
      siblingId,
    ]);
  });

  it("never recovers attempted, uncertain, manual, cancelled, or user-modified jobs after site quota cooldown", () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const daily = createDailyRunStore(store);
    const applications = createApplicationStore(store);
    const resumes = createResumeStore(store);
    const tracker = createTrackerStore(store);

    const origin = "https://quota-guard.example.test";
    const { added } = store.saveFoundJobs({
      searchId: "search_guards",
      jobs: Array.from({ length: 14 }, (_, idx) => ({
        ...makeJob(idx + 1),
        company: `GuardCo ${idx + 1}`,
        url: `https://board.example.test/roles/${idx + 1}`,
        applyUrl: `${origin}/apply/${idx + 1}`,
      })),
    });
    const [
      recoverable,
      attempted,
      uncertainLedger,
      manualBulk,
      stoppedWhileQueued,
      stoppedDuringWriting,
      movedToFound,
      movedBackToShortlisted,
      hiddenJob,
      approvedResume,
      rewrittenResume,
      archivedTracker,
      manuallyRetried,
      draftEdited,
    ] = added;

    store.setFit(
      added.map((id) => ({
        id,
        score: 90,
        summary: "Fit",
        reasons: [],
        gaps: [],
      })),
    );

    const dailyIds = [
      recoverable!,
      attempted!,
      uncertainLedger!,
      stoppedWhileQueued!,
      stoppedDuringWriting!,
      movedToFound!,
      movedBackToShortlisted!,
      hiddenJob!,
      approvedResume!,
      rewrittenResume!,
      archivedTracker!,
      manuallyRetried!,
      draftEdited!,
    ];

    const cycle1 = daily.startCycle({
      trigger: "scheduled",
      startedAtMs: Date.now(),
    });
    daily.shortlistWave(cycle1.id, dailyIds);
    // Manual job is shortlisted and bulk-applied outside Daily.
    store.moveJobs({ selection: { ids: [manualBulk!] }, to: "shortlisted" });
    for (const id of added) {
      const lease = resumes.startWritingLease(id, "original")!;
      resumes.finishWriting(id, null, lease);
    }

    applications.applyJobs(
      {
        selection: { ids: dailyIds },
        bulk: true,
        skipEmployersWithOpenNeedsYou: true,
        quietNeedsYou: true,
      },
      "autonomous_submit",
    );
    applications.applyJobs(
      { selection: { ids: [manualBulk!] }, bulk: true },
      "autonomous_submit",
    );

    // 1. User/Daily cancels one queued job before quota hits.
    const stoppedApp = applications.forJobs([stoppedWhileQueued!])[0]!;
    expect(applications.stop(stoppedApp.id)).toBe(true);

    // 2. One job is actually claimed/attempted (attempt=1) and finishes with quota error.
    const attemptedApp = applications.forJobs([attempted!])[0]!;
    store
      .sql(
        "UPDATE applications SET state = 'running', attempt = 1 WHERE id = ?",
      )
      .run(attemptedApp.id);
    applications.finishPreparation({
      id: attemptedApp.id,
      attempt: 1,
      state: "stopped",
      error: "Site application quota reached.",
    });

    // Pause all remaining queued jobs for site quota.
    applications.pauseQueuedForSiteQuota(
      origin,
      'Paused by site application quota on quota-guard.example.test: "Limit reached."',
    );

    // 3. Uncertain send recorded in durable send ledger.
    store
      .sql("INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)")
      .run(
        "out_uncertain",
        String(uncertainLedger!),
        JSON.stringify({
          outcome: "outcome_uncertain",
          idempotencyKey: "k_uncertain",
        }),
      );

    // 4. User moves jobs / edits resume / approves / archives tracker after quota pause.
    store.moveJobs({ selection: { ids: [movedToFound!] }, to: "found" });
    store.moveJobs({
      selection: { ids: [movedBackToShortlisted!] },
      to: "found",
    });
    store.moveJobs({
      selection: { ids: [movedBackToShortlisted!] },
      to: "shortlisted",
    });
    store.moveJobs({ selection: { ids: [hiddenJob!] }, to: "hidden" });
    resumes.approve(approvedResume!, null);
    resumes.setLevel(rewrittenResume!, "light");
    tracker.setArchived([archivedTracker!], true);
    // Explicit manual retry clears daily ownership even if paused again by site quota.
    const manualRetryApp = applications.forJobs([manuallyRetried!])[0]!;
    expect(
      applications.retryPreparation(manualRetryApp.id, manualRetryApp.attempt),
    ).toBe(true);
    expect(
      applications.pauseQueuedForSiteQuota(
        origin,
        "Paused after manual retry.",
      ),
    ).toBe(1);
    // A resume draft edit (resume_changes trigger) removes the job from unattended Daily recovery.
    store
      .sql(
        `INSERT INTO resume_changes (job_id, before_json, before_stage, after_stage, expected_updated_at)
         VALUES (?, '{}', 'shortlisted', 'shortlisted', '2026-12-12T00:00:00.000Z')`,
      )
      .run(draftEdited!);

    // 5. Another quota-paused job enters a later cycle's wave, then user stops Daily during writing_resumes.
    const cycle2 = daily.startCycle({
      trigger: "scheduled",
      startedAtMs: Date.now() + 1000,
    });
    expect(daily.shortlistWave(cycle2.id, [stoppedDuringWriting!])).toEqual([
      stoppedDuringWriting!,
    ]);
    daily.updateCycle(cycle2.id, { phase: "stopping" });
    daily.finishCycle(cycle2.id, {
      status: "stopped",
      finishedAtMs: Date.now() + 2000,
    });

    // Only the untouched Daily job remains eligible.
    expect(daily.findEligibleFoundJobsForCycle({ minFit: 70 })).toEqual([
      recoverable!,
    ]);
  });

  it("excludes jobs whose fit_json reports closed or blocked eligibility even if manually restored to Found", () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const daily = createDailyRunStore(store);

    const added = store.saveFoundJobs({
      searchId: "s-elig",
      jobs: [
        { ...makeJob(1), company: "Open Co" },
        { ...makeJob(2), company: "Blocked Co" },
        { ...makeJob(3), company: "Closed Co" },
      ],
    }).added;
    const [openId, blockedId, closedId] = added as [number, number, number];

    store.setFit([
      {
        id: openId,
        score: 85,
        summary: "Good fit.",
        reasons: [],
        gaps: [],
      },
      {
        id: blockedId,
        score: 82,
        summary: "Blocked on work authorization.",
        reasons: [],
        gaps: ["US work permit"],
        eligibility: {
          assessment: "blocked",
          explanation: "US only.",
          quote: "US only",
          kind: "country_remote",
          countries: ["US"],
        },
      },
      {
        id: closedId,
        score: 80,
        closed: true,
        summary: "Posting closed.",
        reasons: [],
        gaps: [],
      },
    ]);

    // Simulate user restoring blockedId and closedId to Found manually.
    store.moveJobs({ selection: { ids: [blockedId, closedId] }, to: "found" });
    expect(store.getJob(blockedId)?.stage).toBe("found");
    expect(store.getJob(closedId)?.stage).toBe("found");

    // Daily Run must not auto-shortlist blocked or closed fit verdicts.
    expect(daily.findEligibleFoundJobsForCycle({ minFit: 70 })).toEqual([
      openId,
    ]);
  });

  it("withholds active-openings age bypass when activeFeedEvidence marks a posting absent from the latest complete read", () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const daily = createDailyRunStore(store);

    const [absentOldId, presentOldId] = store.saveFoundJobs({
      searchId: null,
      jobs: [
        {
          ...makeJob(101),
          sourceId: "src-active-feed",
          postedAt: "2026-09-01T00:00:00.000Z",
        },
        {
          ...makeJob(102),
          sourceId: "src-active-feed",
          postedAt: "2026-09-01T00:00:00.000Z",
        },
      ],
    }).added as [number, number];

    const presentUrl = store.getJob(presentOldId)!.url;
    store.recordActiveFeedRead({
      sourceId: "src-active-feed",
      liveUrls: [presentUrl],
      observedAt: Date.parse("2026-12-16T00:00:00.000Z"),
    });
    store.setFit([
      {
        id: absentOldId,
        score: 88,
        summary: "Earlier fit",
        reasons: [],
        gaps: [],
      },
      {
        id: presentOldId,
        score: 85,
        summary: "Still live in active feed",
        reasons: [],
        gaps: [],
      },
    ]);

    const eligible = daily.findEligibleFoundJobsForCycle({
      minFit: 70,
      postedAfterMs: Date.parse("2026-11-16T00:00:00.000Z"),
      isActiveOpeningsJob: () => true,
    });
    expect(eligible).toEqual([presentOldId]);
  });

  it("retires failed non-recoverable wave preparations, preserves report outcomes, and excludes them from later cycles", () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const daily = createDailyRunStore(store);
    const resumes = createResumeStore(store);

    const [failedPlaceId, readyId] = store.saveFoundJobs({
      searchId: null,
      jobs: [makeJob(103), makeJob(104)],
    }).added as [number, number];
    store.setFit([
      { id: failedPlaceId, score: 95, summary: "Fit", reasons: [], gaps: [] },
      { id: readyId, score: 90, summary: "Fit", reasons: [], gaps: [] },
    ]);

    const cycle = daily.startCycle({
      trigger: "manual",
      startedAtMs: Date.parse("2026-12-16T10:00:00.000Z"),
    });
    daily.shortlistWave(cycle.id, [failedPlaceId, readyId]);
    resumes.failWriting(
      failedPlaceId,
      "Requires US residence.",
      resumes.startWritingLease(failedPlaceId, "original")!,
      { postingResult: { category: "place", reason: "Requires US residence." } },
    );
    resumes.finishWriting(
      readyId,
      null,
      resumes.startWritingLease(readyId, "original")!,
    );

    const retired = daily.retireFailedWavePreparations(cycle.id, [
      failedPlaceId,
      readyId,
    ]);
    expect(retired).toEqual([failedPlaceId]);

    const report = daily.readReport({ cycleId: cycle.id });
    expect(report?.preparation.jobs).toContainEqual(
      expect.objectContaining({
        jobId: failedPlaceId,
        reason: "place",
        detail: "Requires US residence.",
      }),
    );
    // Ownership is withdrawn (`cycle_id = NULL`) so later cycles never re-pick it.
    expect(
      store
        .sql("SELECT cycle_id FROM daily_run_shortlist WHERE job_id = ?")
        .get(failedPlaceId),
    ).toEqual({ cycle_id: null });
    expect(daily.findEligibleFoundJobsForCycle({ minFit: 70 })).toEqual([
      readyId,
    ]);
  });

  it("requestStaleFits promotes only unlocked found fit_stale=0 jobs", () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const daily = createDailyRunStore(store);

    const [foundId, shortlistedId, closedId] = store.saveFoundJobs({
      searchId: null,
      jobs: [makeJob(105), makeJob(106), makeJob(107)],
    }).added as [number, number, number];
    store.setFit([
      { id: foundId, score: 85, summary: "Fit", reasons: [], gaps: [] },
      { id: shortlistedId, score: 85, summary: "Fit", reasons: [], gaps: [] },
      {
        id: closedId,
        score: 0,
        closed: true,
        summary: "Closed",
        reasons: [],
        gaps: [],
      },
    ]);
    store.setStage([shortlistedId], "shortlisted");

    expect(
      daily.requestStaleFits([foundId, shortlistedId, closedId]),
    ).toEqual([foundId]);
    expect(
      store.sql("SELECT fit_stale FROM jobs WHERE id = ?").get(foundId),
    ).toEqual({ fit_stale: 1 });
    expect(
      store.sql("SELECT fit_stale FROM jobs WHERE id = ?").get(shortlistedId),
    ).toEqual({ fit_stale: 0 });
    expect(
      store.sql("SELECT fit_stale FROM jobs WHERE id = ?").get(closedId),
    ).toEqual({ fit_stale: 0 });
  });

  it("migrates legacy daily_run_cycles CHECK constraints to allow phase='scoring' while keeping all linked rows intact", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "daily-phase-migration-"));
    tempDirs.push(dir);
    const file = path.join(dir, "jobs.sqlite");
    const store = openJobStore(file);
    const initialDaily = createDailyRunStore(store);
    const [queuedId, shortlistedId] = store.saveFoundJobs({
      searchId: null,
      jobs: [makeJob(201), makeJob(202)],
    }).added as [number, number];
    const cycle = initialDaily.startCycle({
      id: "legacy_cycle_1",
      trigger: "manual",
      startedAtMs: 1_700_000_000_000,
    });
    initialDaily.shortlistWave(cycle.id, [queuedId, shortlistedId]);
    const resumes = createResumeStore(store);
    const lease = resumes.startWritingLease(queuedId, "original")!;
    resumes.finishWriting(queuedId, null, lease);
    const apps = createApplicationStore(store);
    const applied = apps.applyJobs(
      { selection: { ids: [queuedId] }, bulk: true, quietNeedsYou: true },
      "confirm_before_submit",
    );
    expect(applied.queuedJobIds).toEqual([queuedId]);

    // Rewrite daily_run_cycles with the pre-scoring CHECK constraint to simulate
    // an existing production SQLite file opened on the upgraded build.
    store.db.exec(`
      PRAGMA foreign_keys = OFF;
      BEGIN IMMEDIATE;
      CREATE TABLE daily_run_cycles_legacy (
        id TEXT PRIMARY KEY,
        trigger TEXT NOT NULL CHECK (trigger IN ('scheduled', 'catch_up', 'manual')),
        status TEXT NOT NULL CHECK (status IN ('running', 'paused', 'completed', 'stopped', 'failed')),
        phase TEXT NOT NULL CHECK (phase IN ('idle', 'searching', 'shortlisting', 'writing_resumes', 'applying', 'paused', 'stopping')),
        started_at INTEGER NOT NULL,
        finished_at INTEGER,
        search_id TEXT,
        found_count INTEGER NOT NULL DEFAULT 0,
        shortlisted_count INTEGER NOT NULL DEFAULT 0,
        applied_count INTEGER NOT NULL DEFAULT 0,
        sent_count INTEGER NOT NULL DEFAULT 0,
        needs_you_count INTEGER NOT NULL DEFAULT 0,
        skipped_blocked_employers_count INTEGER NOT NULL DEFAULT 0,
        skipped_cap_count INTEGER NOT NULL DEFAULT 0,
        error TEXT
      );
      INSERT INTO daily_run_cycles_legacy SELECT * FROM daily_run_cycles;
      PRAGMA legacy_alter_table = ON;
      DROP TABLE daily_run_cycles;
      ALTER TABLE daily_run_cycles_legacy RENAME TO daily_run_cycles;
      PRAGMA legacy_alter_table = OFF;
      COMMIT;
      PRAGMA foreign_keys = ON;
    `);
    store.close();

    const reopened = openJobStore(file);
    stores.push(reopened);
    const beforeDdl = reopened.db
      .prepare(
        "SELECT sql FROM sqlite_schema WHERE type='table' AND name='daily_run_cycles'",
      )
      .get() as { sql: string };
    expect(beforeDdl.sql).not.toContain("'scoring'");

    const migratedDaily = createDailyRunStore(reopened);
    const updated = migratedDaily.updateCycle(cycle.id, { phase: "scoring" });
    expect(updated).toMatchObject({
      id: cycle.id,
      phase: "scoring",
      status: "running",
    });

    // Existing child rows and foreign keys must survive intact.
    expect(
      reopened.sql("SELECT COUNT(*) AS n FROM daily_run_applications WHERE cycle_id = ?").get(cycle.id),
    ).toEqual({ n: 1 });
    expect(
      reopened.sql("SELECT COUNT(*) AS n FROM daily_run_shortlist WHERE cycle_id = ?").get(cycle.id),
    ).toEqual({ n: 1 });
    expect(
      reopened.sql("SELECT COUNT(*) AS n FROM daily_run_preparations WHERE cycle_id = ?").get(cycle.id),
    ).toEqual({ n: 1 });
    expect(reopened.db.prepare("PRAGMA foreign_keys").get()).toEqual({
      foreign_keys: 1,
    });
    expect(reopened.db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });
});
