import {
  NESTOR_REQUEST_REJECTED_MESSAGE,
  type ApplicationApplyMode,
} from "@nestor/contracts";
import type { Statements } from "../../shared/statements";
import {
  HAS_OPEN_ACCESS_HANDOFF,
  HAS_OPEN_ELIGIBILITY_CONFLICT_CONFIRM,
  HAS_PENDING_PERSONAL_WORK,
} from "../../needs-you/answers/reuse/answer-recheck";
import { NOT_ELIGIBILITY_CONFLICT_CONFIRM } from "../../needs-you/answers/saved/answer-facts-snapshot";
import { HAS_APPLY_READY_RESUME } from "../../resumes/resumes";
import { ACCESS_RETRY_IS_READY } from "../../status/status";
import type { JobStore } from "../../shared/store";

export type FactsRecheck = { settledBy: number; activeIds: Iterable<number> };

/** The queue needs routing and pacing facts, never the full form or résumé. */
export interface ClaimableApplication {
  id: number;
  attempt: number;
  mode: ApplicationApplyMode;
  state: "queued" | "needs_you";
  queuedAt: number;
  queuedInBulk: number;
  personSend: number;
  company: string;
  title: string;
  url: string;
  applyUrl: string | null;
}

// A waiting form reads its facts again only when an answer linked to it
// arrived or the model named it after a change of facts (answer-recheck.ts).
export const CLAIMABLE_APPLICATION = `(a.state = 'queued' OR (a.state='needs_you' AND (
  ${ACCESS_RETRY_IS_READY}
  OR (a.posting_closed=0 AND a.disposition IS NULL AND a.submitted_at IS NULL
    AND a.answer_recheck_at IS NOT NULL AND a.answer_recheck_at<=?
    AND NOT ${HAS_OPEN_ELIGIBILITY_CONFLICT_CONFIRM}
    AND NOT ${HAS_OPEN_ACCESS_HANDOFF}
    AND EXISTS (SELECT 1 FROM application_needs_you n JOIN needs_you t ON t.id=n.task_id
      WHERE n.application_id=a.id AND n.attempt=a.attempt
        AND t.kind='question' AND t.input<>'file'
        AND t.resolved_at IS NULL AND ${NOT_ELIGIBILITY_CONFLICT_CONFIRM})
    AND NOT ${HAS_PENDING_PERSONAL_WORK})
))) AND ${HAS_APPLY_READY_RESUME}
AND a.id NOT IN (SELECT value FROM json_each(?))
AND (a.error IS NOT ? OR a.id NOT IN (SELECT value FROM json_each(?)))`;

export function claimParameters(
  rejectedIds: ReadonlySet<number>,
  factsRecheck?: FactsRecheck,
  deferredIds?: ReadonlySet<number>,
) {
  const settledBy = factsRecheck?.settledBy ?? null;
  const skipIds = new Set<number>(factsRecheck ? factsRecheck.activeIds : []);
  if (deferredIds) {
    for (const id of deferredIds) skipIds.add(id);
  }
  return [
    settledBy,
    JSON.stringify([...skipIds]),
    NESTOR_REQUEST_REJECTED_MESSAGE,
    JSON.stringify([...rejectedIds]),
  ] as const;
}

interface ClaimableStatusEntry {
  alwaysClaimable: boolean;
  minAnswerRecheckAt: number | null;
}

interface ClaimableWorkCache {
  revision: string;
  hasActiveExecution?: boolean;
  claimableByFilter: Map<string, ClaimableStatusEntry>;
}

const claimableWorkCaches = new WeakMap<Statements, ClaimableWorkCache>();

const claimableWorkEpochs = new WeakMap<Statements, number>();

let nextClaimableWorkEpoch = 1;

