import type { SQLInputValue } from "node:sqlite";
import type { JobStore } from "../../shared/store";
import { withdrawFactsRecheck } from "../answers/reuse/answer-recheck-writes";

type Row = Record<string, SQLInputValue>;

type UndoTable =
  | "application_facts_revision"
  | "employer_answer_edits"
  | "employer_answer_history"
  | "needs_you"
  | "applications"
  | "application_instructions"
  | "application_needs_you"
  | "needs_you_drafts"
  | "form_answers"
  | "profile"
  | "profile_items"
  | "profile_settings";

const KEYS: Record<UndoTable, readonly string[]> = {
  application_facts_revision: ["id"],
  employer_answer_edits: ["task_id"],
  employer_answer_history: ["id"],
  needs_you: ["id"],
  applications: ["id"],
  application_instructions: ["application_id"],
  application_needs_you: ["application_id", "field_key"],
  needs_you_drafts: ["task_id"],
  form_answers: ["id"],
  profile: ["id"],
  profile_items: ["id"],
  profile_settings: ["id"],
};

const RESTORE_ORDER: Record<UndoTable, number> = {
  profile: 0,
  profile_items: 0,
  profile_settings: 0,
  form_answers: 0,
  applications: 1,
  application_instructions: 2,
  // After its question is back as the action found it.
  employer_answer_edits: 5,
  employer_answer_history: 5,
  application_needs_you: 2,
  needs_you: 3,
  // Restore a draft only after its question successfully reopened.
  needs_you_drafts: 4,
  // Once the applications it marks are back as the action found them.
  application_facts_revision: 5,
};

interface UndoItem {
  table: UndoTable;
  key: Row;
  before: Row | null;
  after: Row | null;
}

/**
 * Row snapshots for one workbench action. Undo restores a row only while it
 * is still as the action left it, so later work is never overwritten.
 */

const keyOf = (table: UndoTable, row: Row): Row =>
  Object.fromEntries(KEYS[table].map((column) => [column, row[column]!]));
const same = (a: Row | null, b: Row | null) =>
  JSON.stringify(a) === JSON.stringify(b);

interface JournalRead {
  sql: JobStore["sql"];
  read: (table: UndoTable, key: Row) => Row | null;
}

interface JournalRestore extends JournalRead {
  store: JobStore;
  hasOpenTwin: (before: Row) => boolean;
  where: (table: UndoTable) => string;
  unchanged: (item: UndoItem) => boolean;
  conflicts: (
    table: UndoTable,
    before: Row,
    after: Row | null,
    applicationsBefore: ReadonlyMap<number, Row | null>,
  ) => boolean;
  keepAnswerForLaterWork: (answered: Row) => void;
}

