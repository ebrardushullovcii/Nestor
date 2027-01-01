import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  APPLICATION_NOT_SENT_BY_PERSON,
  SubmissionOutcomeRecordSchema,
  type FoundJob,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";
import { afterEach, expect, it } from "vitest";
import { createApplicationStore } from "../application-store";
import { createDailyRunStore } from "../../daily-run/daily-run";
import { createHomeStore } from "../../overview/home";
import { approveOriginalResumesForTests, createSendGuards } from "../../job-store";
import { createTrackerStore } from "../../tracker/tracker";
import type { JobStore } from "../../shared/store";
import { openJobStore } from "../../open-job-store";
import { readFitCompanyApplicationHistory } from "../history/fit-company-application-history";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const job = (n: number): FoundJob => ({
  title: `Platform Engineer ${n}`,
  company: `Replica ${n}`,
  location: "Remote",
  workModes: ["remote"],
  url: `https://replica.test/jobs/${n}`,
  applyUrl: null,
  sourceId: "replica",
  sourceLabel: "Replica",
  sourceJobId: String(n),
  postedAt: null,
  salaryText: null,
  salaryMin: null,
  salaryMax: null,
  salaryCurrency: null,
  seniority: null,
  employmentType: null,
  summary: null,
  description: "Synthetic posting",
});

const at = (minute: number) =>
  `2026-12-05T10:${String(minute).padStart(2, "0")}:00.000Z`;

/** A send the ledger confirmed: its key, its one record, the row projected. */
function confirmedSend(store: JobStore, jobId: number, summary: string) {
  const applications = createApplicationStore(store);
  const row = applications.forJobs([jobId])[0]!;
  const key = `send_${row.id}`;
  const receipt = SubmissionOutcomeRecordSchema.parse({
    id: `outcome_${row.id}`,
    preflightId: `pre_${row.id}`,
    idempotencyKey: key,
    authorityEnvelopeId: `application_${row.id}`,
    authorityRevision: 1,
    runId: `application_run_${row.id}`,
    jobId: String(jobId),
    resultId: `application_${row.id}_attempt_1`,
    applicationRecordId: `application_${row.id}`,
    outcome: "submitted",
    attemptedAt: at(0),
    verifiedAt: at(1),
    evidence: [
      {
        id: `ev_${row.id}`,
        kind: "employer_site_state",
        observedAt: at(1),
        destination: { origin: "https://replica.test", safePath: "/apply" },
        artifactRefId: null,
        summary,
      },
    ],
    retry: { eligible: false, blockReason: "submission_confirmed" },
  });
  store
    .sql("INSERT INTO send_outcomes (id,job_id,value) VALUES (?,?,?)")
    .run(receipt.id, receipt.jobId, JSON.stringify(receipt));
  const { outcome, ...lineage } = receipt;
  store
    .sql(
      "INSERT INTO send_keys (id,idempotency_key,preflight_id,value) VALUES (?,?,?,?)",
    )
    .run(
      `key_${row.id}`,
      key,
      receipt.preflightId,
      JSON.stringify({
        id: `key_${row.id}`,
        idempotencyKey: key,
        preflightId: lineage.preflightId,
        authorityEnvelopeId: lineage.authorityEnvelopeId,
        authorityRevision: 1,
        runId: lineage.runId,
        jobId: lineage.jobId,
        resultId: lineage.resultId,
        applicationRecordId: lineage.applicationRecordId,
        status: "resolved",
        revision: 1,
        createdAt: at(0),
        updatedAt: at(1),
        armedAt: at(0),
        outcomeId: receipt.id,
        outcome,
        revokedAt: null,
      }),
    );
  store
    .sql(
      `UPDATE applications SET attempt = 1, state = 'submitted', submitted_at = ?,
        submission_outcome_id = ?, submission_outcome_json = ? WHERE id = ?`,
    )
    .run(Date.parse(at(1)), receipt.id, JSON.stringify(receipt), row.id);
  return { row, receipt };
}

function revise(
  previous: SubmissionOutcomeRecord,
  id: string,
  outcome: SubmissionOutcomeRecord["outcome"],
  minute: number,
  summary: string,
): SubmissionOutcomeRecord {
  return SubmissionOutcomeRecordSchema.parse({
    ...previous,
    id,
    outcome,
    verifiedAt: outcome === "outcome_uncertain" ? null : at(minute),
    evidence: [
      {
        id: `ev_${id}`,
        kind: "operator_confirmation",
        observedAt: at(minute),
        destination: { origin: "https://replica.test", safePath: "/apply" },
        artifactRefId: null,
        summary,
      },
    ],
    retry: {
      eligible: false,
      blockReason:
        outcome === "submitted"
          ? "submission_confirmed"
          : outcome === "outcome_uncertain"
            ? "outcome_uncertain"
            : "policy_decision",
    },
  });
}

async function onDisk() {
  const directory = await mkdtemp(path.join(tmpdir(), "nestor-send-history-"));
  const file = path.join(directory, "job-finder.sqlite");
  let store = openJobStore(file);
  cleanups.push(async () => {
    try {
      store.close();
    } catch {
      // Already closed.
    }
    await rm(directory, { recursive: true, force: true });
  });
  return {
    get store() {
      return store;
    },
    restart() {
      store.close();
      store = openJobStore(file);
      return store;
    },
  };
}

