import { normalizeEmployerKey } from "@nestor/contracts";
import type { DatabaseSync } from "node:sqlite";
import {
  NEEDS_YOU_TABLE,
  SITE_QUOTA_COOLDOWNS_TABLE,
} from "../tables/application-schema";

/**
 * Checks once recorded "no receipt" for every application they had not matched,
 * including ones whose mail they never read. Those go back to waiting, once per
 * database, so the next check looks for them.
 */
export function reopenUnreadReceiptMisses(db: DatabaseSync): void {
  const key = "mailbox_receipt_dates_read";
  if (
    db
      .prepare("SELECT 1 FROM job_store_maintenance_meta WHERE key = ?")
      .get(key)
  )
    return;
  db.exec(
    "DELETE FROM application_mailbox_receipts WHERE result = 'no_receipt_observed'",
  );
  db.prepare(
    "INSERT INTO job_store_maintenance_meta (key, value) VALUES (?, '1')",
  ).run(key);
}

/** Widen the released kind constraint, retaining row IDs for links, drafts and FTS. */
export function migrateNeedsYouKinds(db: DatabaseSync): void {
  const table = db
    .prepare(
      "SELECT sql FROM sqlite_schema WHERE type='table' AND name='needs_you'",
    )
    .get() as { sql: string } | undefined;
  if (!table || table.sql.includes("'other'")) return;
  const columns = `ask_reason_json, blocked_url, page_url, id, kind, answer_key,
    country, site_origin, prompt, prompt_key, reuse_prompt, input, multiple,
    options_json, opened_at, resolved_at, answer, answer_scope, question_employer_key, profile_target,
    fact_key, same_as_task_id, parked_at`;
  db.exec(`
    ${NEEDS_YOU_TABLE.replace("IF NOT EXISTS needs_you", "needs_you_expanded")}
    INSERT INTO needs_you_expanded (${columns}) SELECT ${columns} FROM needs_you;
    INSERT INTO sqlite_sequence(name,seq)
      SELECT 'needs_you_expanded',seq FROM sqlite_sequence WHERE name='needs_you'
        AND NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name='needs_you_expanded');
    UPDATE sqlite_sequence SET seq=MAX(seq,COALESCE(
      (SELECT seq FROM sqlite_sequence WHERE name='needs_you'),0
    )) WHERE name='needs_you_expanded';
    -- Other tables' triggers still name needs_you while it is being replaced.
    PRAGMA legacy_alter_table = ON;
    DROP TABLE needs_you;
    ALTER TABLE needs_you_expanded RENAME TO needs_you;
    PRAGMA legacy_alter_table = OFF;
  `);
}

/**
 * Migrates legacy origin-keyed `site_quota_cooldowns` rows (`scope IN ('account','site')`)
 * to the employer-aware schema. Legacy rows had no employer scope, so they migrate as
 * `scope = 'unknown'` with `employer`/`employer_key` backfilled from `source_application_id`
 * when available — ensuring pre-upgrade cooldowns never freeze unrelated employers on
 * multi-tenant hosts.
 */
export function migrateSiteQuotaCooldowns(db: DatabaseSync): void {
  const table = db
    .prepare(
      "SELECT sql FROM sqlite_schema WHERE type='table' AND name='site_quota_cooldowns'",
    )
    .get() as { sql: string } | undefined;
  if (!table || table.sql.includes("'platform'")) return;
  const legacyRows = db
    .prepare(
      `SELECT q.origin, q.quote, q.reset_hint, q.recorded_at, q.expires_at,
              q.source_application_id, j.company AS source_company
       FROM site_quota_cooldowns q
       LEFT JOIN applications a ON a.id = q.source_application_id
       LEFT JOIN jobs j ON j.id = a.job_id`,
    )
    .all() as Array<{
    origin: string;
    quote: string;
    reset_hint: string | null;
    recorded_at: number;
    expires_at: number;
    source_application_id: number | null;
    source_company: string | null;
  }>;
  db.exec(
    SITE_QUOTA_COOLDOWNS_TABLE.replace(
      "IF NOT EXISTS site_quota_cooldowns",
      "site_quota_cooldowns_scoped",
    ),
  );
  const insert = db.prepare(
    `INSERT INTO site_quota_cooldowns_scoped (
       origin, quote, scope, reset_hint, recorded_at, expires_at,
       source_application_id, employer_key, employer, reset_kind, reset_at, window_hours
     ) VALUES (?, ?, 'unknown', ?, ?, ?, ?, ?, ?, 'unknown', NULL, NULL)`,
  );
  for (const row of legacyRows) {
    const employerName = row.source_company?.trim() || null;
    const employerKey = employerName ? normalizeEmployerKey(employerName) : "";
    insert.run(
      row.origin,
      row.quote,
      row.reset_hint,
      row.recorded_at,
      row.expires_at,
      row.source_application_id,
      employerKey,
      employerKey ? employerName : null,
    );
  }
  db.exec(`
    PRAGMA legacy_alter_table = ON;
    DROP TABLE site_quota_cooldowns;
    ALTER TABLE site_quota_cooldowns_scoped RENAME TO site_quota_cooldowns;
    PRAGMA legacy_alter_table = OFF;
  `);
}
