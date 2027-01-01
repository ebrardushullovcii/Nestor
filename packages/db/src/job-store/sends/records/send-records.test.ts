import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  ReplyCheckFindingSchema,
  SubmissionArmedMarkerSchema,
  SubmissionOutcomeRecordSchema,
  SubmissionPreflightRecordSchema,
  type ApplicationRow,
  type FoundJob,
  type ReplyCheckOutcome,
  type ResumeLevel,
  type SubmissionOutcomeRecord,
  ownSendReportKey,
} from "@nestor/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { createApplicationStore } from "../../applications/application-store";
import {
  approveOriginalResumesForTests,
  createSendGuards,
  createSendRecordStore,
  createTrackerStore,
} from "../../job-store";
import { ensureSendRecords } from "./send-records";
import type { JobStore } from "../../shared/store";
import { openJobStore } from "../../open-job-store";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** 10:<minute> UTC on a day of December 2026. */
const at = (day: number, minute = 0) =>
  `2026-12-${String(day).padStart(2, "0")}T10:${String(minute).padStart(2, "0")}:00.000Z`;
const ms = (iso: string) => Date.parse(iso);
const sha = (letter: string) => letter.repeat(64);

const job = (n: number, overrides: Partial<FoundJob> = {}): FoundJob => ({
  title: `Platform Engineer ${n}`,
  company: `Replica ${n}`,
  location: "Remote",
  workModes: ["remote"],
  url: `https://board.example.test/jobs/${n}`,
  applyUrl: null,
  sourceId: "board",
  sourceLabel: "board.example.test/jobs",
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
  ...overrides,
});

async function onDisk() {
  const directory = await mkdtemp(path.join(tmpdir(), "nestor-send-records-"));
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
    file,
    directory,
    get store() {
      return store;
    },
    close() {
      store.close();
    },
    restart() {
      if (store.db.isOpen) store.close();
      store = openJobStore(file);
      return store;
    },
  };
}

function setFit(
  store: JobStore,
  id: number,
  score: number,
  scoredAt: string,
  stamp: { scorerVersion?: number; contextFingerprint?: string } = {},
) {
  store.setFit([
    {
      id,
      score,
      summary: `Scored ${score} for this role.`,
      short: `Fit ${score}`,
      reasons: [],
      gaps: [],
      scoredAt,
      ...stamp,
    },
  ]);
}

/** Queues one job and claims it, with the resume file its form carries. */
function prepare(
  db: { store: JobStore; directory: string },
  jobId: number,
  file: { sha256: string; level: ResumeLevel; name?: string },
): ApplicationRow {
  const applications = createApplicationStore(db.store);
  approveOriginalResumesForTests(db.store, [jobId]);
  applications.applyJobs({ selection: { ids: [jobId] } });
  const row = applications.claimNext()!;
  expect(row.jobId).toBe(jobId);
  attach(db, row, file);
  return row;
}

function attach(
  db: { store: JobStore; directory: string },
  row: Pick<ApplicationRow, "id" | "jobId" | "attempt">,
  file: { sha256: string; level: ResumeLevel; name?: string },
) {
  const fileName = file.name ?? `resume-${row.id}-${row.attempt}.pdf`;
  expect(
    createApplicationStore(db.store).setResumeArtifact(
      row.id,
      row.attempt,
      {
        id: `resume_${row.id}_${row.attempt}`,
        jobId: String(row.jobId),
        source:
          file.level === "original" ? "original_upload" : "tailored_export",
        sourceDocumentId: null,
        exportArtifactId: null,
        fileName,
        filePath: path.join(db.directory, fileName),
        sha256: file.sha256,
        approvedAt: null,
        level: file.level,
      },
      "profile-digest",
    ),
  ).toBe(true);
}

