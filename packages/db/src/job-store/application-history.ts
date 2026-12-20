import {
  SubmissionOutcomeRecordSchema,
  type ApplicationReviewAnswer,
  type CandidateApplicationHistory,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";
import {
  isOpaqueUrlSecretValue,
  sanitizeRecordedUrl,
  traceSafe,
} from "@nestor/core/run-trace";
import { isOwnApplicationAttemptLineage } from "./application-send-review";
import { effectiveLedgerOutcomes } from "./sent-postings";
import { extractRecordedApplicationUrls } from "./found-jobs";
import type { JobStore } from "./job-store";
import type { Statements } from "./statements";

type RecordedUrls = { revision: number; urls: string[] };
const caches = new WeakMap<
  Statements,
  { dataVersion: number; entries: Map<number, RecordedUrls> }
>();

function trackJournals(table: string, key: string, columns: string) {
  const mark = (row: string) => `
    INSERT INTO history_journals(id,revision) VALUES (${row}.${key}, total_changes()+1)
    ON CONFLICT(id) DO UPDATE SET revision=excluded.revision;`;
  return `
    CREATE TEMP TRIGGER IF NOT EXISTS history_${table}_insert AFTER INSERT ON main.${table}
    BEGIN ${mark("NEW")} END;
    CREATE TEMP TRIGGER IF NOT EXISTS history_${table}_delete AFTER DELETE ON main.${table}
    BEGIN ${mark("OLD")} END;
    CREATE TEMP TRIGGER IF NOT EXISTS history_${table}_update
    AFTER UPDATE OF ${key}, rowid, _rowid_, oid, ${columns} ON main.${table}
    BEGIN ${mark("OLD")} ${mark("NEW")} END;`;
}

/**
 * Both Apply and Fit need the form URLs, not every execution and review body.
 * Keep only sanitized URLs. A TEMP stamp rolls back with its journal, while
 * total_changes keeps advancing so abandoned stamps cannot be reused.
 */
export function applicationHistoryUrls({ db, sql }: JobStore) {
  const { dataVersion, installed } = sql(`SELECT data_version AS dataVersion,
    EXISTS(SELECT 1 FROM sqlite_temp_master WHERE type='trigger'
      AND name='history_application_details_insert') AS installed FROM pragma_data_version`).get()!;
  let cache = caches.get(sql);
  // Reset drops the tables and their TEMP triggers. Other connections bypass
  // these triggers, so their commits invalidate the entire local projection.
  if (!installed) {
    db.exec(`
      CREATE TEMP TABLE IF NOT EXISTS history_journals(id INTEGER PRIMARY KEY, revision INTEGER NOT NULL);
      DELETE FROM temp.history_journals;
      ${trackJournals("applications", "id", "submission_outcome_json")}
      ${trackJournals("application_details", "application_id", "execution_json, review_json")}`);
  }
  if (!installed || !cache || cache.dataVersion !== dataVersion) {
    cache = { dataVersion: Number(dataVersion), entries: new Map() };
    caches.set(sql, cache);
  }
  const { entries } = cache;
  const details =
    sql(`SELECT execution_json, review_json FROM application_details
    WHERE application_id = ?`);
  type HistoryUrlRow = {
    id: number;
    journal_revision: number;
    submission_outcome_json: string | null;
  };
  const lookup = (row: HistoryUrlRow) => {
    const existing = entries.get(row.id);
    if (existing?.revision === row.journal_revision) return existing.urls;
    const work = details.get(row.id) as
      | { execution_json: string | null; review_json: string | null }
      | undefined;
    const urls = extractRecordedApplicationUrls({
      executionJson: work?.execution_json,
      reviewJson: work?.review_json,
      outcomeJson: row.submission_outcome_json,
    });
    entries.set(row.id, { revision: row.journal_revision, urls });
    return urls;
  };
  lookup.prefetch = (rows: readonly HistoryUrlRow[]) => {
    const missingById = new Map<number, HistoryUrlRow>();
    for (const row of rows) {
      const existing = entries.get(row.id);
      if (existing?.revision === row.journal_revision) continue;
      if (!missingById.has(row.id)) missingById.set(row.id, row);
    }
    if (missingById.size === 0) return;
    const workById = new Map<
      number,
      { execution_json: string | null; review_json: string | null }
    >();
    const fetched = sql(
      `SELECT application_id, execution_json, review_json
       FROM application_details
       WHERE application_id IN (SELECT value FROM json_each(?))`,
    ).all(JSON.stringify([...missingById.keys()])) as {
      application_id: number;
      execution_json: string | null;
      review_json: string | null;
    }[];
    for (const item of fetched) {
      workById.set(item.application_id, item);
    }
    for (const row of missingById.values()) {
      const work = workById.get(row.id);
      const urls = extractRecordedApplicationUrls({
        executionJson: work?.execution_json,
        reviewJson: work?.review_json,
        outcomeJson: row.submission_outcome_json,
      });
      entries.set(row.id, { revision: row.journal_revision, urls });
    }
  };
  return lookup;
}

type HistoryRow = CandidateApplicationHistory["applications"][number];

export interface ApplySnapshot {
  revision: string;
  history: CandidateApplicationHistory;
  outcomes: SubmissionOutcomeRecord[];
  preflightOrigins: Map<string, string>;
}

const snapshots = new WeakMap<Statements, ApplySnapshot>();

// Track only mutations that can actually alter application/tracker history.
// Unrelated discovery inserts into jobs/job_sightings/job_keys must never
// bust the snapshot cache; filtered triggers check indexed applications/tracker
// membership so updates or merges on applied jobs still invalidate immediately.
// Ordinary form progress (typing, uploads, usage) does not change send facts.
function applyRevision({ sql, db }: JobStore) {
  if (
    !sql(
      "SELECT 1 FROM sqlite_temp_master WHERE type='trigger' AND name='apply_history_job_sightings_insert'",
    ).get()
  ) {
    db.exec(`CREATE TEMP TABLE IF NOT EXISTS apply_history_revision (revision INTEGER);
      DELETE FROM apply_history_revision;
      INSERT INTO apply_history_revision VALUES(total_changes()+1);`);
    for (const table of [
      "tracker",
      "tracker_events",
      "needs_you",
      "application_needs_you",
      "application_receipt_checks",
      "application_attempt_progress",
      "send_preflights",
      "applications",
    ]) {
      for (const event of ["insert", "update", "delete"]) {
        if (event !== "update" && table === "applications") continue;
        const action =
          table === "applications"
            ? "UPDATE OF disposition, posting_closed, error"
            : event;
        const oldSends =
          event === "insert"
            ? "NULL"
            : "CASE WHEN json_valid(OLD.progress_json) THEN json_extract(OLD.progress_json,'$.sends') END";
        const newSends =
          event === "delete"
            ? "NULL"
            : "CASE WHEN json_valid(NEW.progress_json) THEN json_extract(NEW.progress_json,'$.sends') END";
        const when =
          table === "application_attempt_progress"
            ? `WHEN ${oldSends} IS NOT ${newSends}`
            : "";
        db.exec(`DROP TRIGGER IF EXISTS temp.apply_history_${table}_${event};
          CREATE TEMP TRIGGER apply_history_${table}_${event} AFTER ${action} ON main.${table}
          ${when} BEGIN UPDATE apply_history_revision SET revision=total_changes()+1; END;`);
      }
    }
    const inAppliedOrTracked = (col: string) =>
      `(EXISTS(SELECT 1 FROM main.applications a WHERE a.job_id = ${col}) OR EXISTS(SELECT 1 FROM main.tracker t WHERE t.job_id = ${col}))`;
    const inApplied = (col: string) =>
      `EXISTS(SELECT 1 FROM main.applications a WHERE a.job_id = ${col})`;
    db.exec(`
      DROP TRIGGER IF EXISTS temp.apply_history_jobs_insert;
      DROP TRIGGER IF EXISTS temp.apply_history_jobs_delete;
      DROP TRIGGER IF EXISTS temp.apply_history_jobs_update;
      CREATE TEMP TRIGGER apply_history_jobs_insert AFTER INSERT ON main.jobs
        WHEN ${inAppliedOrTracked("NEW.id")}
        BEGIN UPDATE apply_history_revision SET revision=total_changes()+1; END;
      CREATE TEMP TRIGGER apply_history_jobs_delete AFTER DELETE ON main.jobs
        WHEN ${inAppliedOrTracked("OLD.id")}
        BEGIN UPDATE apply_history_revision SET revision=total_changes()+1; END;
      CREATE TEMP TRIGGER apply_history_jobs_update
        AFTER UPDATE OF id, title, company, location, url, apply_url, rowid, _rowid_, oid ON main.jobs
        WHEN (OLD.id IS NOT NEW.id OR OLD.title IS NOT NEW.title OR OLD.company IS NOT NEW.company
          OR OLD.location IS NOT NEW.location OR OLD.url IS NOT NEW.url OR OLD.apply_url IS NOT NEW.apply_url)
          AND (${inAppliedOrTracked("OLD.id")} OR ${inAppliedOrTracked("NEW.id")})
        BEGIN UPDATE apply_history_revision SET revision=total_changes()+1; END;

      DROP TRIGGER IF EXISTS temp.apply_history_job_sightings_insert;
      DROP TRIGGER IF EXISTS temp.apply_history_job_sightings_delete;
      DROP TRIGGER IF EXISTS temp.apply_history_job_sightings_update;
      CREATE TEMP TRIGGER apply_history_job_sightings_insert AFTER INSERT ON main.job_sightings
        WHEN ${inApplied("NEW.job_id")}
        BEGIN UPDATE apply_history_revision SET revision=total_changes()+1; END;
      CREATE TEMP TRIGGER apply_history_job_sightings_delete AFTER DELETE ON main.job_sightings
        WHEN ${inApplied("OLD.job_id")}
        BEGIN UPDATE apply_history_revision SET revision=total_changes()+1; END;
      CREATE TEMP TRIGGER apply_history_job_sightings_update
        AFTER UPDATE OF job_id, url, apply_url ON main.job_sightings
        WHEN (OLD.job_id IS NOT NEW.job_id OR OLD.url IS NOT NEW.url OR OLD.apply_url IS NOT NEW.apply_url)
          AND (${inApplied("OLD.job_id")} OR ${inApplied("NEW.job_id")})
        BEGIN UPDATE apply_history_revision SET revision=total_changes()+1; END;

      DROP TRIGGER IF EXISTS temp.apply_history_job_keys_insert;
      DROP TRIGGER IF EXISTS temp.apply_history_job_keys_delete;
      DROP TRIGGER IF EXISTS temp.apply_history_job_keys_update;
      CREATE TEMP TRIGGER apply_history_job_keys_insert AFTER INSERT ON main.job_keys
        WHEN (NEW.key >= 'id:' AND NEW.key < 'id;') AND ${inApplied("NEW.job_id")}
        BEGIN UPDATE apply_history_revision SET revision=total_changes()+1; END;
      CREATE TEMP TRIGGER apply_history_job_keys_delete AFTER DELETE ON main.job_keys
        WHEN (OLD.key >= 'id:' AND OLD.key < 'id;') AND ${inApplied("OLD.job_id")}
        BEGIN UPDATE apply_history_revision SET revision=total_changes()+1; END;
      CREATE TEMP TRIGGER apply_history_job_keys_update
        AFTER UPDATE OF key, job_id ON main.job_keys
        WHEN ((OLD.key >= 'id:' AND OLD.key < 'id;') OR (NEW.key >= 'id:' AND NEW.key < 'id;'))
          AND (${inApplied("OLD.job_id")} OR ${inApplied("NEW.job_id")})
        BEGIN UPDATE apply_history_revision SET revision=total_changes()+1; END;
    `);
  }
  return String(
    sql(`SELECT a.revision || ':' || s.revision || ':' || data_version AS version
    FROM temp.apply_history_revision a, temp.sent_posting_revision s, pragma_data_version`).get()!
      .version,
  );
}

function choices(raw: string | null) {
  if (!raw || !raw.startsWith("[")) return [];
  const answers = JSON.parse(raw) as ApplicationReviewAnswer[];
  // Older reviews lack control kinds. Keep their job-specific entries,
  // never the reused profile fields, grounding, letters or attachments.
  return answers.flatMap(({ question, answer, written, control }) =>
    (
      control
        ? ["select", "combobox", "radio", "checkbox"].includes(control)
        : written
    )
      ? [{ label: question, answer }]
      : [],
  );
}

function addFormEvidence(sql: Statements, byId: Map<number, HistoryRow>) {
  const forms = sql(`
    SELECT application_id AS id, attempt, NULL AS callId, json_extract(review_json,'$.pageUrl') AS page, NULL AS issued,
      NULL AS reason, json_extract(review_json,'$.answers') AS answers
    FROM application_details WHERE json_valid(review_json)
    UNION ALL
    SELECT p.application_id, p.attempt, s.value ->> '$.sendCallId',
      coalesce(s.value ->> '$.observation.pageUrl', s.value ->> '$.review.pageUrl'),
      s.value ->> '$.press.issued', s.value ->> '$.press.reason', s.value ->> '$.review.answers'
    FROM application_attempt_progress p, json_each(p.progress_json,'$.sends') s
    WHERE json_valid(p.progress_json)`).all() as Array<{
    id: number;
    attempt: number;
    callId: string | null;
    page: string | null;
    issued: number | null;
    reason: string | null;
    answers: string | null;
  }>;
  const redacted = traceSafe(forms.map((form) => choices(form.answers))) as {
    label: string;
    answer: string;
  }[][];
  for (const [index, form] of forms.entries()) {
    const app = byId.get(form.id);
    if (!app) continue;
    const selected = redacted[index]!.map(({ label, answer }) => ({
      question: label,
      answer,
    }));
    const pageUrl = sanitizeRecordedUrl(form.page);
    if (!form.callId) {
      if (pageUrl) app.reviewPageUrl = pageUrl;
      if (selected.length) app.reviewChoices = selected;
      continue;
    }
    (app.sendForms ??= []).push({
      attempt: form.attempt,
      sendCallId: form.callId,
      ...(pageUrl ? { pageUrl } : {}),
      ...(form.issued !== null ? { issued: Boolean(form.issued) } : {}),
      ...(form.reason ? { reason: form.reason } : {}),
      ...(selected.length ? { choices: selected } : {}),
    });
    if (
      selected.length &&
      JSON.stringify(app.reviewChoices) === JSON.stringify(selected)
    )
      delete app.reviewChoices;
  }
}

function addListingEvidence(sql: Statements, byId: Map<number, HistoryRow>) {
  // Start with applications so neither query walks the discovery catalog.
  const sightings = sql(`SELECT a.id, s.url, s.apply_url FROM applications a
    CROSS JOIN job_sightings s ON s.job_id=a.job_id`).all() as Array<{
    id: number;
    url: string;
    apply_url: string | null;
  }>;
  for (const sighting of sightings) {
    const app = byId.get(sighting.id)!;
    const url = sanitizeRecordedUrl(sighting.url);
    const applyUrl = sanitizeRecordedUrl(sighting.apply_url);
    if ((!url || url === app.url) && (!applyUrl || applyUrl === app.applyUrl))
      continue;
    (app.sightings ??= []).push({
      ...(url ? { url } : {}),
      ...(applyUrl ? { applyUrl } : {}),
    });
  }
  const ids = sql(`SELECT a.id, k.key FROM applications a
    CROSS JOIN job_keys k ON k.job_id=a.job_id WHERE k.key >= 'id:' AND k.key < 'id;'`).all() as Array<{
    id: number;
    key: string;
  }>;
  for (const { id, key } of ids) {
    const sep = key.indexOf(":", 3);
    if (sep <= 3 || sep === key.length - 1) continue;
    const sourceId = key.slice(3, sep);
    const rawId = key.slice(sep + 1);
    const sourceJobId = URL.parse(rawId) ? sanitizeRecordedUrl(rawId) : rawId;
    if (sourceJobId && !isOpaqueUrlSecretValue(sourceJobId))
      (byId.get(id)!.listingIds ??= []).push({ sourceId, sourceJobId });
  }
}

/** A single read of the current applications and the effective revision of each press. */
export function applyHistorySnapshot(
  store: JobStore,
  readHistory: () => CandidateApplicationHistory,
  project: (
    receipt: SubmissionOutcomeRecord,
  ) => HistoryRow["submissionOutcome"],
): ApplySnapshot {
  const { sql } = store;
  const cached = snapshots.get(sql);
  if (cached && cached.revision === applyRevision(store)) return cached;
  return store.transaction(() => {
    const revision = applyRevision(store);
    const history = readHistory();
    const byId = new Map(history.applications.map((app) => [app.id, app]));
    addListingEvidence(sql, byId);
    addFormEvidence(sql, byId);
    const outcomes = effectiveLedgerOutcomes(sql).flatMap(({ value }) => {
      const parsed = SubmissionOutcomeRecordSchema.safeParse(JSON.parse(value));
      return parsed.success ? [parsed.data] : [];
    });
    const byJob = new Map(
      history.applications.map((app) => [String(app.jobId), app]),
    );
    for (const receipt of outcomes) {
      const app = byJob.get(receipt.jobId);
      if (!app || !isOwnApplicationAttemptLineage(app, receipt)) continue;
      const current = project(receipt);
      if (!current) continue;
      const saved = app.submissionOutcome;
      if (!saved || saved.idempotencyKey === current.idempotencyKey) {
        app.submissionOutcome = current;
      } else {
        (app.otherSendOutcomes ??= []).push(current);
      }
    }
    const preflightOrigins = new Map(
      sql(`SELECT id, json_extract(value,'$.origin') AS origin
      FROM send_preflights WHERE json_valid(value)`)
        .all()
        .map((row) => [String(row.id), String(row.origin)]),
    );
    const snapshot = { revision, history, outcomes, preflightOrigins };
    snapshots.set(sql, snapshot);
    return snapshot;
  });
}
