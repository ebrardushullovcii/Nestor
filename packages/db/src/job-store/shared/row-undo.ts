import type { SQLInputValue } from "node:sqlite";

import type { JobStore } from "./store";

type Target =
  | { table: "tracker"; job_id: number }
  | { table: "tracker_events"; id: number }
  | { table: "application_answer_runs"; id: number }
  | { table: "tracker_tags"; job_id: number; tag: string }
  | { table: "tracker_views"; id: number }
  | { table: "job_sites"; id: number }
  | { table: "form_answers"; id: number };
type Row = Record<string, SQLInputValue>;
type Change = { target: Target; before: Row | null; after: Row | null };

const whereKey = (key: object) =>
  Object.keys(key)
    .map((column) => `${column} = ?`)
    .join(" AND ");

function readRow(store: JobStore, target: Target): Row | null {
  const { table, ...key } = target;
  const columns =
    table === "tracker"
      ? "job_id, status, status_at, status_change_id, status_source, status_reply_source, manual_status_at, archived_at"
      : table === "job_sites"
        ? "id, label, url, enabled, provider, lane, health, last_searched_at, sign_in_state, custom_instructions, instruction_status, validated_instruction_id, draft_instruction_id, last_debug_run_id, last_verified_at, stale_reason, added_by, batch_id, added_reason, added_request_summary, site_profile_json"
        : "*";
  return (
    (store
      .sql(`SELECT ${columns} FROM ${table} WHERE ${whereKey(key)}`)
      .get(...Object.values(key)) as Row | undefined) ?? null
  );
}

function sameRow(a: Row | null, b: Row | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  // An additive nullable column was implicitly null in older snapshots.
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)]))
    if ((a[key] ?? null) !== (b[key] ?? null)) return false;
  return true;
}

// Pre-upgrade undo snapshots lacked later additive columns; fill their
// schema defaults so upgrading never skips untouched legacy rows.
function normalizeLegacyRow(
  table: Target["table"],
  row: Row | null,
): Row | null {
  if (!row) return null;
  if (table === "tracker") {
    return {
      ...("archived_at" in row ? {} : { archived_at: null }),
      ...("status_source" in row ? {} : { status_source: "manual" }),
      ...("manual_status_at" in row ? {} : { manual_status_at: null }),
      ...("status_reply_source" in row ? {} : { status_reply_source: null }),
      ...row,
    };
  }
  if (table === "tracker_events") {
    return {
      ...("source" in row ? {} : { source: "manual" }),
      ...("edited_at" in row ? {} : { edited_at: null }),
      ...("message_fingerprint" in row ? {} : { message_fingerprint: null }),
      ...("at_precision" in row ? {} : { at_precision: null }),
      ...("reply_source" in row ? {} : { reply_source: null }),
      ...row,
    };
  }
  if (table === "job_sites" && !("added_by" in row)) {
    row = {
      ...row,
      added_by: "user",
      batch_id: null,
      added_reason: null,
      added_request_summary: null,
    };
  }
  if (table === "job_sites" && !("site_profile_json" in row)) {
    return { ...row, site_profile_json: null };
  }
  return row;
}

// If a later edit superseded this one, leave the live row alone but
// unlink the dismissed version from the next Undo. Otherwise undoing
// those edits oldest-first could bring a dismissed status or interview
// back even after all its events had gone away. Match the whole snapshot,
// including its unique status change ID, never just the displayed status.
function unlinkSuperseded(
  store: JobStore,
  undoId: number,
  { target, before, after }: Change,
) {
  if (!after) return;
  const version =
    target.table === "tracker"
      ? after.status_change_id
      : target.table === "tracker_events"
        ? after.message_fingerprint
        : null;
  if (typeof version !== "string" || !version) return;
  const candidates = store
    .sql(
      "SELECT id, items_json FROM tracker_undo WHERE id > ? AND instr(items_json, ?) > 0 ORDER BY id",
    )
    .all(undoId, version) as { id: number; items_json: string }[];
  for (const candidate of candidates) {
    const next = JSON.parse(candidate.items_json) as Change[];
    const successor = next.find(
      (entry) =>
        entry.target.table === target.table &&
        sameRow(normalizeLegacyRow(target.table, entry.before), after),
    );
    if (!successor) continue;
    successor.before = before;
    store
      .sql("UPDATE tracker_undo SET items_json = ? WHERE id = ?")
      .run(JSON.stringify(next), candidate.id);
    if (target.table === "tracker" && before) {
      store
        .sql(
          "UPDATE tracker_reply_changes SET status_before = ? WHERE undo_id = ? AND job_id = ?",
        )
        .run(before.status!, candidate.id, target.job_id);
    }
    return;
  }
}