it("keeps a reopened confirmation's original record when the send is confirmed again, across restarts", async () => {
  const db = await onDisk();
  const { added } = db.store.saveFoundJobs({ searchId: null, jobs: [job(1)] });
  approveOriginalResumesForTests(db.store, added);
  createApplicationStore(db.store).applyJobs({ selection: { ids: added } });
  const { row, receipt } = confirmedSend(
    db.store,
    added[0]!,
    "The page showed Application scheduled with an Undo control.",
  );
  const guards = createSendGuards(db.store);
  const reopened = revise(
    receipt,
    "reopened",
    "outcome_uncertain",
    2,
    "Reopened.",
  );
  expect(
    (
      await guards.resolveSubmissionOutcome({
        expectedOutcomeId: receipt.id,
        expectedIdempotencyRevision: 1,
        outcome: reopened,
      })
    ).status,
  ).toBe("recorded");
  expect(createApplicationStore(db.store).getApplication(row.id)?.state).toBe(
    "uncertain",
  );

  let store = db.restart();
  expect(createApplicationStore(store).getApplication(row.id)?.state).toBe(
    "uncertain",
  );
  const confirmed = revise(
    reopened,
    "confirmed_again",
    "submitted",
    9,
    "The applied list shows it as sent.",
  );
  expect(
    (
      await createSendGuards(store).resolveSubmissionOutcome({
        expectedOutcomeId: reopened.id,
        expectedIdempotencyRevision: 2,
        outcome: confirmed,
      })
    ).status,
  ).toBe("recorded");

  store = db.restart();
  const applications = createApplicationStore(store);
  expect(applications.getApplication(row.id)).toMatchObject({
    state: "submitted",
  });
  expect(applications.getSendHistory(row.id).map(({ id }) => id)).toEqual([
    receipt.id,
    "reopened",
    "confirmed_again",
  ]);
  // One send call, three revisions of its one record: only the latest is in
  // effect, the earlier two were replaced and are not further sends.
  expect(applications.getSendHistoryInEffect(row.id)).toEqual([
    "confirmed_again",
  ]);
  expect(
    store.sql("SELECT status FROM tracker WHERE job_id = ?").get(row.jobId),
  ).toEqual({ status: "applied" });
});

it("records not sent after a reopened confirmation and keeps that across restarts", async () => {
  const db = await onDisk();
  const { added } = db.store.saveFoundJobs({ searchId: null, jobs: [job(2)] });
  approveOriginalResumesForTests(db.store, added);
  createApplicationStore(db.store).applyJobs({ selection: { ids: added } });
  const { row, receipt } = confirmedSend(
    db.store,
    added[0]!,
    "Your application will be sent in a few minutes. Undo",
  );
  const guards = createSendGuards(db.store);
  const reopened = revise(
    receipt,
    "reopened",
    "outcome_uncertain",
    2,
    "Reopened.",
  );
  await guards.resolveSubmissionOutcome({
    expectedOutcomeId: receipt.id,
    expectedIdempotencyRevision: 1,
    outcome: reopened,
  });
  expect(
    (
      await guards.resolveSubmissionOutcome({
        expectedOutcomeId: reopened.id,
        expectedIdempotencyRevision: 2,
        outcome: revise(
          reopened,
          "not_sent",
          "not_submitted",
          5,
          "User verified on the employer site that this application was not submitted.",
        ),
      })
    ).status,
  ).toBe("recorded");
  const store = db.restart();
  const applications = createApplicationStore(store);
  expect(applications.getApplication(row.id)).toMatchObject({
    submittedAt: null,
  });
  expect(applications.getApplication(row.id)?.state).not.toBe("submitted");
  expect(
    store.sql("SELECT status FROM tracker WHERE job_id = ?").get(row.jobId),
  ).toEqual({ status: "not_sent" });
  expect(applications.getSendHistory(row.id).map((r) => r.outcome)).toEqual([
    "submitted",
    "outcome_uncertain",
    "not_submitted",
  ]);
});

it("still removes an exact duplicate confirmation of one send, and upgrades an older database's trigger", async () => {
  const db = await onDisk();
  const { added } = db.store.saveFoundJobs({ searchId: null, jobs: [job(3)] });
  approveOriginalResumesForTests(db.store, added);
  createApplicationStore(db.store).applyJobs({ selection: { ids: added } });
  const { receipt } = confirmedSend(db.store, added[0]!, "Received.");
  // An older database carries the trigger without the revision exception.
  db.store.sql("DROP TRIGGER send_outcomes_dedupe_submitted_insert").run();
  db.store
    .sql(
      `CREATE TRIGGER send_outcomes_dedupe_submitted_insert AFTER INSERT ON send_outcomes
      WHEN json_extract(NEW.value, '$.outcome') = 'submitted' BEGIN
        DELETE FROM send_outcomes WHERE id <> NEW.id AND job_id = NEW.job_id
          AND json_extract(value, '$.outcome') = 'submitted'
          AND json_extract(value, '$.idempotencyKey') = json_extract(NEW.value, '$.idempotencyKey');
      END`,
    )
    .run();
  const store = db.restart();
  const insert = (record: SubmissionOutcomeRecord) =>
    store
      .sql("INSERT INTO send_outcomes (id,job_id,value) VALUES (?,?,?)")
      .run(record.id, record.jobId, JSON.stringify(record));
  // A plain duplicate confirmation is still collapsed to the newest.
  insert({ ...receipt, id: "duplicate" });
  expect(
    store
      .sql("SELECT id FROM send_outcomes WHERE job_id = ? ORDER BY rowid")
      .all(receipt.jobId),
  ).toEqual([{ id: "duplicate" }]);
  // A confirmation after an uncertain revision keeps the earlier one.
  insert(revise(receipt, "reopened", "outcome_uncertain", 2, "Reopened."));
  insert(revise(receipt, "again", "submitted", 3, "Confirmed again."));
  expect(
    store
      .sql("SELECT id FROM send_outcomes WHERE job_id = ? ORDER BY rowid")
      .all(receipt.jobId),
  ).toEqual([{ id: "duplicate" }, { id: "reopened" }, { id: "again" }]);
});

