import {
  APPLICATION_STOP_REASONS,
  APPLY_ENDED_WITHOUT_REASON,
  SubmissionOutcomeRecordSchema,
  type FoundJob,
} from "@nestor/contracts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";

import { STOPPED_WITHOUT_RECORDED_REASON } from "./application-schema";
import { createApplicationStore } from "./applications";
import {
  approveOriginalResumesForTests,
  openJobStore,
  type JobStore,
} from "./job-store";

const stores: JobStore[] = [];
const folders: string[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) {
    try {
      store.close();
    } catch {
      // Closed by a restart already.
    }
  }
  for (const folder of folders.splice(0))
    rmSync(folder, { recursive: true, force: true });
});

function onDisk() {
  const folder = mkdtempSync(path.join(tmpdir(), "nestor-stop-reasons-"));
  folders.push(folder);
  return path.join(folder, "job-finder.sqlite");
}

function open(file: string) {
  const jobs = openJobStore(file);
  stores.push(jobs);
  return { jobs, applications: createApplicationStore(jobs) };
}

function add(jobs: JobStore, count: number) {
  const { added } = jobs.saveFoundJobs({
    searchId: "search",
    jobs: Array.from(
      { length: count },
      (_, i): FoundJob => ({
        title: `Engineer ${i}`,
        company: `Company ${i}`,
        location: "Remote",
        workModes: ["remote"],
        url: `https://jobs.example.test/${i}`,
        applyUrl: null,
        sourceId: "replica",
        sourceLabel: "Replica",
        sourceJobId: String(i),
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "Synthetic listing",
      }),
    ),
  });
  approveOriginalResumesForTests(jobs, added);
  return added;
}

const report = (() => {
  const entries: Record<string, unknown> = {};
  return {
    entries,
    async write() {
      const file = process.env.NESTOR_STOP_REASONS_REPORT;
      if (!file) return;
      const { writeFile } = await import("node:fs/promises");
      await writeFile(file, `${JSON.stringify(entries, null, 2)}\n`);
    },
  };
})();

it("records who stopped Apply on single, assistant and daily-run stops, keeps it across a restart, and leaves a cause-less stop unattributed", async () => {
  const file = onDisk();
  const { jobs, applications } = open(file);
  const ids = add(jobs, 4);
  applications.applyJobs({ selection: { ids } });
  const rows = applications.forJobs(ids);
  const [readyRow, running, assistant, bare] = rows;
  // A Ready row, a running row, and two still queued.
  const claimed = applications.claimNext()!;
  expect(claimed.id).toBe(readyRow!.id);
  applications.finishPreparation({
    id: claimed.id,
    attempt: claimed.attempt,
    state: "ready",
  });
  const runningRow = applications.claimNext()!;
  expect(runningRow.id).toBe(running!.id);

  expect(applications.stopByCause(readyRow!.id, "person")).toBe(true);
  expect(applications.stopByCause(running!.id, "daily_run_stop")).toBe(true);
  expect(applications.stopByCause(assistant!.id, "assistant")).toBe(true);
  expect(applications.stop(bare!.id)).toBe(true);
  // A stop never reaches a row that already left Apply's hands.
  expect(applications.stopByCause(readyRow!.id, "person")).toBe(false);

  const read = (store: typeof applications) =>
    Object.fromEntries(
      [readyRow, running, assistant, bare].map((row) => {
        const current = store.getApplication(row!.id)!;
        return [row!.id, { state: current.state, error: current.error }];
      }),
    );
  const before = read(applications);
  expect(before[readyRow!.id]).toEqual({
    state: "stopped",
    error: APPLICATION_STOP_REASONS.person,
  });
  expect(before[running!.id]).toEqual({
    state: "stopped",
    error: APPLICATION_STOP_REASONS.daily_run_stop,
  });
  expect(before[assistant!.id]).toEqual({
    state: "stopped",
    error: APPLICATION_STOP_REASONS.assistant,
  });
  expect(before[bare!.id]).toEqual({ state: "stopped", error: null });

  // Restart: the reconcile backfills only the stop nobody attributed.
  jobs.close();
  const restarted = open(file);
  const after = read(restarted.applications);
  expect(after[readyRow!.id]).toEqual(before[readyRow!.id]);
  expect(after[running!.id]).toEqual(before[running!.id]);
  expect(after[assistant!.id]).toEqual(before[assistant!.id]);
  expect(after[bare!.id]).toEqual({
    state: "stopped",
    error: STOPPED_WITHOUT_RECORDED_REASON,
  });

  // A stop the person made stays an ordinary cancellation: bulk Apply
  // queues it again, exactly as it did before the reason was recorded.
  const queuedAgain = restarted.applications.applyJobs({
    selection: { ids },
    bulk: true,
  });
  expect(new Set(queuedAgain.queuedJobIds)).toEqual(
    new Set([readyRow!.jobId, running!.jobId, assistant!.jobId, bare!.jobId]),
  );
  report.entries.stops = { beforeRestart: before, afterRestart: after };
  await report.write();
});