function beginJournal(context: JournalRead) {
  const { sql, read } = context;

  const items = new Map<string, Omit<UndoItem, "after">>();
  const watches: Array<{
    table: UndoTable;
    filter: string;
    params: SQLInputValue[];
  }> = [];
  const capture = (table: UndoTable, key: Row, inserted = false) => {
    const id = JSON.stringify([table, key]);
    if (!items.has(id))
      items.set(id, {
        table,
        key,
        before: inserted ? null : read(table, key),
      });
  };
  return {
    capture,
    /** Every row matching now, and any the action adds that match too. */
    captureWhere(table: UndoTable, filter: string, params: SQLInputValue[]) {
      for (const row of sql(`SELECT * FROM ${table} WHERE ${filter}`).all(
        ...params,
      ) as Row[])
        capture(table, keyOf(table, row));
      watches.push({ table, filter, params });
    },
    finish(action: string): number | null {
      for (const { table, filter, params } of watches)
        for (const row of sql(`SELECT * FROM ${table} WHERE ${filter}`).all(
          ...params,
        ) as Row[]) {
          const key = keyOf(table, row);
          const id = JSON.stringify([table, key]);
          if (!items.has(id)) items.set(id, { table, key, before: null });
        }
      const changed = [...items.values()]
        .map((item) => ({ ...item, after: read(item.table, item.key) }))
        // A split also depends on the original shared question and the
        // selected application, even when neither row itself changed.
        .filter(
          (item) =>
            action === "scoped_answer" || !same(item.before, item.after),
        );
      if (!changed.length) return null;
      return Number(
        sql(
          "INSERT INTO needs_you_bulk_undo(at, action, items_json) VALUES (?, ?, ?)",
        ).run(Date.now(), action, JSON.stringify(changed)).lastInsertRowid,
      );
    },
  };
}
function undoJournal(context: JournalRestore, undoId: number) {
  const {
    store,
    sql,
    unchanged,
    conflicts,
    keepAnswerForLaterWork,
    hasOpenTwin,
    where,
  } = context;

  const saved = sql(
    "SELECT action, items_json FROM needs_you_bulk_undo WHERE id = ?",
  ).get(undoId) as { action: string; items_json: string } | undefined;
  const items = saved ? (JSON.parse(saved.items_json) as UndoItem[]) : [];
  // Count actual starts from this edit, not skipped journal rows. A
  // manual retry after Stop has a different queue transition.
  const resumed = () =>
    items.filter(
      ({ table, before, after }) =>
        table === "applications" &&
        before?.state !== "queued" &&
        after?.state === "queued" &&
        sql(`SELECT 1 FROM application_answer_runs WHERE application_id = ?
              AND answered_attempt = ? AND queued_at = ? AND started_at IS NOT NULL`).get(
          after.id!,
          after.attempt!,
          after.queued_at!,
        ),
    ).length;
  const tables = new Set<UndoTable>();
  let changed = 0;
  let skipped = 0;
  // A split is atomic. The application and link snapshots must still
  // match, including the attempt. A task with only retired siblings
  // may already be closed by the unlink trigger. Check for a competing
  // open task now, then check for waiters after restoring the links.
  if (
    saved?.action === "scoped_answer" &&
    items.some(
      (item) =>
        (item.table !== "application_facts_revision" && !unchanged(item)) ||
        (item.before &&
          item.table === "needs_you" &&
          item.before.resolved_at === null &&
          hasOpenTwin(item.before)),
    )
  ) {
    sql("DELETE FROM needs_you_bulk_undo WHERE id = ?").run(undoId);
    return {
      changed: 0,
      skipped: items.length,
      tables,
      alreadyResumed: resumed(),
    };
  }
  // A change to an answer kept for one employer and its line in the
  // change history go together: once a later change replaced it, the
  // history keeps it as it happened.
  if (
    saved?.action === "employer_answer" &&
    items.some(
      (item) => item.table !== "application_facts_revision" && !unchanged(item),
    )
  ) {
    sql("DELETE FROM needs_you_bulk_undo WHERE id = ?").run(undoId);
    // The facts revision is bookkeeping, not one of the person's rows.
    const rows = items.filter(
      (item) => item.table !== "application_facts_revision",
    );
    return { changed: 0, skipped: rows.length, tables };
  }
  // Reopen an item after its applications and links, before its draft.
  const ordered = [...items].sort(
    (a, b) => RESTORE_ORDER[a.table] - RESTORE_ORDER[b.table],
  );
  const applicationsBefore = new Map(
    items
      .filter((item) => item.table === "applications")
      .map((item) => [Number(item.key.id), item.before]),
  );
  for (const item of ordered) {
    if (same(item.before, item.after)) continue;
    if (item.table === "application_facts_revision") {
      // Withdrawing an answer changes the facts again; the revision only
      // moves forward. Reopenings made for it are withdrawn from forms
      // that have not read it; each form's next review compares the
      // facts it last read with the restored ones.
      if (item.after) withdrawFactsRecheck(store, Number(item.after.revision));
      tables.add(item.table);
      continue;
    }
    if (!unchanged(item)) {
      skipped++;
      continue;
    }
    const before = item.before;
    if (
      before &&
      conflicts(item.table, before, item.after, applicationsBefore)
    ) {
      skipped++;
      continue;
    }
    if (!before) {
      sql(`DELETE FROM ${item.table} WHERE ${where(item.table)}`).run(
        ...KEYS[item.table].map((column) => item.key[column]!),
      );
    } else {
      if (
        item.table === "needs_you" &&
        before.kind === "question" &&
        before.resolved_at === null &&
        item.after?.answer != null
      ) {
        keepAnswerForLaterWork(item.after);
        // Only fields returning to the open question lose their source.
        sql(`UPDATE application_needs_you SET question_context_json =
              NULLIF(json_remove(question_context_json, '$.resolvedByAnswerId'), '{}')
              WHERE task_id = ? AND json_extract(question_context_json, '$.resolvedByAnswerId') IS NOT NULL`).run(
          before.id!,
        );
      }
      const columns = Object.keys(before);
      sql(
        `INSERT INTO ${item.table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})
             ON CONFLICT DO UPDATE SET ${columns.map((column) => `${column} = excluded.${column}`).join(", ")}`,
      ).run(...columns.map((column) => before[column]!));
    }
    tables.add(item.table);
    changed++;
  }
  sql("DELETE FROM needs_you_bulk_undo WHERE id = ?").run(undoId);
  return {
    changed,
    skipped,
    tables,
    alreadyResumed: skipped ? resumed() : 0,
  };
}

