import {
  APPLICATION_NOT_SENT_BY_PERSON,
  ApplicationAuthorityEnvelopeSchema,
  ApprovedApplicationAnswerSnapshotSchema,
  SubmissionArmedMarkerSchema,
  SubmissionExecutionGrantSchema,
  SubmissionIdempotencyRecordSchema,
  SubmissionOutcomeRecordSchema,
  SubmissionPreflightRecordSchema,
} from "@nestor/contracts";

import { createApplicationAnswerSnapshotRepositoryMethods } from "../application-answer-snapshot-repository";
import type { ApplicationAnswerSnapshotRepository } from "../application-answer-snapshot-repository-types";
import {
  createApplicationAuthorityRepositoryMethods,
  type SendGuardReadScope,
} from "../application-authority-repository";
import type {
  ApplicationAuthorityRepository,
  SendGuardState,
} from "../application-authority-repository-types";
import {
  finalizeConfirmedSubmissionProjection,
  invalidateEmployerFits,
} from "./confirmed-submission-details";
import { isOwnApplicationAttemptLineage } from "./application-send-review";
import type { JobStore } from "./job-store";
import { confirmedSendTimestampMs } from "./sent-postings";

/**
 * What the send guards decide from: who may send what (authorities), each
 * send's preflight, grant, once-only key, armed marker and outcome, and the
 * saved answers a send was approved against. One row per record, its JSON in
 * `value`; the other columns are copies the unique indexes hold to. Rows are
 * never deleted, preflights, markers, outcomes and approved answers never
 * change, and the rest change only through the guards' own transitions.
 */
export const SEND_GUARDS_SCHEMA = `
CREATE TABLE IF NOT EXISTS send_authorities(id TEXT PRIMARY KEY,status TEXT NOT NULL,value TEXT NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS send_authorities_one_active ON send_authorities(status) WHERE status='active';
CREATE TABLE IF NOT EXISTS send_preflights(id TEXT PRIMARY KEY,idempotency_key TEXT NOT NULL UNIQUE,value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS send_grants(id TEXT PRIMARY KEY,preflight_id TEXT NOT NULL UNIQUE,idempotency_key TEXT NOT NULL UNIQUE,value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS send_keys(id TEXT PRIMARY KEY,idempotency_key TEXT NOT NULL UNIQUE,preflight_id TEXT NOT NULL UNIQUE,value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS send_markers(id TEXT PRIMARY KEY,idempotency_key TEXT NOT NULL UNIQUE,preflight_id TEXT NOT NULL UNIQUE,value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS send_outcomes(id TEXT PRIMARY KEY,job_id TEXT NOT NULL,value TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS send_outcomes_by_job ON send_outcomes(job_id,id);
CREATE TABLE IF NOT EXISTS answer_approvals(id TEXT PRIMARY KEY,profile_id TEXT NOT NULL,revision INTEGER NOT NULL,value TEXT NOT NULL,UNIQUE(profile_id,revision));
`;

type Collection = keyof SendGuardState;
type Row<K extends Collection> = NonNullable<SendGuardState[K]>[number];

interface Table<K extends Collection> {
  name: string;
  parse(value: unknown): Row<K>;
  /** The indexed copies, in the table's column order after `id`. */
  keys(value: Row<K>): (string | number)[];
  columns: readonly string[];
  /** Written once and never changed. */
  once?: true;
}

const table = <K extends Collection>(spec: Table<K>) => spec;

const TABLES: { [K in Collection]-?: Table<K> } = {
  applicationAuthorityEnvelopes: table({
    name: "send_authorities",
    parse: (value) => ApplicationAuthorityEnvelopeSchema.parse(value),
    keys: (value) => [value.status],
    columns: ["status"],
  }),
  submissionPreflights: table({
    name: "send_preflights",
    once: true,
    parse: (value) => SubmissionPreflightRecordSchema.parse(value),
    keys: (value) => [value.idempotencyKey],
    columns: ["idempotency_key"],
  }),
  submissionExecutionGrants: table({
    name: "send_grants",
    parse: (value) => SubmissionExecutionGrantSchema.parse(value),
    keys: (value) => [value.preflightId, value.idempotencyKey],
    columns: ["preflight_id", "idempotency_key"],
  }),
  submissionIdempotencyRecords: table({
    name: "send_keys",
    parse: (value) => SubmissionIdempotencyRecordSchema.parse(value),
    keys: (value) => [value.idempotencyKey, value.preflightId],
    columns: ["idempotency_key", "preflight_id"],
  }),
  submissionArmedMarkers: table({
    name: "send_markers",
    once: true,
    parse: (value) => SubmissionArmedMarkerSchema.parse(value),
    keys: (value) => [value.idempotencyKey, value.preflightId],
    columns: ["idempotency_key", "preflight_id"],
  }),
  submissionOutcomeRecords: table({
    name: "send_outcomes",
    once: true,
    parse: (value) => SubmissionOutcomeRecordSchema.parse(value),
    keys: (value) => [value.jobId],
    columns: ["job_id"],
  }),
  applicationAnswerSnapshots: table({
    name: "answer_approvals",
    once: true,
    parse: (value) => ApprovedApplicationAnswerSnapshotSchema.parse(value),
    keys: (value) => [value.profileId, value.revision],
    columns: ["profile_id", "revision"],
  }),
};