function claimableWorkRevision(store: JobStore): string {
  const { sql, db } = store;
  if (
    !sql(
      "SELECT 1 FROM sqlite_temp_master WHERE type='trigger' AND name='claimable_work_profile_goals_update'",
    ).get()
  ) {
    const inApps = (col: string) =>
      `EXISTS(SELECT 1 FROM main.applications a WHERE a.job_id = ${col})`;
    db.exec(`
      CREATE TEMP TABLE IF NOT EXISTS claimable_work_revision (revision INTEGER NOT NULL);
      DELETE FROM temp.claimable_work_revision;
      INSERT INTO temp.claimable_work_revision VALUES (total_changes() + 1);

      DROP TRIGGER IF EXISTS temp.claimable_work_applications_insert;
      DROP TRIGGER IF EXISTS temp.claimable_work_applications_delete;
      DROP TRIGGER IF EXISTS temp.claimable_work_applications_update;
      CREATE TEMP TRIGGER claimable_work_applications_insert AFTER INSERT ON main.applications
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER claimable_work_applications_delete AFTER DELETE ON main.applications
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER claimable_work_applications_update
        AFTER UPDATE OF id, job_id, state, attempt, posting_closed, disposition, submitted_at, answer_recheck_at, error, rowid, _rowid_, oid ON main.applications
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.claimable_work_jobs_insert;
      DROP TRIGGER IF EXISTS temp.claimable_work_jobs_delete;
      DROP TRIGGER IF EXISTS temp.claimable_work_jobs_update;
      CREATE TEMP TRIGGER claimable_work_jobs_insert AFTER INSERT ON main.jobs
        WHEN ${inApps("NEW.id")}
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER claimable_work_jobs_delete BEFORE DELETE ON main.jobs
        WHEN ${inApps("OLD.id")}
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER claimable_work_jobs_update
        AFTER UPDATE OF id, stage, rowid, _rowid_, oid ON main.jobs
        WHEN (OLD.id IS NOT NEW.id OR OLD.stage IS NOT NEW.stage)
          AND (${inApps("OLD.id")} OR ${inApps("NEW.id")})
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.claimable_work_details_insert;
      DROP TRIGGER IF EXISTS temp.claimable_work_details_delete;
      DROP TRIGGER IF EXISTS temp.claimable_work_details_update;
      CREATE TEMP TRIGGER claimable_work_details_insert AFTER INSERT ON main.application_details
        WHEN NEW.access_recheck = 2
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER claimable_work_details_delete AFTER DELETE ON main.application_details
        WHEN OLD.access_recheck = 2
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER claimable_work_details_update
        AFTER UPDATE OF application_id, access_recheck, rowid, _rowid_, oid ON main.application_details
        WHEN OLD.access_recheck = 2 OR NEW.access_recheck = 2
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.claimable_work_app_needs_you_insert;
      DROP TRIGGER IF EXISTS temp.claimable_work_app_needs_you_delete;
      DROP TRIGGER IF EXISTS temp.claimable_work_app_needs_you_update;
      CREATE TEMP TRIGGER claimable_work_app_needs_you_insert AFTER INSERT ON main.application_needs_you
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER claimable_work_app_needs_you_delete AFTER DELETE ON main.application_needs_you
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER claimable_work_app_needs_you_update AFTER UPDATE ON main.application_needs_you
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.claimable_work_needs_you_insert;
      DROP TRIGGER IF EXISTS temp.claimable_work_needs_you_delete;
      DROP TRIGGER IF EXISTS temp.claimable_work_needs_you_update;
      CREATE TEMP TRIGGER claimable_work_needs_you_insert AFTER INSERT ON main.needs_you
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER claimable_work_needs_you_delete AFTER DELETE ON main.needs_you
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER claimable_work_needs_you_update
        AFTER UPDATE OF id, kind, input, answer_key, resolved_at, parked_at, rowid, _rowid_, oid ON main.needs_you
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.claimable_work_needs_you_drafts_insert;
      DROP TRIGGER IF EXISTS temp.claimable_work_needs_you_drafts_delete;
      DROP TRIGGER IF EXISTS temp.claimable_work_needs_you_drafts_update;
      CREATE TEMP TRIGGER claimable_work_needs_you_drafts_insert AFTER INSERT ON main.needs_you_drafts
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER claimable_work_needs_you_drafts_delete AFTER DELETE ON main.needs_you_drafts
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER claimable_work_needs_you_drafts_update AFTER UPDATE ON main.needs_you_drafts
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.claimable_work_resumes_insert;
      DROP TRIGGER IF EXISTS temp.claimable_work_resumes_delete;
      DROP TRIGGER IF EXISTS temp.claimable_work_resumes_update;
      CREATE TEMP TRIGGER claimable_work_resumes_insert AFTER INSERT ON main.resumes
        WHEN ${inApps("NEW.job_id")}
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER claimable_work_resumes_delete AFTER DELETE ON main.resumes
        WHEN ${inApps("OLD.job_id")}
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER claimable_work_resumes_update
        AFTER UPDATE OF job_id, state, level, approved_at, recoverable_read, rowid, _rowid_, oid ON main.resumes
        WHEN ${inApps("OLD.job_id")} OR ${inApps("NEW.job_id")}
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.claimable_work_profile_settings_insert;
      DROP TRIGGER IF EXISTS temp.claimable_work_profile_settings_delete;
      DROP TRIGGER IF EXISTS temp.claimable_work_profile_settings_update;
      CREATE TEMP TRIGGER claimable_work_profile_settings_insert AFTER INSERT ON main.profile_settings
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER claimable_work_profile_settings_delete AFTER DELETE ON main.profile_settings
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER claimable_work_profile_settings_update AFTER UPDATE ON main.profile_settings
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.claimable_work_profile_goals_insert;
      DROP TRIGGER IF EXISTS temp.claimable_work_profile_goals_delete;
      DROP TRIGGER IF EXISTS temp.claimable_work_profile_goals_update;
      CREATE TEMP TRIGGER claimable_work_profile_goals_insert AFTER INSERT ON main.profile_goals
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER claimable_work_profile_goals_delete AFTER DELETE ON main.profile_goals
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER claimable_work_profile_goals_update AFTER UPDATE ON main.profile_goals
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;
    `);
    claimableWorkEpochs.set(sql, nextClaimableWorkEpoch++);
  }
  const row = sql(
    "SELECT r.revision || ':' || data_version AS version FROM temp.claimable_work_revision r, pragma_data_version",
  ).get() as { version: string };
  const epoch = claimableWorkEpochs.get(sql) ?? 0;
  return `${epoch}:${row.version}`;
}

export function loadClaimableWorkCache(store: JobStore): ClaimableWorkCache {
  const revision = claimableWorkRevision(store);
  let cached = claimableWorkCaches.get(store.sql);
  if (!cached || cached.revision !== revision) {
    cached = { revision, claimableByFilter: new Map() };
    claimableWorkCaches.set(store.sql, cached);
  }
  return cached;
}

export function sortedUniqueNumericIds(
  first?: Iterable<number>,
  second?: Iterable<number>,
): number[] {
  const set = new Set<number>();
  if (first) {
    for (const id of first) set.add(id);
  }
  if (second) {
    for (const id of second) set.add(id);
  }
  if (set.size <= 1) return [...set];
  return [...set].sort((a, b) => a - b);
}
