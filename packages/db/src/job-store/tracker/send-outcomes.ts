import { DAY_MS } from "../shared/day";
import {
  APPLICATION_INVITE_STEPS,
  ApplicationOutcomesInputSchema,
  TRACKER_STATUS_LABEL,
  applicationProgressStepValues,
  resumeLevelValues,
  type ApplicationOutcomeDimension,
  type ApplicationOutcomeGroup,
  type ApplicationOutcomeTally,
  type ApplicationOutcomes,
  type ApplicationOutcomesInput,
  type ApplicationProgressStep,
  type ApplicationSendRecord,
  type ResumeLevel,
  type SentApplication,
  type TrackerStatus,
} from "@nestor/contracts";
import type { SQLInputValue } from "node:sqlite";
import { STANDING_SEND_OF_ROW } from "../sends/ledger/send-identity";
import { ensureSendRecords } from "../sends/records/send-records";
import { OUTCOME_TARGET_STATUS } from "./replies/finding-status";
import type { JobStore } from "../shared/store";
import { toIso } from "../shared/to-iso";

const UNKNOWN = "unknown";

type RecordRow = {
  application_id: number;
  attempt: number;
  sent_at: number;
  recorded_at: number;
  capture: ApplicationSendRecord["capture"];
  sent_by: ApplicationSendRecord["sentBy"];
  company: string;
  title: string;
  listing_url: string;
  fit_score: number | null;
  fit_short: string | null;
  fit_summary: string | null;
  fit_scored_at: number | null;
  fit_scorer_version: number | null;
  posted_at: number | null;
  found_on: string;
  sent_to: string | null;
  resume_level: ResumeLevel | null;
  resume_file_name: string | null;
  resume_sha256: string | null;
  resume_basis: "send_ledger" | "prepared" | null;
  current_job_id: number;
  status: TrackerStatus;
};

/**
 * The record of the send each sent application has now. A send it no longer
 * has (a report the person took back, an attempt that was sent again) keeps
 * its record in the table and stays out of these reads.
 */
const STANDING_SENDS = `SELECT r.*, a.job_id AS current_job_id, t.status
  FROM applications a
  JOIN application_standing_sends p ON ${STANDING_SEND_OF_ROW}
  JOIN application_sends r
    ON r.application_id = p.application_id AND r.send_no = p.send_no
  JOIN tracker t ON t.job_id = a.job_id
  WHERE a.submitted_at IS NOT NULL`;

const STEP_RANK = new Map(
  applicationProgressStepValues.map((step, rank) => [step, rank]),
);
/** A status entry's title is its status's label as the tracker wrote it. */
const STEP_OF_LABEL = new Map(
  applicationProgressStepValues.map((step) => [
    TRACKER_STATUS_LABEL[step],
    step,
  ]),
);
/** What a reply said, as the reply check recorded it, is a step reached. */
const STEP_OF_REPLY = new Map(
  Object.entries(OUTCOME_TARGET_STATUS).flatMap(([outcome, status]) => {
    const step = applicationProgressStepValues.find(
      (value) => value === status,
    );
    return step ? [[outcome, step] as const] : [];
  }),
);

function further(
  current: ApplicationProgressStep,
  candidate: ApplicationProgressStep | undefined,
): ApplicationProgressStep {
  return candidate && STEP_RANK.get(candidate)! > STEP_RANK.get(current)!
    ? candidate
    : current;
}

function toRecord(row: RecordRow): ApplicationSendRecord {
  return {
    applicationId: row.application_id,
    attempt: row.attempt,
    sentAt: toIso(row.sent_at),
    recordedAt: toIso(row.recorded_at),
    capture: row.capture,
    sentBy: row.sent_by,
    company: row.company,
    title: row.title,
    listingUrl: row.listing_url,
    fit:
      row.fit_score === null || row.fit_scored_at === null
        ? null
        : {
            score: row.fit_score,
            short: row.fit_short,
            summary: row.fit_summary,
            scoredAt: toIso(row.fit_scored_at),
            scorerVersion: row.fit_scorer_version,
          },
    postedAt: row.posted_at === null ? null : toIso(row.posted_at),
    postingAgeDays:
      row.posted_at === null
        ? null
        : Math.floor((row.sent_at - row.posted_at) / DAY_MS),
    foundOn: row.found_on,
    sentTo: row.sent_to,
    resume:
      row.resume_sha256 === null || row.resume_basis === null
        ? null
        : {
            level: row.resume_level,
            fileName: row.resume_file_name,
            sha256: row.resume_sha256,
            basis: row.resume_basis,
          },
  };
}