export function createJournal(store: JobStore) {
  const { sql } = store;

  // Match the question targets in details(). Earlier attempts remain linked
  // for Apply's answer history, but they are no longer asking the person.
  const waitingQuestion =
    "n.attempt = a.attempt AND a.state IN ('needs_you', 'failed')";
  const where = (table: UndoTable) =>
    KEYS[table].map((column) => `${column} = ?`).join(" AND ");
  const read = (table: UndoTable, key: Row): Row | null =>
    (sql(`SELECT * FROM ${table} WHERE ${where(table)}`).get(
      ...KEYS[table].map((column) => key[column]!),
    ) as Row | undefined) ?? null;
  // The model's review of waiting forms records its own bookkeeping on an
  // application after an answer. That is not later work Undo must protect:
  // withdrawing the answer also withdraws the reopenings its review made.
  const unchanged = (item: UndoItem) => {
    const now = read(item.table, item.key);
    if (item.table !== "applications" || !now || !item.after)
      return same(now, item.after);
    const reviewed = now.answer_recheck_revision != null;
    const strip = (row: Row) => {
      const copy: Row = { ...row };
      delete copy.facts_triaged;
      delete copy.answer_recheck_revision;
      if (reviewed) delete copy.answer_recheck_at;
      return copy;
    };
    return same(strip(now), strip(item.after));
  };
  function hasOpenTwin(before: Row) {
    return !!sql(
      "SELECT 1 FROM needs_you WHERE kind = ? AND answer_key = ? AND country = ? AND site_origin = ? AND resolved_at IS NULL AND id <> ?",
    ).get(
      before.kind!,
      before.answer_key!,
      before.country!,
      before.site_origin!,
      before.id!,
    );
  }

  function keepAnswerForLaterWork(answered: Row) {
    // When only part of a shared answer can be undone, a later edit of the
    // reopened question must not change what a running form already received.
    const moved =
      sql(`SELECT DISTINCT n.application_id FROM application_needs_you n
      JOIN applications a ON a.id = n.application_id
      WHERE n.task_id = ? AND NOT (${waitingQuestion})`).all(answered.id!);
    if (!moved.length) return;
    const columns = Object.keys(answered)
      .filter((key) => key !== "id")
      .join(", ");
    const { lastInsertRowid } = sql(
      `INSERT INTO needs_you (${columns}) SELECT ${columns} FROM needs_you WHERE id = ?`,
    ).run(answered.id!);
    const ids = JSON.stringify(moved.map((row) => row.application_id));
    for (const table of ["application_needs_you", "application_answer_runs"]) {
      sql(`UPDATE ${table} SET task_id = ? WHERE task_id = ?
        AND application_id IN (SELECT value FROM json_each(?))`).run(
        lastInsertRowid,
        answered.id!,
        ids,
      );
    }
  }

  /**
   * A restored row may not take another row's unique place, point at a row
   * that is gone, tie an item to an application that has moved on, or
   * reopen an item nothing waits on any more.
   */
  function conflicts(
    table: UndoTable,
    before: Row,
    after: Row | null,
    applicationsBefore: ReadonlyMap<number, Row | null>,
  ): boolean {
    if (table === "application_instructions") {
      const earlier = applicationsBefore.get(Number(before.application_id));
      return (
        !earlier ||
        !same(read("applications", { id: before.application_id! }), earlier)
      );
    }
    if (table === "application_needs_you") {
      // A source remap keeps the same task and attempt. Even historical
      // links can be restored if unchanged and the site answer is back.
      if (
        after &&
        before.task_id === after.task_id &&
        before.attempt === after.attempt
      )
        return !sql(`SELECT 1 FROM form_answers
          WHERE id = json_extract(?, '$.resolvedByAnswerId')`).get(
          before.question_context_json!,
        );
      const application = read("applications", { id: before.application_id! });
      if (!application || !read("needs_you", { id: before.task_id! }))
        return true;
      // The link returns only to the application as the action found it.
      const earlier = applicationsBefore.get(Number(before.application_id));
      return earlier !== undefined
        ? !same(application, earlier)
        : application.attempt !== before.attempt;
    }
    if (table === "needs_you_drafts")
      return read("needs_you", { id: before.task_id! })?.resolved_at !== null;
    if (table === "form_answers")
      return !!sql(
        "SELECT 1 FROM form_answers WHERE answer_key = ? AND country = ? AND site_origin = ? AND id <> ?",
      ).get(
        before.answer_key!,
        before.country!,
        before.site_origin!,
        before.id!,
      );
    if (table === "needs_you" && before.resolved_at === null) {
      const waiter =
        before.kind === "question"
          ? waitingQuestion
          : "n.attempt <= a.attempt AND a.state IN ('queued', 'running', 'needs_you', 'failed')";
      return (
        hasOpenTwin(before) ||
        !sql(`SELECT 1 WHERE EXISTS (SELECT 1 FROM application_needs_you n
            JOIN applications a ON a.id = n.application_id
            WHERE n.task_id = ? AND ${waiter})
          OR EXISTS (SELECT 1 FROM source_needs_you WHERE task_id = ?)`).get(
          before.id!,
          before.id!,
        )
      );
    }
    if (table === "applications" && before.job_id != null)
      return !sql("SELECT 1 FROM jobs WHERE id = ?").get(before.job_id);
    return false;
  }
  return {
    begin: () => beginJournal({ sql, read }),
    undo: (undoId: number) =>
      undoJournal(
        {
          store,
          sql,
          read,
          unchanged,
          conflicts,
          keepAnswerForLaterWork,
          hasOpenTwin,
          where,
        },
        undoId,
      ),
  };
}

export type Journal = ReturnType<typeof beginJournal>;