/** A legacy/manual row-only confirmation (zero send_keys, zero send_outcomes, zero send_markers). */
function legacyManualConfirmedSend(
  store: JobStore,
  jobId: number,
  options: {
    attemptedAt: string;
    verifiedAt: string;
    summary?: string;
    omitOutcomeIdColumn?: boolean;
  },
) {
  const applications = createApplicationStore(store);
  const row = applications.forJobs([jobId])[0]!;
  const key = `person_application_${row.id}_attempt_1`;
  const receipt = SubmissionOutcomeRecordSchema.parse({
    id: `legacy_manual_${row.id}`,
    preflightId: key,
    idempotencyKey: key,
    authorityEnvelopeId: `application_${row.id}`,
    authorityRevision: 1,
    runId: `application_run_${row.id}`,
    jobId: String(jobId),
    resultId: `application_${row.id}_attempt_1`,
    applicationRecordId: `application_${row.id}`,
    outcome: "submitted",
    attemptedAt: options.attemptedAt,
    verifiedAt: options.verifiedAt,
    evidence: [
      {
        id: `ev_legacy_${row.id}`,
        kind: "operator_confirmation",
        observedAt: options.verifiedAt,
        destination: { origin: "https://replica.test", safePath: "/apply" },
        artifactRefId: null,
        summary:
          options.summary ??
          "The applicant confirmed this application on the employer site.",
      },
    ],
    retry: { eligible: false, blockReason: "submission_confirmed" },
  });
  store
    .sql(
      `UPDATE applications SET attempt = 1, state = 'submitted', submitted_at = ?,
        submission_outcome_id = ?, submission_outcome_json = ? WHERE id = ?`,
    )
    .run(
      Date.parse(options.verifiedAt),
      options.omitOutcomeIdColumn ? null : receipt.id,
      JSON.stringify(receipt),
      row.id,
    );
  return { row, receipt };
}

