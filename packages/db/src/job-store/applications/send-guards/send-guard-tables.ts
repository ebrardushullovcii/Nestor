import {
  ApplicationAuthorityEnvelopeSchema,
  ApprovedApplicationAnswerSnapshotSchema,
  SubmissionArmedMarkerSchema,
  SubmissionExecutionGrantSchema,
  SubmissionIdempotencyRecordSchema,
  SubmissionOutcomeRecordSchema,
  SubmissionPreflightRecordSchema,
  submissionExecutionGrantStatusValues,
  submissionIdempotencyStatusValues,
} from "@nestor/contracts";
import type { SendGuardState } from "../../../application-authority-repository-types";

// SQLite extracts the first occurrence of a key, JSON.parse the last.
// Removing all scope keys a second time changes the JSON only if a key
// occurred twice, including escaped names. Nested fields are untouched.
const scopePaths =
  "'$.id','$.status','$.idempotencyKey','$.preflightId','$.jobId'";

function duplicateScope(value: string) {
  return `CASE WHEN json_valid(${value}) THEN
    json_remove(${value},${scopePaths}) <> json_remove(${value},${scopePaths},${scopePaths})
    END`;
}

// Keep unscopable rows in a small exception index, including rows already
// present on upgrade. CASE keeps index creation safe on damaged databases.
function malformedStatus(statuses: readonly string[]) {
  return `CASE WHEN json_valid(value) THEN json_extract(value, '$.status') IN ('${statuses.join("','")}') END IS NOT 1`;
}

const malformedScope: Partial<Record<Collection, string>> = {
  submissionExecutionGrants: malformedStatus(
    submissionExecutionGrantStatusValues,
  ),
  submissionIdempotencyRecords: malformedStatus(
    submissionIdempotencyStatusValues,
  ),
  submissionOutcomeRecords:
    "CASE WHEN json_valid(value) THEN json_type(value, '$.idempotencyKey') = 'text' AND length(trim(json_extract(value, '$.idempotencyKey'))) > 0 END IS NOT 1",
};

export function scopeException(key: Collection) {
  const malformed = malformedScope[key];
  const duplicate = duplicateScope("value");
  return malformed ? `(${malformed} OR ${duplicate})` : duplicate;
}

function scopeSchema(table: string, key: Collection) {
  return `
DROP INDEX IF EXISTS ${table}_malformed;
CREATE INDEX IF NOT EXISTS ${table}_malformed_v2 ON ${table}(id) WHERE ${scopeException(key)};
CREATE TRIGGER IF NOT EXISTS ${table}_scope_insert BEFORE INSERT ON ${table}
  WHEN ${duplicateScope("NEW.value")}
  BEGIN SELECT RAISE(ABORT, 'Duplicate send scope key'); END;
CREATE TRIGGER IF NOT EXISTS ${table}_scope_update BEFORE UPDATE OF value ON ${table}
  WHEN ${duplicateScope("NEW.value")}
  BEGIN SELECT RAISE(ABORT, 'Duplicate send scope key'); END;
`;
}

/**
 * What the send guards decide from: who may send what (authorities), each
 * send's preflight, grant, once-only key, armed marker and outcome, and the
 * saved answers a send was approved against. One row per record, its JSON in
 * `value`; the other columns are copies the unique indexes hold to. Rows are
 * never deleted, preflights, markers, outcomes and approved answers never
 * change, and the rest change only through the guards' own transitions.
 */
const SEND_GUARD_TABLES = `
CREATE TABLE IF NOT EXISTS send_authorities(id TEXT PRIMARY KEY,status TEXT NOT NULL,value TEXT NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS send_authorities_one_active ON send_authorities(status) WHERE status='active';
CREATE TABLE IF NOT EXISTS send_preflights(id TEXT PRIMARY KEY,idempotency_key TEXT NOT NULL UNIQUE,value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS send_grants(id TEXT PRIMARY KEY,preflight_id TEXT NOT NULL UNIQUE,idempotency_key TEXT NOT NULL UNIQUE,value TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS send_grants_active ON send_grants(id) WHERE json_valid(value) AND json_extract(value, '$.status') = 'active';
CREATE TABLE IF NOT EXISTS send_keys(id TEXT PRIMARY KEY,idempotency_key TEXT NOT NULL UNIQUE,preflight_id TEXT NOT NULL UNIQUE,value TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS send_keys_armed ON send_keys(id) WHERE json_valid(value) AND json_extract(value, '$.status') = 'armed';
CREATE TABLE IF NOT EXISTS send_markers(id TEXT PRIMARY KEY,idempotency_key TEXT NOT NULL UNIQUE,preflight_id TEXT NOT NULL UNIQUE,value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS send_outcomes(id TEXT PRIMARY KEY,job_id TEXT NOT NULL,value TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS send_outcomes_by_job ON send_outcomes(job_id,id);
CREATE INDEX IF NOT EXISTS send_outcomes_by_idem ON send_outcomes(CASE WHEN json_valid(value) THEN json_extract(value, '$.idempotencyKey') END) WHERE json_valid(value);
CREATE TABLE IF NOT EXISTS answer_approvals(id TEXT PRIMARY KEY,profile_id TEXT NOT NULL,revision INTEGER NOT NULL,value TEXT NOT NULL,UNIQUE(profile_id,revision));
`;

export type Collection = keyof SendGuardState;

export type Row<K extends Collection> = NonNullable<SendGuardState[K]>[number];

export interface Table<K extends Collection> {
  name: string;
  parse(value: unknown): Row<K>;
  /** The indexed copies, in the table's column order after `id`. */
  keys(value: Row<K>): (string | number)[];
  columns: readonly string[];
  /** Written once and never changed. */
  once?: true;
}

const table = <K extends Collection>(spec: Table<K>) => spec;

export const TABLES: { [K in Collection]-?: Table<K> } = {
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

export const SEND_GUARDS_SCHEMA =
  SEND_GUARD_TABLES +
  (Object.keys(TABLES) as Collection[])
    .map((key) => scopeSchema(TABLES[key].name, key))
    .join("");