export type SendGuards = ApplicationAuthorityRepository &
  ApplicationAnswerSnapshotRepository;

/**
 * The send guards over the job store. Each collection is read when the
 * guard first asks for it, every row checked against its schema, so a
 * changed or damaged row stops the guard instead of passing it. A change
 * runs in one immediate transaction and writes only the rows it changed.
 */
export function createSendGuards(store: JobStore): SendGuards {
  const { sql } = store;

  function load<K extends Collection>(
    key: K,
    scope?: SendGuardReadScope,
  ): Map<string, string> {
    const spec = TABLES[key];
    let index: [column: string, value: string] | undefined;
    if (scope?.id !== undefined) index = ["id", scope.id];
    else if (
      scope?.idempotencyKey !== undefined &&
      spec.columns.includes("idempotency_key")
    )
      index = ["idempotency_key", scope.idempotencyKey];
    else if (
      scope?.preflightId !== undefined &&
      spec.columns.includes("preflight_id")
    )
      index = ["preflight_id", scope.preflightId];
    else if (scope?.jobId !== undefined && key === "submissionOutcomeRecords")
      index = ["job_id", scope.jobId];
    const order = key === "submissionOutcomeRecords" ? "rowid" : "id";
    const query = sql(
      `SELECT id,value FROM ${spec.name}${index ? ` WHERE ${index[0]} = ?` : ""} ORDER BY ${order}`,
    );
    const rows = (index ? query.all(index[1]) : query.all()).map((row) => {
      const value = spec.parse(JSON.parse(String(row.value)));
      if (value.id !== row.id)
        throw new Error("A send record's id does not match its row.");
      return [value.id, JSON.stringify(value)] as const;
    });
    return new Map(rows);
  }

  /** The state with each collection loaded on first use. */
  function lazyState(
    loaded: Map<Collection, Map<string, string>>,
    scope?: SendGuardReadScope,
  ) {
    const values = new Map<Collection, unknown[]>();
    const state = {} as SendGuardState;
    for (const key of Object.keys(TABLES) as Collection[]) {
      const read = () => {
        if (!values.has(key)) {
          const rows = load(key, scope);
          loaded.set(key, rows);
          values.set(
            key,
            [...rows.values()].map((value) => JSON.parse(value) as unknown),
          );
        }
        return values.get(key)!;
      };
      Object.defineProperty(state, key, {
        enumerable: true,
        get: read,
        set(next: unknown[]) {
          read();
          values.set(key, next);
        },
      });
    }
    return state;
  }

  function write(
    key: Collection,
    before: Map<string, string>,
    after: readonly { id: string }[],
  ): void {
    // Each table parses and keys only its own rows.
    const spec = TABLES[key] as unknown as Omit<
      Table<Collection>,
      "parse" | "keys"
    > & {
      parse(value: unknown): { id: string; status?: string };
      keys(value: { id: string }): (string | number)[];
    };
    const ids = new Set(after.map((value) => value.id));
    if (ids.size !== after.length)
      throw new Error("Two send records share an id.");
    for (const id of before.keys())
      if (!ids.has(id))
        throw new Error("Send records are kept; none may be removed.");
    const changed = after
      .filter((value) => before.get(value.id) !== JSON.stringify(value))
      .map((value) => spec.parse(value))
      .filter((value) => before.get(value.id) !== JSON.stringify(value));
    if (spec.once && changed.some((value) => before.has(value.id)))
      throw new Error("A send record written once may not change.");
    // The one active authority is a unique index: the row leaving that
    // status is written before the row taking it.
    changed.sort(
      (left, right) =>
        Number(left.status === "active") - Number(right.status === "active"),
    );
    const columns = ["id", ...spec.columns, "value"];
    const upsert = sql(
      `INSERT INTO ${spec.name}(${columns.join(",")}) VALUES(${columns.map(() => "?").join(",")})
      ON CONFLICT(id) DO UPDATE SET ${columns
        .slice(1)
        .map((column) => `${column}=excluded.${column}`)
        .join(",")}`,
    );
    for (const value of changed)
      upsert.run(value.id, ...spec.keys(value), JSON.stringify(value));
  }

  const stateStore = {
    read: (scope?: SendGuardReadScope) => lazyState(new Map(), scope),
    mutate<T>(operation: (state: SendGuardState) => T): T {
      return store.transaction(() => {
        const loaded = new Map<Collection, Map<string, string>>();
        const state = lazyState(loaded);
        const result = operation(state);
        for (const [key, before] of loaded)
          write(key, before, state[key] ?? []);
        return result;
      });
    },
  };
  return {
    ...createApplicationAuthorityRepositoryMethods(
      stateStore,
      (state, previous, outcome, updatedAt) => {
        // Verification may finish while the form is handed off, before the
        // agent returns. A confirmation settles that attempt even when a
        // sibling uncertain call is the one displayed on the application.
        // Use the job index, retaining exact text identity for legacy IDs.
        // A stop ends browser work, not a send already in flight. Only
        // settle a stopped row still pointing at the receipt being resolved.
        const candidate =
          sql(`SELECT id, job_id, attempt, state, submission_outcome_id,
            CASE WHEN json_valid(submission_outcome_json)
              THEN json_extract(submission_outcome_json, '$.id') END AS json_outcome_id
          FROM applications
          WHERE job_id = ? AND CAST(job_id AS TEXT) = ? AND 'application_' || id = ?
            AND (
              ((submission_outcome_id = ?
                OR (submission_outcome_id IS NULL AND json_valid(submission_outcome_json)
                  AND json_extract(submission_outcome_json, '$.id') = ?))
                AND (state IN ('submitted', 'uncertain', 'failed')
                  OR (state = 'stopped' AND submitted_at IS NULL AND ? = 'outcome_uncertain')))
              OR (state IN ('stopped', 'failed', 'uncertain') AND submitted_at IS NULL
                AND ? = 'submitted' AND ? = 'application_run_' || id)
              OR (state = 'needs_you' AND posting_closed = 0 AND submitted_at IS NULL
                AND ? = 'submitted' AND ? = 'application_run_' || id
                AND ? = 'application_' || id || '_attempt_' || attempt)
            )`).get(
            outcome.jobId,
            outcome.jobId,
            outcome.applicationRecordId,
            previous.id,
            previous.id,
            previous.outcome,
            outcome.outcome,
            outcome.runId,
            outcome.outcome,
            outcome.runId,
            outcome.resultId,
          ) as
            | {
                id: number;
                job_id: number;
                attempt: number;
                state: string;
                submission_outcome_id: string | null;
                json_outcome_id: string | null;
              }
            | undefined;
        const matchedByOutcomeId =
          candidate !== undefined &&
          (candidate.submission_outcome_id === previous.id ||
            (candidate.submission_outcome_id === null &&
              candidate.json_outcome_id === previous.id));
        const application =
          candidate &&
          (matchedByOutcomeId ||
            candidate.state === "needs_you" ||
            isOwnApplicationAttemptLineage(
              {
                id: candidate.id,
                jobId: candidate.job_id,
                attempt: candidate.attempt,
              },
              outcome,
            ))
            ? candidate
            : undefined;
        if (!application) {
          // An older key can be settled or undone while the application
          // retains a separate receipt. Refresh the projected list and badge.
          const historical = sql(`SELECT job_id FROM applications
            WHERE job_id=? AND 'application_' || id=? AND state IN ('stopped','failed','uncertain')`).get(
            outcome.jobId,
            outcome.applicationRecordId,
          );
          if (historical)
            store.notify({
              cause: "application",
              deliveryChanged: true,
              stages: ["shortlisted", "resume", "applied"],
              ids: [Number(historical.job_id)],
              searchId: null,
            });
          return;
        }
        const otherConfirmation = state.submissionIdempotencyRecords.find(
          (key) =>
            key.applicationRecordId === outcome.applicationRecordId &&
            key.jobId === outcome.jobId &&
            key.idempotencyKey !== outcome.idempotencyKey &&
            key.outcome === "submitted",
        );
        const receipt =
          outcome.outcome === "submitted" || !otherConfirmation
            ? outcome
            : (state.submissionOutcomeRecords.find(
                ({ id }) => id === otherConfirmation.outcomeId,
              ) ?? outcome);
        const operatorNotSent =
          receipt.outcome === "not_submitted" &&
          receipt.evidence.some(
            (entry) => entry.kind === "operator_confirmation",
          );
        const hasReceiptCheck = receipt.evidence.some(
          (entry) => entry.receiptCheck !== undefined,
        );
        const stateAfter =
          receipt.outcome === "submitted"
            ? "submitted"
            : application.state === "stopped" || operatorNotSent
              ? "stopped"
              : receipt.outcome === "outcome_uncertain"
                ? "uncertain"
                : "failed";
        const sameCallHistory =
          stateAfter === "submitted"
            ? state.submissionOutcomeRecords.filter(
                (record) =>
                  record.jobId === receipt.jobId &&
                  record.idempotencyKey === receipt.idempotencyKey,
              )
            : [];
        const confirmedMs =
          stateAfter === "submitted"
            ? confirmedSendTimestampMs(receipt, sameCallHistory)
            : Number.NaN;
        const submittedAtMs =
          stateAfter === "submitted"
            ? Number.isFinite(confirmedMs)
              ? confirmedMs
              : Date.parse(receipt.verifiedAt ?? receipt.attemptedAt)
            : null;
        const fallbackNotSentError =
          receipt.outcome === "not_submitted" &&
          (stateAfter === "failed" || stateAfter === "stopped")
            ? operatorNotSent
              ? APPLICATION_NOT_SENT_BY_PERSON
              : (receipt.evidence
                  .map((entry) => entry.summary.trim())
                  .find(Boolean) ??
                receipt.browserAction?.detail?.trim() ??
                null)
            : null;
        const replaceError =
          operatorNotSent ||
          (receipt.outcome === "not_submitted" && hasReceiptCheck);
        sql(`UPDATE applications SET state = ?, submitted_at = ?, updated_at = ?,
          disposition = CASE WHEN state = 'needs_you' OR ? THEN NULL ELSE disposition END,
          error = CASE
            WHEN state = 'needs_you' OR ? THEN NULL
            WHEN ? IS NOT NULL AND (? = 1 OR error IS NULL OR trim(error) = '') THEN ?
            ELSE error
          END,
          posting_closed = CASE WHEN ? THEN 0 ELSE posting_closed END,
          submission_outcome_id = ?, submission_outcome_json = ? WHERE id = ?`).run(
          stateAfter,
          submittedAtMs,
          Date.parse(updatedAt),
          Number(stateAfter === "submitted" || operatorNotSent),
          Number(stateAfter === "submitted"),
          fallbackNotSentError,
          Number(replaceError),
          fallbackNotSentError,
          Number(stateAfter === "submitted"),
          receipt.id,
          JSON.stringify(receipt),
          application.id,
        );
        if (hasReceiptCheck) {
          sql(
            "DELETE FROM application_receipt_checks WHERE application_id = ? AND attempt = ?",
          ).run(application.id, application.attempt);
        }
        if (stateAfter === "submitted") {
          finalizeConfirmedSubmissionProjection({
            store,
            jobId: application.job_id,
            applicationId: application.id,
            fallbackAttempt: application.attempt,
            receipt,
            submittedAtMs: submittedAtMs ?? Date.parse(updatedAt),
          });
        }
        const jobRow = sql("SELECT company FROM jobs WHERE id = ?").get(
          application.job_id,
        ) as { company: string } | undefined;
        if (jobRow?.company) {
          invalidateEmployerFits(store, jobRow.company, application.id);
        }
        store.notify({
          cause: "application",
          deliveryChanged: true,
          stages: ["shortlisted", "resume", "applied"],
          ids: [application.job_id],
          searchId: null,
        });
      },
      (previous) =>
        Boolean(
          sql(`SELECT 1 FROM applications
            WHERE job_id = ? AND CAST(job_id AS TEXT) = ? AND 'application_' || id = ?
              AND (submission_outcome_id = ?
                OR (submission_outcome_id IS NULL AND json_valid(submission_outcome_json)
                  AND json_extract(submission_outcome_json, '$.id') = ?))`).get(
            previous.jobId,
            previous.jobId,
            previous.applicationRecordId,
            previous.id,
            previous.id,
          ),
        ),
    ),
    ...createApplicationAnswerSnapshotRepositoryMethods(stateStore),
  };
}