it("reopens a legacy row-only manual confirmation, preserves prior proof and original sent day across both settlement paths and restarts without adding send keys or markers", async () => {
  const db = await onDisk();
  const { added } = db.store.saveFoundJobs({
    searchId: null,
    jobs: [job(10), job(11), job(12)],
  });
  approveOriginalResumesForTests(db.store, added);
  createApplicationStore(db.store).applyJobs({ selection: { ids: added } });

  const dec5Attempt = "2026-12-05T10:00:00.000Z";
  const dec5Confirmed = "2026-12-05T10:01:00.000Z";
  const dec13Start = Date.UTC(2026, 11, 13, 0, 0, 0);
  const dec5Start = Date.UTC(2026, 11, 5, 0, 0, 0);
  const dec13Reopen = "2026-12-13T17:00:00.000Z";
  const dec13Check = "2026-12-13T17:05:00.000Z";

  const { row: rowConfirmed, receipt: origConfirmed } =
    legacyManualConfirmedSend(db.store, added[0]!, {
      attemptedAt: dec5Attempt,
      verifiedAt: dec5Confirmed,
    });
  const { row: rowNotSent, receipt: origNotSent } = legacyManualConfirmedSend(
    db.store,
    added[1]!,
    {
      attemptedAt: dec5Attempt,
      verifiedAt: dec5Confirmed,
    },
  );
  const { row: rowNullOutcomeId, receipt: origNullOutcomeId } =
    legacyManualConfirmedSend(db.store, added[2]!, {
      attemptedAt: dec5Attempt,
      verifiedAt: dec5Confirmed,
      omitOutcomeIdColumn: true,
    });

  // Zero send_keys, send_markers, or send_outcomes before reopening.
  const counts = (store: JobStore) => ({
    keys: Number(
      (store.sql("SELECT COUNT(*) AS n FROM send_keys").get() as { n: number })
        .n,
    ),
    markers: Number(
      (
        store.sql("SELECT COUNT(*) AS n FROM send_markers").get() as {
          n: number;
        }
      ).n,
    ),
    outcomes: Number(
      (
        store.sql("SELECT COUNT(*) AS n FROM send_outcomes").get() as {
          n: number;
        }
      ).n,
    ),
  });
  expect(counts(db.store)).toEqual({ keys: 0, markers: 0, outcomes: 0 });

  const guards = createSendGuards(db.store);
  const reopenReceipt = (orig: SubmissionOutcomeRecord, suffix: string) =>
    SubmissionOutcomeRecordSchema.parse({
      ...orig,
      id: `${orig.id}_reopened_${suffix}`,
      outcome: "outcome_uncertain",
      verifiedAt: null,
      evidence: [
        {
          id: `ev_reopen_${suffix}`,
          kind: "operator_confirmation",
          observedAt: dec13Reopen,
          destination: orig.evidence[0]!.destination,
          artifactRefId: null,
          summary: "The person reopened this send for checking.",
        },
      ],
      retry: { eligible: false, blockReason: "outcome_uncertain" },
      browserAction: { reason: "reopened_for_check" },
    });

  const reopened1 = reopenReceipt(origConfirmed, "1");
  const reopened2 = reopenReceipt(origNotSent, "2");
  const reopened3 = reopenReceipt(origNullOutcomeId, "3");
  expect(
    (
      await guards.reviseKeylessSubmissionOutcome!({
        previousOutcome: origConfirmed,
        revisedAt: dec13Reopen,
        outcome: reopened1,
      })
    ).status,
  ).toBe("recorded");
  expect(
    (
      await guards.reviseKeylessSubmissionOutcome!({
        previousOutcome: origNotSent,
        revisedAt: dec13Reopen,
        outcome: reopened2,
      })
    ).status,
  ).toBe("recorded");
  expect(
    (
      await guards.reviseKeylessSubmissionOutcome!({
        previousOutcome: origNullOutcomeId,
        revisedAt: dec13Reopen,
        outcome: reopened3,
      })
    ).status,
  ).toBe("recorded");
  expect(counts(db.store)).toEqual({ keys: 0, markers: 0, outcomes: 6 });

  // Restart 1: startup reconciliation MUST NOT revert reopened legacy rows back to submitted!
  let store = db.restart();
  let apps = createApplicationStore(store);
  let daily = createDailyRunStore(store);
  for (const row of [rowConfirmed, rowNotSent, rowNullOutcomeId]) {
    expect(apps.getApplication(row.id)).toMatchObject({
      state: "uncertain",
      submittedAt: null,
    });
    expect(apps.getSendReview(row.id)?.uncertainCount).toBe(1);
    expect(apps.getSendHistory(row.id).map((r) => r.outcome)).toEqual([
      "submitted",
      "outcome_uncertain",
    ]);
    expect(apps.getSendHistory(row.id)[0]!.evidence[0]!.summary).toBe(
      "The applicant confirmed this application on the employer site.",
    );
    expect(daily.hasUnsettledUncertainSend(row.jobId)).toBe(true);
  }
  expect(counts(store)).toEqual({ keys: 0, markers: 0, outcomes: 6 });

  // Correction way 1: confirm sent on Dec 13 -> original Dec 5 day MUST be preserved!
  const reconfirmed = SubmissionOutcomeRecordSchema.parse({
    ...reopened1,
    id: "legacy_reconfirmed_1",
    outcome: "submitted",
    verifiedAt: dec13Check,
    evidence: [
      {
        id: "ev_reconfirmed_1",
        kind: "operator_confirmation",
        observedAt: dec13Check,
        destination: origConfirmed.evidence[0]!.destination,
        artifactRefId: null,
        summary:
          "User verified on the employer site that this application was submitted.",
      },
    ],
    retry: { eligible: false, blockReason: "submission_confirmed" },
  });
  expect(
    (
      await createSendGuards(store).reviseKeylessSubmissionOutcome!({
        previousOutcome: reopened1,
        revisedAt: dec13Check,
        outcome: reconfirmed,
      })
    ).status,
  ).toBe("recorded");

  // Correction way 2: confirm not sent on Dec 13.
  const markedNotSent = SubmissionOutcomeRecordSchema.parse({
    ...reopened2,
    id: "legacy_not_sent_2",
    outcome: "not_submitted",
    verifiedAt: dec13Check,
    evidence: [
      {
        id: "ev_not_sent_2",
        kind: "operator_confirmation",
        observedAt: dec13Check,
        destination: origNotSent.evidence[0]!.destination,
        artifactRefId: null,
        summary:
          "User verified on the employer site that this application was not submitted.",
      },
    ],
    retry: { eligible: false, blockReason: "policy_decision" },
  });
  expect(
    (
      await createSendGuards(store).reviseKeylessSubmissionOutcome!({
        previousOutcome: reopened2,
        revisedAt: dec13Check,
        outcome: markedNotSent,
      })
    ).status,
  ).toBe("recorded");

  // Restart 2: verify full durability, preserved original dates, daily counters, Home buckets, and zero new keys/markers.
  store = db.restart();
  apps = createApplicationStore(store);
  daily = createDailyRunStore(store);
  const tracker = createTrackerStore(store);
  const home = createHomeStore(store);

  expect(counts(store)).toEqual({ keys: 0, markers: 0, outcomes: 8 });
  // Re-confirmed row: submitted_at & applied_at stay on Dec 5, while receipt.verifiedAt is Dec 13.
  expect(apps.getApplication(rowConfirmed.id)).toMatchObject({
    state: "submitted",
    submittedAt: dec5Confirmed,
  });
  expect(apps.getSubmissionReceipt(rowConfirmed.id)).toMatchObject({
    id: "legacy_reconfirmed_1",
    attemptedAt: dec5Attempt,
    verifiedAt: dec13Check,
  });
  expect(tracker.getRow(rowConfirmed.jobId)).toMatchObject({
    status: "applied",
    appliedAt: dec5Confirmed,
  });
  expect(apps.getSendHistory(rowConfirmed.id).map((r) => r.outcome)).toEqual([
    "submitted",
    "outcome_uncertain",
    "submitted",
  ]);
  expect(apps.getSendHistory(rowConfirmed.id)[0]!.evidence[0]!.summary).toBe(
    "The applicant confirmed this application on the employer site.",
  );
  // Daily counter & Home activity: Dec 13 sees 0, Dec 5 sees 1!
  expect(daily.countConfirmedSendsSince(dec13Start)).toBe(0);
  expect(daily.countConfirmedSendsSince(dec5Start)).toBe(1);
  const summary = home.summary(
    { utcOffsetMinutes: 0 },
    Date.parse("2026-12-13T18:00:00.000Z"),
  );
  expect(summary.days.find((d) => d.day === "2026-12-05")?.sent).toBe(1);
  expect(summary.days.find((d) => d.day === "2026-12-13")?.sent).toBe(0);

  // Not-sent row: stays not submitted, tracker not_sent, clear error (not generic unrecorded-error backfill), history preserved.
  expect(apps.getApplication(rowNotSent.id)).toMatchObject({
    submittedAt: null,
    error: "You reported that this application was not sent.",
  });
  expect(apps.getApplication(rowNotSent.id)?.state).not.toBe("submitted");
  expect(tracker.getRow(rowNotSent.jobId)).toMatchObject({
    status: "not_sent",
    appliedAt: null,
  });
  expect(apps.getSendReview(rowNotSent.id)?.uncertainCount ?? 0).toBe(0);
  expect(daily.hasUnsettledUncertainSend(rowNotSent.jobId)).toBe(false);
  expect(apps.getSendHistory(rowNotSent.id).map((r) => r.outcome)).toEqual([
    "submitted",
    "outcome_uncertain",
    "not_submitted",
  ]);
  // Keyless legacy rows: the latest revision of the one call is in effect.
  expect(apps.getSendHistoryInEffect(rowNotSent.id)).toEqual([
    "legacy_not_sent_2",
  ]);
  expect(apps.getSendHistoryInEffect(rowConfirmed.id)).toEqual([
    "legacy_reconfirmed_1",
  ]);
});