/** The site columns an edit changed; null when the change is not a site edit. */
function editedSiteColumns({ target, before, after }: Change): string[] | null {
  if (target.table !== "job_sites" || !before || !after) return null;
  return Object.keys(before).filter(
    (column) =>
      before[column] !== after[column] ||
      (column === "site_profile_json" && before.url !== after.url),
  );
}

// For job_sites inserts, compare only person-owned fields so automated
// search metadata (last_searched_at, health, lane, sign_in_state, provider)
// never silently blocks undoing a newly added site.
const ADDED_SITE_COLUMNS = ["label", "url", "enabled", "custom_instructions"];

/** Whether the row still stands as the change left it. */
function isUnchangedSince(
  current: Row | null,
  { target, before, after }: Change,
  siteColumns: readonly string[] | null,
): boolean {
  const columns =
    siteColumns ??
    (target.table === "job_sites" && before === null && after
      ? ADDED_SITE_COLUMNS
      : null);
  if (!columns) return sameRow(current, after);
  return (
    current !== null &&
    columns.every((column) => current[column] === after![column])
  );
}

// Restoring a removed or repointed source restores its report,
// but it cannot resume an interrupted external account action.
function stopRestoredSiteRun({ target, before, after }: Change): void {
  if (
    target.table !== "job_sites" ||
    !before ||
    (after && before.url === after.url) ||
    typeof before.site_profile_json !== "string"
  )
    return;
  const state = JSON.parse(before.site_profile_json) as { status: string };
  if (state.status === "running")
    before.site_profile_json = JSON.stringify({ ...state, status: "stopped" });
}

/** Whether bringing `row` back would leave it without its job, or beside a newer row with the same name. */
function cannotRestore(
  store: JobStore,
  table: Target["table"],
  row: Row,
  siteColumns: readonly string[] | null,
): boolean {
  if (
    table === "form_answers" &&
    store
      .sql(
        "SELECT id FROM form_answers WHERE answer_key = ? AND country = ? AND site_origin = ? AND id <> ?",
      )
      .get(row.answer_key!, row.country!, row.site_origin!, row.id!)
  )
    return true;
  if (
    row.job_id &&
    !store.sql("SELECT id FROM jobs WHERE id = ?").get(row.job_id)
  )
    return true;
  const uniqueColumn =
    table === "tracker_views"
      ? "name"
      : table === "job_sites" && (!siteColumns || siteColumns.includes("url"))
        ? "url"
        : null;
  return (
    uniqueColumn !== null &&
    Boolean(
      store
        .sql(`SELECT id FROM ${table} WHERE ${uniqueColumn} = ? AND id <> ?`)
        .get(row[uniqueColumn]!, row.id!),
    )
  );
}

function writeBack(
  store: JobStore,
  { target, before }: Change,
  siteColumns: readonly string[] | null,
): void {
  const { table, ...key } = target;
  if (before === null) {
    store
      .sql(`DELETE FROM ${table} WHERE ${whereKey(key)}`)
      .run(...Object.values(key));
    return;
  }
  if (siteColumns) {
    store
      .sql(
        `UPDATE job_sites SET ${siteColumns.map((column) => `${column} = ?`).join(", ")} WHERE id = ?`,
      )
      .run(...siteColumns.map((column) => before[column]!), before.id!);
    return;
  }
  const columns = Object.keys(before);
  store
    .sql(
      `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})
              ON CONFLICT DO UPDATE SET ${columns.map((column) => `${column} = excluded.${column}`).join(", ")}`,
    )
    .run(...Object.values(before));
}