function receiptFor(
  row: Pick<ApplicationRow, "id" | "jobId" | "attempt">,
  options: {
    sentAt: string;
    key?: string;
    outcome?: SubmissionOutcomeRecord["outcome"];
    kind?: "employer_site_state" | "operator_confirmation";
    origin?: string;
  },
): SubmissionOutcomeRecord {
  const outcome = options.outcome ?? "submitted";
  const key = options.key ?? `send_${row.id}_${row.attempt}`;
  return SubmissionOutcomeRecordSchema.parse({
    id: `outcome_${key}_${outcome}`,
    preflightId: `pre_${key}`,
    idempotencyKey: key,
    authorityEnvelopeId: `application_${row.id}`,
    authorityRevision: 1,
    runId: `application_run_${row.id}`,
    jobId: String(row.jobId),
    resultId: `application_${row.id}_attempt_${row.attempt}`,
    applicationRecordId: `application_${row.id}`,
    outcome,
    attemptedAt: options.sentAt,
    verifiedAt: outcome === "outcome_uncertain" ? null : options.sentAt,
    evidence:
      outcome === "outcome_uncertain"
        ? []
        : [
            {
              id: `ev_${key}`,
              kind: options.kind ?? "employer_site_state",
              observedAt: options.sentAt,
              destination: {
                origin: options.origin ?? "https://jobs.example.test",
                safePath: "/apply",
              },
              artifactRefId: null,
              summary: "Application received.",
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

/** What Nestor writes before its own press: the preflight and the armed marker. */
function press(
  store: JobStore,
  receipt: SubmissionOutcomeRecord,
  file: string,
  origin = "https://jobs.example.test",
) {
  const lineage = {
    idempotencyKey: receipt.idempotencyKey,
    authorityEnvelopeId: receipt.authorityEnvelopeId,
    authorityRevision: 1,
    runId: receipt.runId,
    jobId: receipt.jobId,
    resultId: receipt.resultId,
    applicationRecordId: receipt.applicationRecordId,
  };
  const preflight = SubmissionPreflightRecordSchema.parse({
    ...lineage,
    id: receipt.preflightId,
    origin,
    formObservation: { id: "observation", revision: 1, digest: sha("0") },
    resumeSha256: file,
    answers: { revision: 1, digest: sha("1") },
    finalControl: { signature: sha("2"), ref: "submit" },
    remainingRunCapacityBefore: 1,
    createdAt: receipt.attemptedAt,
  });
  store
    .sql(
      "INSERT INTO send_preflights (id,idempotency_key,value) VALUES (?,?,?)",
    )
    .run(preflight.id, preflight.idempotencyKey, JSON.stringify(preflight));
  const marker = SubmissionArmedMarkerSchema.parse({
    ...lineage,
    id: `marker_${receipt.idempotencyKey}`,
    preflightId: receipt.preflightId,
    armedAt: receipt.attemptedAt,
  });
  store
    .sql(
      "INSERT INTO send_markers (id,idempotency_key,preflight_id,value) VALUES (?,?,?,?)",
    )
    .run(
      marker.id,
      marker.idempotencyKey,
      marker.preflightId,
      JSON.stringify(marker),
    );
}

/** The ledger rows of one send call, as the send guards keep them. */
function ledger(store: JobStore, receipt: SubmissionOutcomeRecord) {
  store
    .sql("INSERT INTO send_outcomes (id,job_id,value) VALUES (?,?,?)")
    .run(receipt.id, receipt.jobId, JSON.stringify(receipt));
  store
    .sql(
      "INSERT INTO send_keys (id,idempotency_key,preflight_id,value) VALUES (?,?,?,?)",
    )
    .run(
      `key_${receipt.idempotencyKey}`,
      receipt.idempotencyKey,
      receipt.preflightId,
      JSON.stringify({
        id: `key_${receipt.idempotencyKey}`,
        idempotencyKey: receipt.idempotencyKey,
        preflightId: receipt.preflightId,
        authorityEnvelopeId: receipt.authorityEnvelopeId,
        authorityRevision: 1,
        runId: receipt.runId,
        jobId: receipt.jobId,
        resultId: receipt.resultId,
        applicationRecordId: receipt.applicationRecordId,
        status:
          receipt.outcome === "outcome_uncertain"
            ? "outcome_uncertain"
            : "resolved",
        revision: 1,
        createdAt: receipt.attemptedAt,
        updatedAt: receipt.attemptedAt,
        armedAt: receipt.attemptedAt,
        outcomeId: receipt.id,
        outcome: receipt.outcome,
        revokedAt: null,
      }),
    );
}

/** Sends through the store's own send path, as Apply does. */
function send(
  store: JobStore,
  row: ApplicationRow,
  receipt: SubmissionOutcomeRecord,
) {
  const applications = createApplicationStore(store);
  expect(applications.beginSubmission(row.id, row.attempt)).toBe(true);
  expect(applications.recordSubmission(row.id, row.attempt, receipt)).toBe(
    true,
  );
}

/** Marks a row sent the way builds before send records left it: no record. */
function sentBefore(
  store: JobStore,
  row: Pick<ApplicationRow, "id">,
  sentAt: string,
  receipt?: SubmissionOutcomeRecord,
) {
  store
    .sql(
      `UPDATE applications SET state = 'submitted', submitted_at = ?,
        submission_outcome_id = ?, submission_outcome_json = ? WHERE id = ?`,
    )
    .run(
      ms(sentAt),
      receipt?.id ?? null,
      receipt ? JSON.stringify(receipt) : null,
      row.id,
    );
}

/** Every record there is, each application's sends in their own order. */
const records = (store: JobStore) =>
  store
    .sql("SELECT * FROM application_sends ORDER BY application_id, send_no")
    .all();

/** Every row of every table but the two of send records, as a digest per table. */
function everyOtherTable(database: DatabaseSync): Record<string, string> {
  const tables = database
    .prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite%'
        AND sql NOT LIKE 'CREATE VIRTUAL%'
        AND name NOT IN ('application_sends', 'application_standing_sends') ORDER BY name`,
    )
    .all() as { name: string }[];
  return Object.fromEntries(
    tables.map(({ name }) => {
      const rows = database
        .prepare(`SELECT * FROM "${name}"`)
        .all()
        .map((row) =>
          JSON.stringify(row, (_key, value: unknown) =>
            value instanceof Uint8Array
              ? Buffer.from(value).toString("base64")
              : value,
          ),
        )
        .sort();
      return [
        name,
        `${rows.length} rows ${createHash("sha256").update(rows.join("\n")).digest("hex")}`,
      ];
    }),
  );
}

const sent = (store: JobStore, jobId: number) =>
  createSendRecordStore(store).forJobs([jobId]).get(jobId);

/**
 * The person's "I sent it myself" report as the application service words
 * it: an id of its own each time it is made, on the page they reported, and
 * with the lineage of the row's last receipt when it has one.
 */
function ownReport(
  row: Pick<ApplicationRow, "id" | "jobId" | "attempt">,
  reportedAt: string,
  previous?: SubmissionOutcomeRecord,
): SubmissionOutcomeRecord {
  const key = ownSendReportKey(
    `application_${row.id}_attempt_${row.attempt}`,
    randomUUID(),
  );
  return SubmissionOutcomeRecordSchema.parse({
    id: key,
    preflightId: previous?.preflightId ?? key,
    idempotencyKey: previous?.idempotencyKey ?? key,
    authorityEnvelopeId: previous?.authorityEnvelopeId ?? key,
    authorityRevision: previous?.authorityRevision ?? 1,
    runId: `application_run_${row.id}`,
    jobId: String(row.jobId),
    resultId: `application_${row.id}_attempt_${row.attempt}`,
    applicationRecordId: `application_${row.id}`,
    outcome: "submitted",
    attemptedAt: previous?.attemptedAt ?? reportedAt,
    verifiedAt: reportedAt,
    evidence: [
      {
        id: key,
        kind: "operator_confirmation",
        observedAt: reportedAt,
        destination: {
          origin: "https://careers.example.test",
          safePath: "/apply",
        },
        artifactRefId: null,
        summary: "You reported that this application was sent.",
      },
    ],
    retry: { eligible: false, blockReason: "submission_confirmed" },
  });
}

it("records what was true as an application is sent", async () => {
  const db = await onDisk();
  const { added } = db.store.saveFoundJobs({
    searchId: null,
    jobs: [job(1, { postedAt: at(2) })],
  });
  setFit(db.store, added[0]!, 82, at(4), { scorerVersion: 29 });
  const row = prepare(db, added[0]!, {
    sha256: sha("a"),
    level: "tailored",
    name: "resume-tailored.pdf",
  });
  const receipt = receiptFor(row, { sentAt: at(5) });
  press(db.store, receipt, sha("a"));
  send(db.store, row, receipt);

  expect(sent(db.store, added[0]!)).toMatchObject({
    jobId: added[0],
    status: "applied",
    furthestStep: "applied",
    record: {
      applicationId: row.id,
      attempt: row.attempt,
      sentAt: at(5),
      capture: "send",
      sentBy: "app",
      company: "Replica 1",
      title: "Platform Engineer 1",
      listingUrl: "https://board.example.test/jobs/1",
      fit: {
        score: 82,
        short: "Fit 82",
        summary: "Scored 82 for this role.",
        scoredAt: at(4),
        scorerVersion: 29,
      },
      postedAt: at(2),
      postingAgeDays: 3,
      foundOn: "board.example.test/jobs",
      sentTo: "jobs.example.test",
      resume: {
        level: "tailored",
        fileName: "resume-tailored.pdf",
        sha256: sha("a"),
        basis: "send_ledger",
      },
    },
  });
});

it("keeps one record of the person's own send when a check confirms it later", async () => {
  const db = await onDisk();
  const { added } = db.store.saveFoundJobs({ searchId: null, jobs: [job(1)] });
  const applications = createApplicationStore(db.store);
  const row = prepare(db, added[0]!, {
    sha256: sha("a"),
    level: "tailored",
    name: "resume-tailored.pdf",
  });
  applications.finishPreparation({
    id: row.id,
    attempt: row.attempt,
    state: "failed",
    error: "The browser closed before the form could be sent.",
  });
  const report = ownReport(row, at(5));
  expect(applications.reportSendByPerson(row.id, report)).toBe(true);
  expect(sent(db.store, added[0]!)?.record).toMatchObject({ sentBy: "person" });

  // Reopened, then confirmed by a check: the ledger holds the same send call
  // under a new receipt, with the site's word in place of the person's.
  const checked = {
    ...report,
    id: `${report.id}_model_1`,
    verifiedAt: at(7),
    evidence: [
      { ...report.evidence[0]!, id: "site_1", kind: "employer_site_state" },
    ],
  };
  db.store
    .sql(
      "UPDATE applications SET submitted_at = ?, submission_outcome_id = ?, submission_outcome_json = ? WHERE id = ?",
    )
    .run(Date.parse(at(7)), checked.id, JSON.stringify(checked), row.id);
  ensureSendRecords(db.store);

  expect(records(db.store)).toHaveLength(1);
  expect(sent(db.store, added[0]!)?.record).toMatchObject({ sentBy: "person" });
});

it("names the rubric of a judgment saved without one only while its fit context is still in force", async () => {
  const db = await onDisk();
  const { added } = db.store.saveFoundJobs({
    searchId: null,
    jobs: [job(1), job(2)],
  });
  const [current, earlier] = added as [number, number];
  // The store holds the version beside the fingerprint of the context in force.
  db.store.syncFitContext("context-in-force", "scoring-inputs:28");
  setFit(db.store, current, 71, at(4), {
    contextFingerprint: "context-in-force",
  });
  setFit(db.store, earlier, 72, at(4), {
    contextFingerprint: "an-earlier-context",
  });
  for (const jobId of [current, earlier]) {
    const row = prepare(db, jobId, { sha256: sha("a"), level: "light" });
    const receipt = receiptFor(row, { sentAt: at(5) });
    press(db.store, receipt, sha("a"));
    send(db.store, row, receipt);
  }

  expect(sent(db.store, current)?.record.fit).toMatchObject({
    score: 71,
    scorerVersion: 28,
  });
  expect(sent(db.store, earlier)?.record.fit).toMatchObject({
    score: 72,
    scorerVersion: null,
  });
});

it("never changes a record once written, whatever happens to the job afterwards", async () => {
  const db = await onDisk();
  const { added } = db.store.saveFoundJobs({
    searchId: null,
    jobs: [job(1, { postedAt: at(2) })],
  });
  const jobId = added[0]!;
  setFit(db.store, jobId, 82, at(4));
  const row = prepare(db, jobId, { sha256: sha("a"), level: "tailored" });
  const receipt = receiptFor(row, { sentAt: at(5) });
  press(db.store, receipt, sha("a"));
  send(db.store, row, receipt);
  const written = records(db.store);
  expect(written).toHaveLength(1);

  // A rescore, a changed listing, a rewritten resume and tracker news.
  setFit(db.store, jobId, 12, at(9), { scorerVersion: 30 });
  db.store
    .sql(
      "UPDATE jobs SET title = 'Renamed role', company = 'Renamed', posted_at = ?, url = 'https://board.example.test/jobs/moved' WHERE id = ?",
    )
    .run(ms(at(8)), jobId);
  db.store
    .sql(
      `UPDATE application_details SET resume_artifact_json =
        json_set(resume_artifact_json, '$.sha256', ?, '$.level', 'aggressive', '$.fileName', 'rewritten.pdf')
       WHERE application_id = ?`,
    )
    .run(sha("f"), row.id);
  createTrackerStore(db.store).setStatus([jobId], "rejected");
  expect(ensureSendRecords(db.store)).toBe(0);
  expect(records(db.store)).toEqual(written);
  expect(sent(db.store, jobId)).toMatchObject({
    status: "rejected",
    record: {
      title: "Platform Engineer 1",
      fit: { score: 82 },
      postingAgeDays: 3,
      resume: { level: "tailored", sha256: sha("a") },
    },
  });

  // The table itself refuses a second write of any kind.
  expect(() =>
    db.store.sql("UPDATE application_sends SET fit_score = 12").run(),
  ).toThrow(/written once/u);
  expect(() => db.store.sql("DELETE FROM application_sends").run()).toThrow(
    /never deleted/u,
  );
  expect(written[0]).toMatchObject({ application_id: row.id, send_no: 1 });
  for (const verb of ["INSERT", "INSERT OR REPLACE", "INSERT OR IGNORE"])
    db.store
      .sql(
        `${verb} INTO application_sends
          (application_id, send_no, attempt, job_id, sent_at, recorded_at, capture, company, title, listing_url, found_on, fit_score)
         VALUES (?, 1, ?, ?, ?, ?, 'backfill', 'Other', 'Other', 'https://other.example.test', 'other', 1)`,
      )
      .run(row.id, row.attempt, jobId, ms(at(9)), ms(at(9)));
  expect(records(db.store)).toEqual(written);

  // A restart and the job's removal leave it too: it outlives its job.
  const store = db.restart();
  expect(records(store)).toEqual(written);
  store.sql("DELETE FROM jobs WHERE id = ?").run(jobId);
  expect(
    store.sql("SELECT 1 FROM applications WHERE id = ?").get(row.id),
  ).toBeUndefined();
  expect(records(store)).toEqual(written);
});

it("keeps one record when a send is confirmed again, and writes another for a later send", async () => {
  const db = await onDisk();
  const { added } = db.store.saveFoundJobs({ searchId: null, jobs: [job(1)] });
  const jobId = added[0]!;
  setFit(db.store, jobId, 70, at(4));
  const row = prepare(db, jobId, { sha256: sha("a"), level: "light" });
  const first = receiptFor(row, { sentAt: at(5) });
  press(db.store, first, sha("a"));
  ledger(db.store, first);
  send(db.store, row, first);
  const original = records(db.store);

  // The send is reopened for a check, the job rescored, the send confirmed again.
  const guards = createSendGuards(db.store);
  const revise = (
    previous: SubmissionOutcomeRecord,
    id: string,
    outcome: SubmissionOutcomeRecord["outcome"],
    minute: number,
  ) =>
    SubmissionOutcomeRecordSchema.parse({
      ...previous,
      id,
      outcome,
      verifiedAt: outcome === "outcome_uncertain" ? null : at(5, minute),
      evidence: [
        {
          id: `ev_${id}`,
          kind: "operator_confirmation",
          observedAt: at(5, minute),
          destination: {
            origin: "https://jobs.example.test",
            safePath: "/apply",
          },
          artifactRefId: null,
          summary: "Checked on the employer's site.",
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
  const resolve = async (
    previous: SubmissionOutcomeRecord,
    revision: number,
    outcome: SubmissionOutcomeRecord,
  ) =>
    expect(
      (
        await guards.resolveSubmissionOutcome({
          expectedOutcomeId: previous.id,
          expectedIdempotencyRevision: revision,
          outcome,
        })
      ).status,
    ).toBe("recorded");
  const reopened = revise(first, "reopened", "outcome_uncertain", 2);
  await resolve(first, 1, reopened);
  setFit(db.store, jobId, 15, at(5, 3));
  const again = revise(reopened, "confirmed_again", "submitted", 9);
  await resolve(reopened, 2, again);
  const applications = createApplicationStore(db.store);
  expect(applications.getApplication(row.id)?.state).toBe("submitted");
  expect(records(db.store)).toEqual(original);

  // The person then finds it was never sent. It is prepared and sent again.
  const reopenedAgain = revise(
    again,
    "reopened_again",
    "outcome_uncertain",
    20,
  );
  await resolve(again, 3, reopenedAgain);
  await resolve(
    reopenedAgain,
    4,
    revise(reopenedAgain, "not_sent", "not_submitted", 21),
  );
  expect(applications.getApplication(row.id)?.submittedAt).toBeNull();
  expect(createSendRecordStore(db.store).forJobs([jobId]).size).toBe(0);
  expect(applications.retryPreparation(row.id, row.attempt)).toBe(true);
  const second = applications.claimNext()!;
  expect(second).toMatchObject({ id: row.id, attempt: row.attempt + 1 });
  attach(db, second, { sha256: sha("b"), level: "aggressive" });
  const resent = receiptFor(second, { sentAt: at(7) });
  press(db.store, resent, sha("b"));
  send(db.store, second, resent);

  expect(records(db.store)).toHaveLength(2);
  expect(records(db.store)[0]).toEqual(original[0]);
  // The send that stands is the later one, with what was true then.
  expect(sent(db.store, jobId)?.record).toMatchObject({
    attempt: second.attempt,
    sentAt: at(7),
    fit: { score: 15 },
    resume: { level: "aggressive", sha256: sha("b") },
  });
  expect(createSendRecordStore(db.store).outcomes().total.sent).toBe(1);
});

it("records a send the person made themselves, from the form that was prepared", async () => {
  const db = await onDisk();
  const { added } = db.store.saveFoundJobs({ searchId: null, jobs: [job(1)] });
  const jobId = added[0]!;
  setFit(db.store, jobId, 64, at(4));
  const row = prepare(db, jobId, { sha256: sha("c"), level: "aggressive" });
  // Their own word that it went out: no press of Nestor's, so no preflight.
  expect(
    createApplicationStore(db.store).reportSendByPerson(
      row.id,
      ownReport(row, at(5)),
    ),
  ).toBe(true);

  expect(sent(db.store, jobId)?.record).toMatchObject({
    capture: "send",
    sentBy: "person",
    sentTo: "careers.example.test",
    fit: { score: 64 },
    resume: { level: "aggressive", sha256: sha("c"), basis: "prepared" },
  });
});

it("still sends when the record cannot be written, and writes it afterwards", async () => {
  const db = await onDisk();
  const { added } = db.store.saveFoundJobs({ searchId: null, jobs: [job(1)] });
  const jobId = added[0]!;
  setFit(db.store, jobId, 70, at(4));
  const row = prepare(db, jobId, { sha256: sha("a"), level: "light" });
  const receipt = receiptFor(row, { sentAt: at(5) });
  press(db.store, receipt, sha("a"));
  db.store.db.exec(
    `CREATE TRIGGER break_send_records BEFORE INSERT ON application_sends
     BEGIN SELECT RAISE(ABORT, 'disk trouble'); END`,
  );
  const reported = vi
    .spyOn(console, "error")
    .mockImplementation(() => undefined);
  send(db.store, row, receipt);
  expect(reported).toHaveBeenCalledOnce();
  expect(createApplicationStore(db.store).getApplication(row.id)).toMatchObject(
    {
      state: "submitted",
      submittedAt: at(5),
    },
  );
  expect(records(db.store)).toHaveLength(0);

  db.store.db.exec("DROP TRIGGER break_send_records");
  expect(ensureSendRecords(db.store)).toBe(1);
  expect(sent(db.store, jobId)?.record).toMatchObject({
    capture: "backfill",
    fit: { score: 70 },
    resume: { sha256: sha("a"), basis: "send_ledger" },
  });
});

it("gives an existing store's sends their records on upgrade, with only what is known of the moment each was sent", async () => {
  const db = await onDisk();
  const { added } = db.store.saveFoundJobs({
    searchId: null,
    jobs: [
      job(1, { postedAt: at(2) }),
      job(2),
      job(3, { postedAt: at(8) }),
      job(4),
      job(5),
      job(6),
    ],
  });
  const [known, rescored, replaced, byHand, datedEarlier, twoFiles] = added as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];

  // 1. Scored before it was sent and never since: everything is known.
  setFit(db.store, known, 81, at(4));
  const knownRow = prepare(db, known, { sha256: sha("a"), level: "tailored" });
  const knownReceipt = receiptFor(knownRow, { sentAt: at(5) });
  press(db.store, knownReceipt, sha("a"));
  ledger(db.store, knownReceipt);
  sentBefore(db.store, knownRow, at(5), knownReceipt);

  // 2. Scored only after it was sent: the score at the send is not known.
  const rescoredRow = prepare(db, rescored, {
    sha256: sha("b"),
    level: "light",
  });
  const rescoredReceipt = receiptFor(rescoredRow, { sentAt: at(5) });
  press(db.store, rescoredReceipt, sha("b"));
  sentBefore(db.store, rescoredRow, at(5), rescoredReceipt);
  setFit(db.store, rescored, 33, at(6));

  // 3. Rescored twice after it was sent, each re-score on record: the score
  // it had when sent is the one the first re-score replaced. Its listing was
  // reposted after the send, so its age then is not known.
  setFit(db.store, replaced, 77, at(4));
  const replacedRow = prepare(db, replaced, {
    sha256: sha("c"),
    level: "aggressive",
  });
  const replacedReceipt = receiptFor(replacedRow, { sentAt: at(5) });
  press(db.store, replacedReceipt, sha("c"));
  sentBefore(db.store, replacedRow, at(5), replacedReceipt);
  setFit(db.store, replaced, 40, at(6));
  setFit(db.store, replaced, 20, at(7));

  // 4. Sent by hand with no ledger entry, on a form prepared before.
  setFit(db.store, byHand, 58, at(4));
  const byHandRow = prepare(db, byHand, {
    sha256: sha("d"),
    level: "original",
  });
  db.store
    .sql(
      "UPDATE application_details SET review_json = ? WHERE application_id = ?",
    )
    .run(
      JSON.stringify({
        preparedAt: at(5),
        pageUrl: "https://careers.example.test/apply/4",
      }),
      byHandRow.id,
    );
  sentBefore(db.store, byHandRow, at(5, 30));

  // 5. Marked sent on a day before its form was prepared or the job scored.
  setFit(db.store, datedEarlier, 90, at(4));
  const earlierRow = prepare(db, datedEarlier, {
    sha256: sha("e"),
    level: "tailored",
  });
  db.store
    .sql(
      "UPDATE application_details SET review_json = ? WHERE application_id = ?",
    )
    .run(
      JSON.stringify({
        preparedAt: at(5),
        pageUrl: "https://careers.example.test/apply/5",
      }),
      earlierRow.id,
    );
  sentBefore(db.store, earlierRow, at(3));

  // 6. Two presses, neither confirmed, each with a different file.
  setFit(db.store, twoFiles, 66, at(4));
  const twoRow = prepare(db, twoFiles, { sha256: sha("9"), level: "light" });
  press(
    db.store,
    receiptFor(twoRow, {
      sentAt: at(5),
      key: "first_press",
      outcome: "outcome_uncertain",
    }),
    sha("7"),
  );
  press(
    db.store,
    receiptFor(twoRow, {
      sentAt: at(5, 1),
      key: "second_press",
      outcome: "outcome_uncertain",
    }),
    sha("8"),
  );
  sentBefore(db.store, twoRow, at(5, 2));

  // The file as a build without send records left it: opened before, so
  // every earlier upgrade step has run, and with no tables of send records.
  db.restart();
  db.close();
  const old = new DatabaseSync(db.file);
  old.exec(
    "DROP TABLE application_sends; DROP TABLE application_standing_sends",
  );
  const before = everyOtherTable(old);
  old.close();

  const store = db.restart();
  // Nothing else is added to, changed or lost.
  expect(everyOtherTable(store.db)).toEqual(before);
  const read = (jobId: number) => sent(store, jobId)!.record;

  expect(read(known)).toMatchObject({
    capture: "backfill",
    sentAt: at(5),
    sentBy: "app",
    fit: { score: 81, scoredAt: at(4), scorerVersion: null },
    postingAgeDays: 3,
    sentTo: "jobs.example.test",
    resume: { level: "tailored", sha256: sha("a"), basis: "send_ledger" },
  });
  // Today's score is not the score it had: unknown stays unknown.
  expect(read(rescored)).toMatchObject({
    fit: null,
    postedAt: null,
    postingAgeDays: null,
    resume: { level: "light", sha256: sha("b") },
  });
  expect(read(replaced)).toMatchObject({
    fit: { score: 77, scoredAt: at(4) },
    postedAt: null,
    postingAgeDays: null,
  });
  expect(read(byHand)).toMatchObject({
    sentBy: null,
    fit: { score: 58 },
    sentTo: "careers.example.test",
    resume: { level: "original", sha256: sha("d"), basis: "prepared" },
  });
  expect(read(datedEarlier)).toMatchObject({
    sentAt: at(3),
    fit: null,
    sentTo: null,
    resume: null,
  });
  expect(read(twoFiles)).toMatchObject({
    fit: { score: 66 },
    sentTo: "jobs.example.test",
    resume: null,
  });

  // A second start writes nothing more and changes nothing.
  const first = records(store);
  expect(first).toHaveLength(6);
  expect(records(db.restart())).toEqual(first);
});

it("counts the furthest step each application reached, however it ended", async () => {
  const db = await onDisk();
  const { added } = db.store.saveFoundJobs({
    searchId: null,
    jobs: [job(1, { postedAt: at(4) }), job(2, { postedAt: at(1) }), job(3)],
  });
  const [invited, quiet, unscored] = added as [number, number, number];
  setFit(db.store, invited, 84, at(4));
  setFit(db.store, quiet, 41, at(4));
  const rows = [
    prepare(db, invited, { sha256: sha("a"), level: "tailored" }),
    prepare(db, quiet, { sha256: sha("b"), level: "aggressive" }),
    prepare(db, unscored, { sha256: sha("c"), level: "aggressive" }),
  ];
  rows.forEach((row, index) => {
    const receipt = receiptFor(row, { sentAt: at(5, index) });
    press(db.store, receipt, sha("abc"[index]!));
    send(db.store, row, receipt);
  });
  const tracker = createTrackerStore(db.store);
  // Invited to interview, then turned down: only "Rejected" shows now.
  tracker.setStatus([invited], "interview");
  tracker.setStatus([invited], "rejected");
  tracker.setStatus([quiet], "no_reply");
  // An assessment logged on a rejected application moves no status at all.
  tracker.setStatus([unscored], "rejected");
  tracker.addEvent({
    jobId: unscored,
    kind: "assessment",
    title: "Take-home task",
  });

  const sends = createSendRecordStore(db.store);
  expect(sent(db.store, invited)).toMatchObject({
    status: "rejected",
    furthestStep: "interview",
  });
  expect(sent(db.store, unscored)).toMatchObject({
    status: "rejected",
    furthestStep: "assessment",
  });
  const outcomes = sends.outcomes();
  expect(outcomes.total).toEqual({
    sent: 3,
    invited: 2,
    furthest: { applied: 1, assessment: 1, interview: 1 },
    closed: { rejected: 2, no_reply: 1 },
  });
  expect(outcomes.known).toEqual({
    fitScore: 2,
    fitScorerVersion: 0,
    postingAge: 2,
    sentTo: 3,
    resumeLevel: 3,
  });
  expect(outcomes.invited).toEqual([
    expect.objectContaining({
      jobId: unscored,
      furthestStep: "assessment",
      status: "rejected",
      fitScore: null,
      resumeLevel: "aggressive",
    }),
    expect.objectContaining({
      jobId: invited,
      furthestStep: "interview",
      status: "rejected",
      fitScore: 84,
      fitReason: "Fit 84",
      postingAgeDays: 1,
      foundOn: "board.example.test/jobs",
      sentTo: "jobs.example.test",
      resumeLevel: "tailored",
    }),
  ]);
  expect(sends.outcomes({ by: "fit_score" }).groups).toEqual([
    {
      key: "80-89",
      sent: 1,
      invited: 1,
      furthest: { interview: 1 },
      closed: { rejected: 1 },
    },
    {
      key: "40-49",
      sent: 1,
      invited: 0,
      furthest: { applied: 1 },
      closed: { no_reply: 1 },
    },
    {
      key: "unknown",
      sent: 1,
      invited: 1,
      furthest: { assessment: 1 },
      closed: { rejected: 1 },
    },
  ]);
  expect(
    sends
      .outcomes({ by: "posting_age" })
      .groups?.map(({ key, sent: n }) => [key, n]),
  ).toEqual([
    ["0-1 days", 1],
    ["4-7 days", 1],
    ["unknown", 1],
  ]);
  expect(
    sends
      .outcomes({ by: "resume_level" })
      .groups?.map(({ key, sent: n, invited: i }) => [key, n, i]),
  ).toEqual([
    ["tailored", 1, 1],
    ["aggressive", 2, 1],
  ]);
  // Only what was sent in the window asked for.
  expect(sends.outcomes({ since: at(5, 1) }).total.sent).toBe(2);
  expect(sends.outcomes({ until: at(5, 1) }).total.sent).toBe(1);
});

it("treats a report taken back and made again as another send, with its own record and its own mailbox result", async () => {
  const db = await onDisk();
  const { added } = db.store.saveFoundJobs({ searchId: null, jobs: [job(1)] });
  const jobId = added[0]!;
  setFit(db.store, jobId, 64, at(4));
  const row = prepare(db, jobId, { sha256: sha("c"), level: "aggressive" });
  const applications = createApplicationStore(db.store);
  const tracker = createTrackerStore(db.store);
  const mailbox = () => tracker.eligibleApplicationsForReplyCheck([jobId]);
  const found = (
    check: ReturnType<typeof mailbox>,
    result: "receipt_observed" | "no_receipt_observed",
    checkedAt: string,
    receivedAt: string | null = null,
  ) =>
    tracker.recordMailboxReceipts({
      receipts: [{ jobId, result, receivedAt }],
      applications: check,
      now: ms(checkedAt),
    });

  // Apply left it unsent. On the 10th the person says they sent it themselves.
  expect(
    applications.stop(row.id, "You stopped Apply on this application."),
  ).toBe(true);
  expect(applications.reportSendByPerson(row.id, ownReport(row, at(10)))).toBe(
    true,
  );
  expect(sent(db.store, jobId)?.record).toMatchObject({
    sentAt: at(10),
    sentBy: "person",
    fit: { score: 64 },
  });
  // A mailbox check on the 11th finds no receipt for it. Another one starts.
  expect(mailbox()[0]?.mailboxReceipt).toBe("awaiting");
  found(mailbox(), "no_receipt_observed", at(11));
  expect(mailbox()[0]?.mailboxReceipt).toBe("no_receipt_observed");
  const stillRunning = mailbox();

  // They take the report back, the job is rescored, and on the 12th they
  // report it again.
  expect(applications.undoOwnSendReport(row.id)).toEqual({ undone: true });
  expect(sent(db.store, jobId)).toBeUndefined();
  setFit(db.store, jobId, 30, at(11));
  expect(applications.reportSendByPerson(row.id, ownReport(row, at(12)))).toBe(
    true,
  );

  // The send the application has is the one of the 12th, and so is its record.
  expect(applications.getApplication(row.id)?.submittedAt).toBe(at(12));
  expect(sent(db.store, jobId)?.record).toMatchObject({
    attempt: row.attempt,
    sentAt: at(12),
    capture: "send",
    sentBy: "person",
    fit: { score: 30 },
  });
  expect(createSendRecordStore(db.store).outcomes().total.sent).toBe(1);
  // The withdrawn send keeps its own record, as it was written.
  expect(records(db.store)).toMatchObject([
    { send_no: 1, sent_at: ms(at(10)), fit_score: 64 },
    { send_no: 2, sent_at: ms(at(12)), fit_score: 30 },
  ]);

  // The miss of the 11th was the withdrawn send's: this one is looked for.
  expect(mailbox()[0]?.mailboxReceipt).toBe("awaiting");
  expect(applications.getMailboxReceipt(row.id)).toBeUndefined();
  // The check that started under the withdrawn report ends now, with the
  // confirmation it found for that one. It is not this send's.
  expect(found(stillRunning, "receipt_observed", at(12, 5), at(10, 30))).toBe(
    0,
  );
  expect(mailbox()[0]?.mailboxReceipt).toBe("awaiting");
  expect(applications.getMailboxReceipt(row.id)).toBeUndefined();
  // What a check finds for the send it has now is that send's.
  expect(found(mailbox(), "receipt_observed", at(13), at(12, 30))).toBe(1);
  expect(applications.getMailboxReceipt(row.id)).toMatchObject({
    result: "receipt_observed",
    receivedAt: at(12, 30),
  });

  // The next start changes none of it.
  const written = records(db.store);
  const store = db.restart();
  expect(records(store)).toEqual(written);
  expect(sent(store, jobId)?.record.sentAt).toBe(at(12));
  expect(
    createTrackerStore(store).eligibleApplicationsForReplyCheck([jobId])[0]
      ?.mailboxReceipt,
  ).toBe("receipt_observed");
});

it("credits a send to the person when their report names a press of the app's that the site refused", async () => {
  const db = await onDisk();
  const { added } = db.store.saveFoundJobs({
    searchId: null,
    jobs: [job(1), job(2), job(3), job(4), job(5), job(6)],
  });
  const applications = createApplicationStore(db.store);
  const guards = createSendGuards(db.store);
  const ATS = "https://ats.example.test";

  /** The app's press on the ATS with the prepared file, as the ledger and the row hold it. */
  const pressed = (
    jobId: number,
    file: string,
    outcome: "not_submitted" | "outcome_uncertain",
  ) => {
    const row = prepare(db, jobId, { sha256: file, level: "tailored" });
    const receipt = receiptFor(row, { sentAt: at(5), outcome, origin: ATS });
    press(db.store, receipt, file, ATS);
    ledger(db.store, receipt);
    expect(applications.beginSubmission(row.id, row.attempt)).toBe(true);
    expect(
      applications.recordSubmission(row.id, row.attempt, receipt, null, {
        stopOnNotSubmitted: true,
      }),
    ).toBe(true);
    return { row, receipt };
  };

  const report = async (jobs: readonly number[]) => {
    const [own, settled, waiting] = jobs as [number, number, number];
    // The site refused the app's press. The person then applied on the
    // employer's own page and reported it: the service gives their report
    // the refused press's key.
    const refused = pressed(own, sha("a"), "not_submitted");
    expect(applications.getApplication(refused.row.id)?.state).toBe("stopped");
    expect(
      applications.reportSendByPerson(
        refused.row.id,
        ownReport(refused.row, at(6), refused.receipt),
      ),
    ).toBe(true);

    // The app could not tell what came of its press. The person checked and
    // said it went out, which the ledger records as that press's outcome.
    const unsure = pressed(settled, sha("b"), "outcome_uncertain");
    const confirmed = SubmissionOutcomeRecordSchema.parse({
      ...unsure.receipt,
      id: `outcome_${unsure.receipt.idempotencyKey}_person`,
      outcome: "submitted",
      verifiedAt: at(6),
      evidence: ownReport(unsure.row, at(6)).evidence,
      retry: { eligible: false, blockReason: "submission_confirmed" },
    });
    expect(
      (
        await guards.resolveSubmissionOutcome({
          expectedOutcomeId: unsure.receipt.id,
          expectedIdempotencyRevision: 1,
          outcome: confirmed,
        })
      ).status,
    ).toBe("recorded");
    expect(applications.reportSendByPerson(unsure.row.id, confirmed)).toBe(
      true,
    );

    // The same, where the ledger still holds the press as unconfirmed (it
    // waits on an emailed step): their word is on that press too.
    const open = pressed(waiting, sha("c"), "outcome_uncertain");
    expect(
      applications.reportSendByPerson(
        open.row.id,
        ownReport(open.row, at(6), open.receipt),
      ),
    ).toBe(true);
  };
  const expectRecords = (
    jobs: readonly number[],
    capture: "send" | "backfill",
  ) => {
    const [own, settled, waiting] = jobs as [number, number, number];
    // Their own send: not the refused press's page, and no file the ledger
    // bound to a press.
    expect(sent(db.store, own)?.record).toMatchObject({
      capture,
      sentAt: at(6),
      sentBy: "person",
      sentTo: "careers.example.test",
      resume: { sha256: sha("a"), basis: "prepared" },
    });
    // The app's press, confirmed on their word: still that press.
    expect(sent(db.store, settled)?.record).toMatchObject({
      capture,
      sentAt: at(5),
      sentBy: "app",
      sentTo: "ats.example.test",
      resume: { sha256: sha("b"), basis: "send_ledger" },
    });
    expect(sent(db.store, waiting)?.record).toMatchObject({
      capture,
      sentAt: at(6),
      sentBy: "app",
      sentTo: "ats.example.test",
      resume: { sha256: sha("c"), basis: "send_ledger" },
    });
  };

  await report(added.slice(0, 3));
  expectRecords(added.slice(0, 3), "send");

  // The same three where no record was written at the time, as for every
  // report made before records were kept: the next pass reads them alike.
  db.store.db.exec(
    `CREATE TRIGGER break_send_records BEFORE INSERT ON application_sends
     BEGIN SELECT RAISE(ABORT, 'disk trouble'); END`,
  );
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  await report(added.slice(3));
  db.store.db.exec("DROP TRIGGER break_send_records");
  expect(records(db.store)).toHaveLength(3);
  expect(ensureSendRecords(db.store)).toBe(3);
  expectRecords(added.slice(3), "backfill");
  expect(records(db.store)).toHaveLength(6);
});

it("counts an invitation recorded after the rejection it came before, for as long as that reply is kept", async () => {
  const db = await onDisk();
  const { added } = db.store.saveFoundJobs({ searchId: null, jobs: [job(1)] });
  const jobId = added[0]!;
  const row = prepare(db, jobId, { sha256: sha("a"), level: "tailored" });
  const receipt = receiptFor(row, { sentAt: at(5) });
  press(db.store, receipt, sha("a"));
  send(db.store, row, receipt);
  const tracker = createTrackerStore(db.store);
  const reply = (
    outcome: ReplyCheckOutcome,
    receivedAt: string,
    title: string,
    keepCurrentStatus = false,
  ) =>
    tracker.applyReplyFindings({
      findings: [
        ReplyCheckFindingSchema.parse({
          jobId,
          outcome,
          title,
          receivedAt,
          keepCurrentStatus,
          messageRef: { messageDate: receivedAt, subjectKey: title },
        }),
      ],
      now: ms(at(20)),
      timeZone: "UTC",
    });

  // The mailbox check records the rejection first.
  reply("rejected", at(9), "Your application");
  expect(sent(db.store, jobId)).toMatchObject({
    status: "rejected",
    furthestStep: "applied",
  });
  // Then it finds an earlier message inviting them to interview, with no
  // time set yet. The rejection stays the status.
  const invitation = reply("interview", at(7), "Invitation to interview", true);
  expect(invitation.addedEvents).toBe(1);
  expect(tracker.events(jobId).map((event) => event.kind)).not.toContain(
    "interview",
  );
  expect(sent(db.store, jobId)).toMatchObject({
    status: "rejected",
    furthestStep: "interview",
  });
  expect(createSendRecordStore(db.store).outcomes()).toMatchObject({
    total: {
      sent: 1,
      invited: 1,
      furthest: { interview: 1 },
      closed: { rejected: 1 },
    },
    invited: [{ jobId, furthestStep: "interview", status: "rejected" }],
  });

  // Once that reply is taken back, so is the step it showed.
  expect(tracker.undoChange(invitation.undoId!).changed).toBeGreaterThan(0);
  expect(sent(db.store, jobId)).toMatchObject({
    status: "rejected",
    furthestStep: "applied",
  });
});

it("ties the mailbox results an earlier build recorded to the sends they were for", async () => {
  const db = await onDisk();
  const { added } = db.store.saveFoundJobs({
    searchId: null,
    jobs: [job(1), job(2), job(3)],
  });
  const rows = added.map((jobId, index) => {
    const row = prepare(db, jobId, { sha256: sha("a"), level: "tailored" });
    const receipt = receiptFor(row, { sentAt: at(5, index) });
    press(db.store, receipt, sha("a"));
    send(db.store, row, receipt);
    return row;
  });
  const [seen, missed, sentAgain] = rows as [
    ApplicationRow,
    ApplicationRow,
    ApplicationRow,
  ];

  // The file as that build left it: results say which attempt, not which send.
  db.close();
  const old = new DatabaseSync(db.file);
  old.exec("ALTER TABLE application_mailbox_receipts DROP COLUMN send_no");
  const record = old.prepare(
    `INSERT INTO application_mailbox_receipts (application_id, attempt, result, received_at, checked_at)
     VALUES (?, ?, ?, ?, ?)`,
  );
  record.run(
    seen.id,
    seen.attempt,
    "receipt_observed",
    ms(at(5, 30)),
    ms(at(6)),
  );
  record.run(missed.id, missed.attempt, "no_receipt_observed", null, ms(at(6)));
  // One for an attempt the application has sent again since.
  record.run(
    sentAgain.id,
    sentAgain.attempt - 1,
    "receipt_observed",
    ms(at(1)),
    ms(at(2)),
  );
  old.close();

  const store = db.restart();
  const tracker = createTrackerStore(store);
  expect(
    added.map(
      (jobId) =>
        tracker.eligibleApplicationsForReplyCheck([jobId])[0]?.mailboxReceipt,
    ),
  ).toEqual(["receipt_observed", "no_receipt_observed", "awaiting"]);
  expect(
    createApplicationStore(store).getMailboxReceipt(seen.id),
  ).toMatchObject({ result: "receipt_observed", receivedAt: at(5, 30) });
  // Each result is kept; the one for no send the application has names none.
  expect(
    store
      .sql(
        "SELECT application_id, result, send_no FROM application_mailbox_receipts ORDER BY application_id",
      )
      .all(),
  ).toEqual([
    { application_id: seen.id, result: "receipt_observed", send_no: 1 },
    { application_id: missed.id, result: "no_receipt_observed", send_no: 1 },
    { application_id: sentAgain.id, result: "receipt_observed", send_no: 0 },
  ]);
});