it("preserves original sent day on keyed re-confirmation and on confirming an older uncertain send on a stopped row", async () => {
  const db = await onDisk();
  const { added } = db.store.saveFoundJobs({
    searchId: null,
    jobs: [job(20), job(21)],
  });
  approveOriginalResumesForTests(db.store, added);
  createApplicationStore(db.store).applyJobs({ selection: { ids: added } });

  const dec5Attempt = "2026-12-05T10:00:00.000Z";
  const dec5Confirmed = "2026-12-05T10:01:00.000Z";
  const dec13Start = Date.UTC(2026, 11, 13, 0, 0, 0);
  const dec5Start = Date.UTC(2026, 11, 5, 0, 0, 0);
  const dec13Reopen = "2026-12-13T17:00:00.000Z";
  const dec13Check = "2026-12-13T17:05:00.000Z";

  // Job 1: keyed confirmation from Dec 5, reopened and re-confirmed on Dec 13.
  const { row: keyedRow, receipt: keyedOrig } = confirmedSend(
    db.store,
    added[0]!,
    "Application scheduled. Undo · 5:00",
  );
  const guards = createSendGuards(db.store);
  const keyedReopened = SubmissionOutcomeRecordSchema.parse({
    ...keyedOrig,
    id: "keyed_reopened",
    outcome: "outcome_uncertain",
    verifiedAt: null,
    evidence: [
      {
        id: "ev_keyed_reopen",
        kind: "operator_confirmation",
        observedAt: dec13Reopen,
        destination: keyedOrig.evidence[0]!.destination,
        artifactRefId: null,
        summary: "The person reopened this send for checking.",
      },
    ],
    retry: { eligible: false, blockReason: "outcome_uncertain" },
    browserAction: { reason: "reopened_for_check" },
  });
  // Keyed rows refuse keyless path.
  expect(
    (
      await guards.reviseKeylessSubmissionOutcome!({
        previousOutcome: keyedOrig,
        revisedAt: dec13Reopen,
        outcome: keyedReopened,
      })
    ).status,
  ).toBe("has_ledger_key");

  expect(
    (
      await guards.resolveSubmissionOutcome({
        expectedOutcomeId: keyedOrig.id,
        expectedIdempotencyRevision: 1,
        revisedAt: dec13Reopen,
        outcome: keyedReopened,
      })
    ).status,
  ).toBe("recorded");

  const keyedConfirmed = SubmissionOutcomeRecordSchema.parse({
    ...keyedReopened,
    id: "keyed_reconfirmed",
    outcome: "submitted",
    verifiedAt: dec13Check,
    evidence: [
      {
        id: "ev_keyed_confirmed",
        kind: "operator_confirmation",
        observedAt: dec13Check,
        destination: keyedOrig.evidence[0]!.destination,
        artifactRefId: null,
        summary:
          "User verified on the employer site that this application was submitted.",
      },
    ],
    retry: { eligible: false, blockReason: "submission_confirmed" },
  });
  expect(
    (
      await guards.resolveSubmissionOutcome({
        expectedOutcomeId: keyedReopened.id,
        expectedIdempotencyRevision: 2,
        revisedAt: dec13Check,
        outcome: keyedConfirmed,
      })
    ).status,
  ).toBe("recorded");

  // Job 2: stopped application on attempt 2 carrying an older attempt-1 uncertain send from Dec 5, confirmed on Dec 13.
  const apps = createApplicationStore(db.store);
  const stoppedRow = apps.forJobs([added[1]!])[0]!;
  const oldUncertain = SubmissionOutcomeRecordSchema.parse({
    id: "old_uncertain_1",
    preflightId: "pre_old_1",
    idempotencyKey: "send_old_1",
    authorityEnvelopeId: `application_${stoppedRow.id}`,
    authorityRevision: 1,
    runId: `application_run_${stoppedRow.id}`,
    jobId: String(stoppedRow.jobId),
    resultId: `application_${stoppedRow.id}_attempt_1`,
    applicationRecordId: `application_${stoppedRow.id}`,
    outcome: "outcome_uncertain",
    attemptedAt: dec5Attempt,
    verifiedAt: null,
    evidence: [
      {
        id: "ev_old_uncertain_1",
        kind: "employer_site_state",
        observedAt: dec5Attempt,
        destination: { origin: "https://replica.test", safePath: "/apply" },
        artifactRefId: null,
        summary: "No confirmation banner appeared after submit.",
      },
    ],
    retry: { eligible: false, blockReason: "outcome_uncertain" },
  });
  db.store
    .sql("INSERT INTO send_outcomes (id,job_id,value) VALUES (?,?,?)")
    .run(oldUncertain.id, oldUncertain.jobId, JSON.stringify(oldUncertain));
  db.store
    .sql(
      "INSERT INTO send_keys (id,idempotency_key,preflight_id,value) VALUES (?,?,?,?)",
    )
    .run(
      "key_old_1",
      oldUncertain.idempotencyKey,
      oldUncertain.preflightId,
      JSON.stringify({
        id: "key_old_1",
        idempotencyKey: oldUncertain.idempotencyKey,
        preflightId: oldUncertain.preflightId,
        authorityEnvelopeId: oldUncertain.authorityEnvelopeId,
        authorityRevision: 1,
        runId: oldUncertain.runId,
        jobId: oldUncertain.jobId,
        resultId: oldUncertain.resultId,
        applicationRecordId: oldUncertain.applicationRecordId,
        status: "outcome_uncertain",
        revision: 1,
        createdAt: dec5Attempt,
        updatedAt: dec5Attempt,
        armedAt: dec5Attempt,
        outcomeId: oldUncertain.id,
        outcome: "outcome_uncertain",
        revokedAt: null,
      }),
    );
  db.store
    .sql(
      "UPDATE applications SET attempt = 2, state = 'stopped', submitted_at = NULL, submission_outcome_id = NULL, submission_outcome_json = NULL WHERE id = ?",
    )
    .run(stoppedRow.id);

  const oldConfirmed = SubmissionOutcomeRecordSchema.parse({
    ...oldUncertain,
    id: "old_uncertain_confirmed",
    outcome: "submitted",
    verifiedAt: dec13Check,
    evidence: [
      {
        id: "ev_old_confirmed",
        kind: "operator_confirmation",
        observedAt: dec13Check,
        destination: oldUncertain.evidence[0]!.destination,
        artifactRefId: null,
        summary:
          "User verified on the employer site that this application was submitted.",
      },
    ],
    retry: { eligible: false, blockReason: "submission_confirmed" },
  });
  expect(
    (
      await guards.resolveSubmissionOutcome({
        expectedOutcomeId: oldUncertain.id,
        expectedIdempotencyRevision: 1,
        revisedAt: dec13Check,
        outcome: oldConfirmed,
      })
    ).status,
  ).toBe("recorded");

  const restarted = db.restart();
  const restartedApps = createApplicationStore(restarted);
  const daily = createDailyRunStore(restarted);
  const tracker = createTrackerStore(restarted);
  const home = createHomeStore(restarted);

  expect(restartedApps.getApplication(keyedRow.id)).toMatchObject({
    state: "submitted",
    submittedAt: dec5Confirmed,
  });
  expect(tracker.getRow(keyedRow.jobId)).toMatchObject({
    status: "applied",
    appliedAt: dec5Confirmed,
  });
  expect(restartedApps.getApplication(stoppedRow.id)).toMatchObject({
    state: "submitted",
    submittedAt: dec5Attempt,
  });
  expect(tracker.getRow(stoppedRow.jobId)).toMatchObject({
    status: "applied",
    appliedAt: dec5Attempt,
  });
  // Neither re-confirmation shifts daily count or Home chart to Dec 13!
  expect(daily.countConfirmedSendsSince(dec13Start)).toBe(0);
  expect(daily.countConfirmedSendsSince(dec5Start)).toBe(2);
  const summary = home.summary(
    { utcOffsetMinutes: 0 },
    Date.parse("2026-12-13T18:00:00.000Z"),
  );
  expect(summary.days.find((d) => d.day === "2026-12-05")?.sent).toBe(2);
  expect(summary.days.find((d) => d.day === "2026-12-13")?.sent).toBe(0);
});