/** Splits an Undo into the changes to one job and the rest; all of them without a job. */
function changesOfJob(
  store: JobStore,
  all: readonly Change[],
  onlyJobId: number | undefined,
): { items: Change[]; remaining: Change[] } {
  if (onlyJobId === undefined) return { items: [...all], remaining: [] };
  const items: Change[] = [];
  const remaining: Change[] = [];
  for (const item of all) {
    const row = item.before ?? item.after;
    const jobId =
      item.target.table === "application_answer_runs"
        ? store
            .sql("SELECT job_id FROM applications WHERE id = ?")
            .get(row!.application_id!)?.job_id
        : row?.job_id;
    (jobId === onlyJobId ? items : remaining).push(item);
  }
  return { items, remaining };
}

/** Row comparisons keep an old Undo from overwriting later work. Derived
 * counts and next dates are maintained by the same triggers as normal edits. */
export function createRowUndo(
  store: JobStore,
  options: {
    journal: "tracker_undo" | "job_site_undo" | "form_answer_undo";
    cause: "tracker" | "sites" | "application";
  },
) {
  const changes = (undoId: number | null): Change[] => {
    const saved = store
      .sql(`SELECT items_json FROM ${options.journal} WHERE id = ?`)
      .get(undoId) as { items_json: string } | undefined;
    return saved ? (JSON.parse(saved.items_json) as Change[]) : [];
  };
  /** Puts one row back; false when later work or a newer row stands in its place. */
  const undoChange = (undoId: number, item: Change): boolean => {
    const { target } = item;
    const change: Change = {
      target,
      before: normalizeLegacyRow(target.table, item.before),
      after: normalizeLegacyRow(target.table, item.after),
    };
    const siteColumns = editedSiteColumns(change);
    if (!isUnchangedSince(readRow(store, target), change, siteColumns)) {
      if (options.journal === "tracker_undo")
        unlinkSuperseded(store, undoId, change);
      return false;
    }
    stopRestoredSiteRun(change);
    if (
      item.before &&
      cannotRestore(store, target.table, item.before, siteColumns)
    )
      return false;
    writeBack(store, change, siteColumns);
    return true;
  };
  return {
    changes,
    begin() {
      const pending: { target: Target; before: Row | null }[] = [];
      const captured = new Set<string>();
      return {
        capture(target: Target, before = readRow(store, target)) {
          const key = JSON.stringify(target);
          if (captured.has(key)) return;
          captured.add(key);
          pending.push({ target, before });
        },
        finish() {
          const items = pending
            .map((item) => ({ ...item, after: readRow(store, item.target) }))
            .filter((item) => !sameRow(item.before, item.after));
          if (!items.length) return { undoId: null, undoCount: 0 };
          const undoId = Number(
            store
              .sql(
                `INSERT INTO ${options.journal} (at, items_json) VALUES (?, ?)`,
              )
              .run(Date.now(), JSON.stringify(items)).lastInsertRowid,
          );
          return { undoId, undoCount: items.length };
        },
      };
    },
    undo(undoId: number, onlyJobId?: number) {
      return store.transaction(() => {
        const { items, remaining } = changesOfJob(
          store,
          changes(undoId),
          onlyJobId,
        );
        const ids = new Set<number>();
        let changed = 0;
        for (const item of [...items].reverse()) {
          if (!undoChange(undoId, item)) continue;
          changed++;
          const jobId = item.before?.job_id ?? item.after?.job_id;
          if (typeof jobId === "number") ids.add(jobId);
        }
        if (remaining.length) {
          store
            .sql(`UPDATE ${options.journal} SET items_json = ? WHERE id = ?`)
            .run(JSON.stringify(remaining), undoId);
        } else {
          store.sql(`DELETE FROM ${options.journal} WHERE id = ?`).run(undoId);
        }
        if (changed)
          store.notify({
            cause: options.cause,
            stages: options.cause === "tracker" ? ["resume", "applied"] : [],
            ids: ids.size <= 200 ? [...ids] : null,
            searchId: null,
          });
        return { changed, skipped: items.length - changed };
      });
    },
  };
}
