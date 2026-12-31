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

/** Row comparisons keep an old Undo from overwriting later work. Derived
 * counts and next dates are maintained by the same triggers as normal edits. */
export function createRowUndo(
  store: JobStore,
  options: {
    journal: "tracker_undo" | "job_site_undo" | "form_answer_undo";
    cause: "tracker" | "sites" | "application";
  },
) {
  const read = (target: Target): Row | null => {
    const { table, ...key } = target;
    const columns =
      table === "tracker"
        ? "job_id, status, status_at, status_change_id, status_source, status_reply_source, manual_status_at, archived_at"
        : table === "job_sites"
          ? "id, label, url, enabled, provider, lane, health, last_searched_at, sign_in_state, custom_instructions, instruction_status, validated_instruction_id, draft_instruction_id, last_debug_run_id, last_verified_at, stale_reason, added_by, batch_id, added_reason, added_request_summary, site_profile_json"
          : "*";
    return (
      (store
        .sql(
          `SELECT ${columns} FROM ${table} WHERE ${Object.keys(key)
            .map((column) => `${column} = ?`)
            .join(" AND ")}`,
        )
        .get(...Object.values(key)) as Row | undefined) ?? null
    );
  };
  const same = (a: Row | null, b: Row | null) => {
    if (a === b) return true;
    if (!a || !b) return false;
    // An additive nullable column was implicitly null in older snapshots.
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)]))
      if ((a[key] ?? null) !== (b[key] ?? null)) return false;
    return true;
  };
  // Pre-upgrade undo snapshots lacked later additive columns; fill their
  // schema defaults so upgrading never skips untouched legacy rows.
  const normalizeLegacyRow = (
    table: Target["table"],
    row: Row | null,
  ): Row | null => {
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
  };
  const changes = (undoId: number | null): Change[] => {
    const saved = store
      .sql(`SELECT items_json FROM ${options.journal} WHERE id = ?`)
      .get(undoId) as { items_json: string } | undefined;
    return saved ? (JSON.parse(saved.items_json) as Change[]) : [];
  };
  // If a later edit superseded this one, leave the live row alone but
  // unlink the dismissed version from the next Undo. Otherwise undoing
  // those edits oldest-first could bring a dismissed status or interview
  // back even after all its events had gone away. Match the whole snapshot,
  // including its unique status change ID, never just the displayed status.
  const unlinkSuperseded = (
    undoId: number,
    target: Target,
    before: Row | null,
    after: Row | null,
  ) => {
    if (options.journal !== "tracker_undo" || !after) return;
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
          same(normalizeLegacyRow(target.table, entry.before), after),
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
  };
  return {
    changes,
    begin() {
      const pending: { target: Target; before: Row | null }[] = [];
      const captured = new Set<string>();
      return {
        capture(target: Target, before = read(target)) {
          const key = JSON.stringify(target);
          if (captured.has(key)) return;
          captured.add(key);
          pending.push({ target, before });
        },
        finish() {
          const items = pending
            .map((item) => ({ ...item, after: read(item.target) }))
            .filter((item) => !same(item.before, item.after));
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
        const all = changes(undoId);
        const items: Change[] = [];
        const remaining: Change[] = [];
        for (const item of all) {
          const row = item.before ?? item.after;
          const jobId =
            onlyJobId !== undefined &&
            item.target.table === "application_answer_runs"
              ? store
                  .sql("SELECT job_id FROM applications WHERE id = ?")
                  .get(row!.application_id!)?.job_id
              : row?.job_id;
          (onlyJobId === undefined || jobId === onlyJobId
            ? items
            : remaining
          ).push(item);
        }
        const ids = new Set<number>();
        let changed = 0;
        let skipped = 0;
        for (const item of [...items].reverse()) {
          const current = read(item.target);
          const before = normalizeLegacyRow(item.target.table, item.before);
          const after = normalizeLegacyRow(item.target.table, item.after);
          const siteColumns =
            item.target.table === "job_sites" && before && after
              ? Object.keys(before).filter(
                  (column) =>
                    before[column] !== after[column] ||
                    (column === "site_profile_json" &&
                      before.url !== after.url),
                )
              : null;
          // For job_sites inserts, compare only person-owned fields so automated
          // search metadata (last_searched_at, health, lane, sign_in_state, provider)
          // never silently blocks undoing a newly added site.
          const siteInsertUserColumns =
            item.target.table === "job_sites" && before === null && after
              ? (["label", "url", "enabled", "custom_instructions"] as const)
              : null;
          if (
            siteColumns
              ? !current ||
                siteColumns.some((column) => current[column] !== after![column])
              : siteInsertUserColumns
                ? !current ||
                  siteInsertUserColumns.some(
                    (column) => current[column] !== after![column],
                  )
                : !same(current, after)
          ) {
            unlinkSuperseded(undoId, item.target, before, after);
            skipped++;
            continue;
          }
          const { table, ...key } = item.target;
          // Restoring a removed or repointed source restores its report,
          // but it cannot resume an interrupted external account action.
          if (
            table === "job_sites" &&
            before &&
            (!after || before.url !== after.url) &&
            typeof before.site_profile_json === "string"
          ) {
            const state = JSON.parse(before.site_profile_json) as {
              status: string;
            };
            if (state.status === "running") {
              before.site_profile_json = JSON.stringify({
                ...state,
                status: "stopped",
              });
            }
          }
          if (
            table === "form_answers" &&
            item.before &&
            store
              .sql(
                "SELECT id FROM form_answers WHERE answer_key = ? AND country = ? AND site_origin = ? AND id <> ?",
              )
              .get(
                item.before.answer_key!,
                item.before.country!,
                item.before.site_origin!,
                item.before.id!,
              )
          ) {
            skipped++;
            continue;
          }
          if (
            item.before?.job_id &&
            !store
              .sql("SELECT id FROM jobs WHERE id = ?")
              .get(item.before.job_id)
          ) {
            skipped++;
            continue;
          }
          if (
            (table === "tracker_views" ||
              (table === "job_sites" &&
                (!siteColumns || siteColumns.includes("url")))) &&
            item.before &&
            store
              .sql(
                `SELECT id FROM ${table} WHERE ${table === "job_sites" ? "url" : "name"} = ? AND id <> ?`,
              )
              .get(
                table === "job_sites" ? item.before.url! : item.before.name!,
                item.before.id!,
              )
          ) {
            skipped++;
            continue;
          }
          const jobId = item.before?.job_id ?? item.after?.job_id;
          if (typeof jobId === "number") ids.add(jobId);
          if (siteColumns && before) {
            store
              .sql(
                `UPDATE job_sites SET ${siteColumns.map((column) => `${column} = ?`).join(", ")} WHERE id = ?`,
              )
              .run(...siteColumns.map((column) => before[column]!), before.id!);
          } else if (before === null) {
            store
              .sql(
                `DELETE FROM ${table} WHERE ${Object.keys(key)
                  .map((column) => `${column} = ?`)
                  .join(" AND ")}`,
              )
              .run(...Object.values(key));
          } else {
            const columns = Object.keys(before);
            store
              .sql(
                `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})
              ON CONFLICT DO UPDATE SET ${columns.map((column) => `${column} = excluded.${column}`).join(", ")}`,
              )
              .run(...Object.values(before));
          }
          changed++;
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
        return { changed, skipped };
      });
    },
  };
}