it("names the record in effect for each send call, so revisions of one send are not read as more sends", async () => {
  const db = await onDisk();
  const { added } = db.store.saveFoundJobs({ searchId: null, jobs: [job(30)] });
  approveOriginalResumesForTests(db.store, added);
  createApplicationStore(db.store).applyJobs({ selection: { ids: added } });
  const { row, receipt } = confirmedSend(db.store, added[0]!, "Received.");
  const guards = createSendGuards(db.store);
  // The first send is reopened and then marked not sent: three records, one send.
  const reopened = revise(
    receipt,
    "first_reopened",
    "outcome_uncertain",
    2,
    "Reopened.",
  );
  await guards.resolveSubmissionOutcome({
    expectedOutcomeId: receipt.id,
    expectedIdempotencyRevision: 1,
    outcome: reopened,
  });
  await guards.resolveSubmissionOutcome({
    expectedOutcomeId: reopened.id,
    expectedIdempotencyRevision: 2,
    outcome: revise(
      reopened,
      "first_not_sent",
      "not_submitted",
      3,
      "Not sent.",
    ),
  });
  // A second, separate send call on a later attempt, confirmed once.
  const second = SubmissionOutcomeRecordSchema.parse({
    ...revise(receipt, "second_sent", "submitted", 6, "Received again."),
    preflightId: `pre_${row.id}_2`,
    idempotencyKey: `send_${row.id}_2`,
    resultId: `application_${row.id}_attempt_2`,
    attemptedAt: at(5),
  });
  db.store
    .sql("INSERT INTO send_outcomes (id,job_id,value) VALUES (?,?,?)")
    .run(second.id, second.jobId, JSON.stringify(second));
  db.store
    .sql(
      "INSERT INTO send_keys (id,idempotency_key,preflight_id,value) VALUES (?,?,?,?)",
    )
    .run(
      "key_second",
      second.idempotencyKey,
      second.preflightId,
      JSON.stringify({
        id: "key_second",
        idempotencyKey: second.idempotencyKey,
        preflightId: second.preflightId,
        authorityEnvelopeId: second.authorityEnvelopeId,
        authorityRevision: 1,
        runId: second.runId,
        jobId: second.jobId,
        resultId: second.resultId,
        applicationRecordId: second.applicationRecordId,
        status: "resolved",
        revision: 1,
        createdAt: at(5),
        updatedAt: at(6),
        armedAt: at(5),
        outcomeId: second.id,
        outcome: "submitted",
        revokedAt: null,
      }),
    );
  db.store.sql("UPDATE applications SET attempt = 2 WHERE id = ?").run(row.id);

  const store = db.restart();
  const applications = createApplicationStore(store);
  expect(applications.getSendHistory(row.id).map(({ id }) => id)).toEqual([
    receipt.id,
    "first_reopened",
    "first_not_sent",
    "second_sent",
  ]);
  expect(applications.getSendHistoryInEffect(row.id).toSorted()).toEqual([
    "first_not_sent",
    "second_sent",
  ]);
});