it("does not turn an unexplained interruption into a decline when Apply is retried", () => {
  const file = onDisk();
  const { jobs, applications } = open(file);
  const ids = add(jobs, 2);
  applications.applyJobs({ selection: { ids } });
  const [interrupted, declined] = applications.forJobs(ids);
  expect(applications.stop(interrupted!.id, APPLY_ENDED_WITHOUT_REASON)).toBe(true);
  expect(applications.stop(declined!.id, "The employer declined the application.")).toBe(true);
  jobs.close();
  const restarted = open(file);
  const retry = restarted.applications.applyJobs({ selection: { ids }, bulk: true });
  expect(retry.queuedJobIds).toEqual([interrupted!.jobId]);
  expect(restarted.applications.getApplication(declined!.id)?.state).toBe("stopped");
});

it("keeps a not-sent ledger record on a row the model then skipped as already applied, across a restart", () => {
  const file = onDisk();
  const { jobs, applications } = open(file);
  const [jobId] = add(jobs, 1);
  applications.applyJobs({ selection: { ids: [jobId!] } });
  const row = applications.claimNext()!;
  const at = "2026-12-13T10:00:00.000Z";
  const receipt = SubmissionOutcomeRecordSchema.parse({
    id: "outcome_prior_application",
    preflightId: "preflight_prior_application",
    idempotencyKey: "model_send_prior_application",
    authorityEnvelopeId: "env",
    authorityRevision: 1,
    jobId: String(row.jobId),
    applicationRecordId: `application_${row.id}`,
    runId: `application_run_${row.id}`,
    resultId: `application_${row.id}_attempt_${row.attempt}`,
    outcome: "not_submitted",
    attemptedAt: at,
    verifiedAt: at,
    evidence: [
      {
        id: "evidence_prior",
        kind: "employer_site_state",
        observedAt: at,
        destination: { origin: "https://jobs.example.test", safePath: "/0" },
        artifactRefId: null,
        summary: "The site says: you have already applied to this job.",
      },
    ],
    retry: { eligible: false, blockReason: "policy_decision" },
    browserAction: { reason: "model_observed_outcome" },
  });
  expect(
    applications.retainNotSubmittedSend(row.id, row.attempt, receipt),
  ).toBe(true);
  expect(
    applications.skip(
      row.id,
      row.attempt,
      "You have already applied to this job (Nov 28).",
    ),
  ).toBe(true);
  const settled = () => ({
    state: applications.getApplication(row.id)!.state,
    error: applications.getApplication(row.id)!.error,
    receipt: applications.getSubmissionReceipt(row.id)?.outcome ?? null,
  });
  const expected = {
    state: "skipped",
    error: "You have already applied to this job (Nov 28).",
    receipt: "not_submitted",
  };
  expect(settled()).toEqual(expected);

  jobs.close();
  const restarted = open(file);
  expect({
    state: restarted.applications.getApplication(row.id)!.state,
    error: restarted.applications.getApplication(row.id)!.error,
    receipt:
      restarted.applications.getSubmissionReceipt(row.id)?.outcome ?? null,
  }).toEqual(expected);
  // A sent or uncertain record is never kept this way: those settle the
  // row through the ledger, not through the model's skip.
  expect(
    restarted.applications.retainNotSubmittedSend(row.id, row.attempt, {
      ...receipt,
      outcome: "outcome_uncertain",
      verifiedAt: null,
      retry: { eligible: false, blockReason: "outcome_uncertain" },
    }),
  ).toBe(false);
});