function tally(rows: readonly SentApplication[]): ApplicationOutcomeTally {
  const furthest: ApplicationOutcomeTally["furthest"] = {};
  for (const step of applicationProgressStepValues) {
    const n = rows.filter((row) => row.furthestStep === step).length;
    if (n) furthest[step] = n;
  }
  const closed: ApplicationOutcomeTally["closed"] = {};
  for (const status of ["rejected", "withdrawn", "no_reply"] as const) {
    const n = rows.filter((row) => row.status === status).length;
    if (n) closed[status] = n;
  }
  return {
    sent: rows.length,
    invited: rows.filter((row) =>
      APPLICATION_INVITE_STEPS.includes(row.furthestStep),
    ).length,
    furthest,
    closed,
  };
}

const POSTING_AGE_BUCKETS: readonly [upTo: number, key: string][] = [
  [1, "0-1 days"],
  [3, "2-3 days"],
  [7, "4-7 days"],
  [14, "8-14 days"],
  [30, "15-30 days"],
  [Infinity, "31+ days"],
];

/** A row's group under one fact, and where that group sorts; null is unknown. */
function groupOf(
  by: ApplicationOutcomeDimension,
  { record }: SentApplication,
): { key: string; order: number } | null {
  switch (by) {
    case "fit_score": {
      if (!record.fit) return null;
      const low = Math.min(90, Math.floor(record.fit.score / 10) * 10);
      return { key: `${low}-${low === 90 ? 100 : low + 9}`, order: -low };
    }
    case "posting_age": {
      if (record.postingAgeDays === null) return null;
      const days = record.postingAgeDays;
      const order = POSTING_AGE_BUCKETS.findIndex(([upTo]) => days <= upTo);
      return { key: POSTING_AGE_BUCKETS[order]![1], order };
    }
    case "found_on":
      return { key: record.foundOn, order: 0 };
    case "sent_to":
      return record.sentTo ? { key: record.sentTo, order: 0 } : null;
    case "resume_level": {
      const level = record.resume?.level;
      return level
        ? { key: level, order: resumeLevelValues.indexOf(level) }
        : null;
    }
  }
}

function groupBy(
  by: ApplicationOutcomeDimension,
  rows: readonly SentApplication[],
): ApplicationOutcomeGroup[] {
  const groups = new Map<string, { order: number; rows: SentApplication[] }>();
  for (const row of rows) {
    const group = groupOf(by, row) ?? { key: UNKNOWN, order: Infinity };
    const members = groups.get(group.key);
    if (members) members.rows.push(row);
    else groups.set(group.key, { order: group.order, rows: [row] });
  }
  return [...groups]
    .sort(
      ([keyA, a], [keyB, b]) =>
        a.order - b.order ||
        // Sites have no order of their own: the most used come first.
        b.rows.length - a.rows.length ||
        keyA.localeCompare(keyB),
    )
    .map(([key, group]) => ({ key, ...tally(group.rows) }));
}

/**
 * Sent applications with what was true when each was sent and how each has
 * gone since. Read-only over the records: the tracker's own history says how
 * far each got.
 */