it("projects operator not_submitted to stopped with APPLICATION_NOT_SENT_BY_PERSON, clears pending receipt checks atomically, and preserves model checked_not_sent as failed", async () => {
  const db = await onDisk();
  const { added } = db.store.saveFoundJobs({
    searchId: null,
    jobs: [job(40), job(41), job(42)],
  });
  approveOriginalResumesForTests(db.store, added);
  const apps = createApplicationStore(db.store);
  apps.applyJobs({ selection: { ids: added } });
  const guards = createSendGuards(db.store);

  const seedUncertain = (
    jobId: number,
    suffix: string,
    priorError: string | null,
  ) => {
    const row = apps.claimNext()!;
    expect(row.jobId).toBe(jobId);
    const receipt = SubmissionOutcomeRecordSchema.parse({
      id: `out_uncertain_${suffix}`,
      preflightId: `pre_${suffix}`,
      idempotencyKey: `send_${suffix}`,
      authorityEnvelopeId: "env_test",
      authorityRevision: 1,
      runId: `application_run_${row.id}`,
      jobId: String(jobId),
      resultId: `application_${row.id}_attempt_${row.attempt}`,
      applicationRecordId: `application_${row.id}`,
      outcome: "outcome_uncertain",
      attemptedAt: at(1),
      verifiedAt: null,
      evidence: [],
      retry: { eligible: false, blockReason: "outcome_uncertain" },
    });
    db.store
      .sql("INSERT INTO send_outcomes (id,job_id,value) VALUES (?,?,?)")
      .run(receipt.id, receipt.jobId, JSON.stringify(receipt));
    db.store
      .sql(
        "INSERT INTO send_keys (id,idempotency_key,preflight_id,value) VALUES (?,?,?,?)",
      )
      .run(
        `key_${suffix}`,
        receipt.idempotencyKey,
        receipt.preflightId,
        JSON.stringify({
          id: `key_${suffix}`,
          idempotencyKey: receipt.idempotencyKey,
          preflightId: receipt.preflightId,
          authorityEnvelopeId: receipt.authorityEnvelopeId,
          authorityRevision: 1,
          runId: receipt.runId,
          jobId: receipt.jobId,
          resultId: receipt.resultId,
          applicationRecordId: receipt.applicationRecordId,
          status: "outcome_uncertain",
          revision: 1,
          createdAt: at(1),
          updatedAt: at(1),
          armedAt: at(1),
          outcomeId: receipt.id,
          outcome: "outcome_uncertain",
          revokedAt: null,
        }),
      );
    db.store
      .sql(
        `UPDATE applications SET state = 'uncertain', error = ?, submission_outcome_id = ?, submission_outcome_json = ? WHERE id = ?`,
      )
      .run(priorError, receipt.id, JSON.stringify(receipt), row.id);
    apps.scheduleReceiptCheck(row.id, row.attempt);
    return { row, receipt };
  };

  // 1. Operator "It didn't go through" on an uncertain send (even with a prior crash error)
  const op = seedUncertain(
    added[0]!,
    "op_not_sent",
    "The app closed while this application was being sent.",
  );
  const opOutcome = SubmissionOutcomeRecordSchema.parse({
    ...op.receipt,
    id: "out_op_not_sent",
    outcome: "not_submitted",
    verifiedAt: at(2),
    evidence: [
      {
        id: "ev_op_not_sent",
        kind: "operator_confirmation",
        observedAt: at(2),
        destination: {
          origin: "https://jobs.example.test",
          safePath: "/apply/40",
        },
        artifactRefId: null,
        summary: APPLICATION_NOT_SENT_BY_PERSON,
      },
    ],
    retry: { eligible: false, blockReason: "policy_decision" },
  });
  expect(
    (
      await guards.resolveSubmissionOutcome({
        expectedOutcomeId: op.receipt.id,
        expectedIdempotencyRevision: 1,
        outcome: opOutcome,
      })
    ).status,
  ).toBe("recorded");

  // 2. Automatic receipt check confirms genuinely undelivered (not_submitted)
  const undelivered = seedUncertain(
    added[1]!,
    "model_not_sent",
    "The app closed while this application was being sent.",
  );
  const undeliveredOutcome = SubmissionOutcomeRecordSchema.parse({
    ...undelivered.receipt,
    id: "out_model_not_sent",
    outcome: "not_submitted",
    verifiedAt: at(2),
    evidence: [
      {
        id: "ev_model_not_sent",
        kind: "employer_site_state",
        observedAt: at(2),
        destination: {
          origin: "https://jobs.example.test",
          safePath: "/apply/41",
        },
        receiptCheck: {
          automatic: true,
          investigations: [
            { channel: "employer_site", result: "no_receipt_observed" },
            { channel: "mailbox", result: "no_receipt_observed" },
          ],
        },
        artifactRefId: null,
        summary: "Employer portal and mailbox show no application received.",
      },
    ],
    retry: { eligible: false, blockReason: "policy_decision" },
    browserAction: { reason: "model_observed_outcome" },
  });
  expect(
    (
      await guards.resolveSubmissionOutcome({
        expectedOutcomeId: undelivered.receipt.id,
        expectedIdempotencyRevision: 1,
        outcome: undeliveredOutcome,
      })
    ).status,
  ).toBe("recorded");

  // 3. Automatic receipt check commits inconclusive outcome_uncertain -> clears pending check atomically
  const inconclusive = seedUncertain(added[2]!, "auto_inconclusive", null);
  const inconclusiveOutcome = SubmissionOutcomeRecordSchema.parse({
    ...inconclusive.receipt,
    id: "out_auto_inconclusive",
    outcome: "outcome_uncertain",
    verifiedAt: null,
    evidence: [
      {
        id: "ev_auto_inconclusive",
        kind: "employer_site_state",
        observedAt: at(2),
        destination: {
          origin: "https://jobs.example.test",
          safePath: "/apply/42",
        },
        receiptCheck: {
          automatic: true,
          investigations: [
            { channel: "employer_site", result: "inconclusive" },
            { channel: "mailbox", result: "no_receipt_observed" },
          ],
        },
        artifactRefId: null,
        summary:
          "Employer portal is still syncing; delivery could not be confirmed.",
      },
    ],
    retry: { eligible: false, blockReason: "outcome_uncertain" },
    browserAction: { reason: "model_observed_outcome" },
  });
  expect(
    (
      await guards.resolveSubmissionOutcome({
        expectedOutcomeId: inconclusive.receipt.id,
        expectedIdempotencyRevision: 1,
        outcome: inconclusiveOutcome,
      })
    ).status,
  ).toBe("recorded");

  const store = db.restart();
  const restartedApps = createApplicationStore(store);
  const tracker = createTrackerStore(store);

  expect(restartedApps.getApplication(op.row.id)).toMatchObject({
    state: "stopped",
    error: APPLICATION_NOT_SENT_BY_PERSON,
    submittedAt: null,
  });
  expect(
    restartedApps.getApplication(op.row.id)?.receiptCheckPending,
  ).toBeUndefined();
  expect(tracker.getRow(op.row.jobId)).toMatchObject({
    status: "not_sent",
    work: "stopped",
    workError: APPLICATION_NOT_SENT_BY_PERSON,
  });

  expect(restartedApps.getApplication(undelivered.row.id)).toMatchObject({
    state: "failed",
    error: "Employer portal and mailbox show no application received.",
    submittedAt: null,
  });
  expect(
    restartedApps.getApplication(undelivered.row.id)?.receiptCheckPending,
  ).toBeUndefined();
  expect(tracker.getRow(undelivered.row.jobId)).toMatchObject({
    status: "not_sent",
    work: "failed",
    reason: "checked_not_sent",
    attemptedAt: undelivered.receipt.attemptedAt,
  });
  expect(tracker.getRow(op.row.jobId)?.reason).toBe("reported_not_sent");
  expect(tracker.getRow(inconclusive.row.jobId)?.reason).toBe("check_send");

  expect(restartedApps.getApplication(inconclusive.row.id)).toMatchObject({
    state: "uncertain",
    submittedAt: null,
  });
  expect(
    restartedApps.getApplication(inconclusive.row.id)?.receiptCheckPending,
  ).toBeUndefined();
  expect(restartedApps.hasPendingReceiptCheck()).toBe(false);
});

it("never falls back to raw unsanitized jobs.url in applications.history or readFitCompanyApplicationHistory when sanitizeRecordedUrl rejects the URL", async () => {
  const db = await onDisk();
  const { added } = db.store.saveFoundJobs({
    searchId: null,
    jobs: [job(91), job(92)],
  });
  const [mailboxJob, jsJob] = added as [number, number];
  const timestamp = Date.parse("2026-12-01T12:00:00.000Z");

  db.store
    .sql("UPDATE jobs SET company=?, title=?, url=? WHERE id=?")
    .run(
      "LeakGuardCo",
      "Security Engineer",
      "https://mail.google.com/mail/u/0/#inbox/private-token-123",
      mailboxJob,
    );
  db.store
    .sql("UPDATE jobs SET company=?, title=?, url=? WHERE id=?")
    .run("LeakGuardCo", "AppSec Engineer", "javascript:alert(1)", jsJob);

  db.store
    .sql(
      `INSERT INTO applications (job_id, mode, state, attempt, queued_at, updated_at, submitted_at)
       VALUES (?, 'autonomous_submit', 'submitted', 1, ?, ?, ?),
              (?, 'autonomous_submit', 'failed', 1, ?, ?, NULL)`,
    )
    .run(
      mailboxJob,
      timestamp,
      timestamp,
      timestamp,
      jsJob,
      timestamp,
      timestamp,
    );

  const applications = createApplicationStore(db.store);
  const appHistory = applications.history();
  expect(
    appHistory.applications.map((entry) => ({
      jobId: entry.jobId,
      url: entry.url,
    })),
  ).toEqual([
    { jobId: mailboxJob, url: "" },
    { jobId: jsJob, url: "" },
  ]);

  const fitHistory = readFitCompanyApplicationHistory(db.store, [
    "LeakGuardCo",
  ]);
  const serialized = JSON.stringify(fitHistory.get("leakguardco"));
  expect(serialized).not.toContain("mail.google.com");
  expect(serialized).not.toContain("private-token-123");
  expect(serialized).not.toContain("javascript:alert(1)");
  expect(serialized).not.toContain('"url":""');
  expect(fitHistory.get("leakguardco")?.priorSends[0]?.url).toBeUndefined();
  expect("url" in (fitHistory.get("leakguardco")?.priorSends[0] ?? {})).toBe(
    false,
  );
  expect(
    fitHistory.get("leakguardco")?.recordedOutcomes?.[0]?.url,
  ).toBeUndefined();
  expect(
    "url" in (fitHistory.get("leakguardco")?.recordedOutcomes?.[0] ?? {}),
  ).toBe(false);
});