export function createSendRecordStore(store: JobStore) {
  const { sql } = store;

  const read = (
    where: string,
    params: readonly SQLInputValue[],
  ): SentApplication[] => {
    // A send recorded by a path that bypassed the send projection gets its
    // record before anything reads the set.
    ensureSendRecords(store);
    const rows = sql(
      `${STANDING_SENDS}${where} ORDER BY r.sent_at, r.application_id`,
    ).all(...params) as RecordRow[];
    const furthest = new Map<number, ApplicationProgressStep>();
    const reached = (
      jobId: number,
      step: ApplicationProgressStep | undefined,
    ) => furthest.set(jobId, further(furthest.get(jobId) ?? "applied", step));
    const jobIds = JSON.stringify(rows.map((row) => row.current_job_id));
    // Every status it held, and every interview or assessment still on its
    // timeline: a rejection that came later hides neither.
    for (const event of sql(`SELECT job_id, kind, title FROM tracker_events
      WHERE kind IN ('status', 'interview', 'assessment')
        AND job_id IN (SELECT value FROM json_each(?))`).all(jobIds) as {
      job_id: number;
      kind: "status" | "interview" | "assessment";
      title: string;
    }[]) {
      reached(
        event.job_id,
        event.kind === "status" ? STEP_OF_LABEL.get(event.title) : event.kind,
      );
    }
    // What each reply still on its timeline said. One found after a later
    // status was already set (an invitation that turns up once the rejection
    // is recorded) is kept without a status entry, so only this says it.
    for (const reply of sql(`SELECT e.job_id, d.kind FROM tracker_reply_dedupe d
      JOIN tracker_events e ON e.id = d.event_id
      WHERE e.job_id IN (SELECT value FROM json_each(?))`).all(jobIds) as {
      job_id: number;
      kind: string;
    }[]) {
      reached(reply.job_id, STEP_OF_REPLY.get(reply.kind));
    }
    return rows.map((row) => ({
      jobId: row.current_job_id,
      status: row.status,
      furthestStep: further(
        furthest.get(row.current_job_id) ?? "applied",
        applicationProgressStepValues.find((step) => step === row.status),
      ),
      record: toRecord(row),
    }));
  };

  return {
    /** The sent applications among these jobs, by job. */
    forJobs(jobIds: readonly number[]): Map<number, SentApplication> {
      if (!jobIds.length) return new Map();
      return new Map(
        read(" AND a.job_id IN (SELECT value FROM json_each(?))", [
          JSON.stringify(jobIds),
        ]).map((sent) => [sent.jobId, sent]),
      );
    },

    outcomes(input: ApplicationOutcomesInput = {}): ApplicationOutcomes {
      const { by, since, until } = ApplicationOutcomesInputSchema.parse(input);
      const clauses: string[] = [];
      const params: number[] = [];
      if (since) {
        clauses.push(" AND r.sent_at >= ?");
        params.push(Date.parse(since));
      }
      if (until) {
        clauses.push(" AND r.sent_at < ?");
        params.push(Date.parse(until));
      }
      const rows = read(clauses.join(""), params);
      const count = (known: (record: ApplicationSendRecord) => boolean) =>
        rows.filter(({ record }) => known(record)).length;
      return {
        total: tally(rows),
        known: {
          fitScore: count((record) => record.fit !== null),
          fitScorerVersion: count(
            (record) =>
              record.fit !== null && record.fit.scorerVersion !== null,
          ),
          postingAge: count((record) => record.postingAgeDays !== null),
          sentTo: count((record) => record.sentTo !== null),
          resumeLevel: count((record) => Boolean(record.resume?.level)),
        },
        ...(by
          ? { by, groups: groupBy(by, rows) }
          : {
              invited: rows
                .filter((row) =>
                  APPLICATION_INVITE_STEPS.includes(row.furthestStep),
                )
                .reverse()
                .map(({ jobId, status, furthestStep, record }) => ({
                  jobId,
                  company: record.company,
                  title: record.title,
                  furthestStep,
                  status,
                  sentAt: record.sentAt,
                  fitScore: record.fit?.score ?? null,
                  fitReason: record.fit?.short ?? record.fit?.summary ?? null,
                  postingAgeDays: record.postingAgeDays,
                  foundOn: record.foundOn,
                  sentTo: record.sentTo,
                  resumeLevel: record.resume?.level ?? null,
                })),
            }),
      };
    },
  };
}
