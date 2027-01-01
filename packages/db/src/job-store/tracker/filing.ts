import {
  TrackerFilterSchema,
  type TrackerFilterInput,
  type TrackerSort,
  type TrackerView,
} from "@nestor/contracts";
import type { createRowUndo } from "../shared/row-undo";
import type { JobStore } from "../shared/store";
import { UNSENT, LANE_SQL } from "./filter-sql";
import type { createTrackerNotices } from "./notices";

/** Archive, tags and saved views. */
export function createTrackerFiling(
  store: JobStore,
  {
    undo,
    changed,
  }: {
    undo: ReturnType<typeof createRowUndo>;
    changed: ReturnType<typeof createTrackerNotices>["changed"];
  },
) {
  const { sql } = store;

  function views(): { views: TrackerView[] } {
    return {
      views: (
        sql("SELECT * FROM tracker_views ORDER BY name").all() as {
          id: number;
          name: string;
          filter_json: string;
          sort: TrackerSort;
        }[]
      ).map((row) => ({
        id: row.id,
        name: row.name,
        filter: TrackerFilterSchema.parse(JSON.parse(row.filter_json)),
        sort: row.sort,
      })),
    };
  }

  return {
    views,

    /**
     * Archives inactive rows (ended without sending, or closed as
     * `rejected`/`withdrawn`/`no_reply`) out of the active queue while
     * strictly preserving receipts, history, and artifacts, or restores
     * archived rows. Where a row stands is read from the one rule either
     * way. A row Apply still holds (queued, running or sending) is never
     * archived under the worker: Stop ends it first.
     */
    setArchived(ids: readonly number[], archived: boolean) {
      return store.transaction(() => {
        const current = archived
          ? (sql(
              `SELECT t.job_id FROM tracker t JOIN jobs j ON j.id = t.job_id
               LEFT JOIN applications a ON a.job_id = t.job_id
               WHERE t.job_id IN (SELECT value FROM json_each(?))
                 AND t.archived_at IS NULL
                 AND (t.status IN ('rejected', 'withdrawn', 'no_reply')
                   OR (t.status IN ${UNSENT} AND ${LANE_SQL} = 'not_sent'
                     AND (a.id IS NULL OR a.state NOT IN ('queued', 'running', 'submitting'))))`,
            ).all(JSON.stringify(ids)) as { job_id: number }[])
          : (sql(
              `SELECT job_id FROM tracker
               WHERE job_id IN (SELECT value FROM json_each(?))
                 AND archived_at IS NOT NULL`,
            ).all(JSON.stringify(ids)) as { job_id: number }[]);
        const change = undo.begin();
        const at = archived ? Date.now() : null;
        for (const row of current) {
          change.capture({ table: "tracker", job_id: row.job_id });
          // An application that ended is stored as not sent with its
          // archive: Apply taking it up again looks for that status to
          // bring the row back, so no archived row is ever worked on unseen.
          sql(
            archived
              ? `UPDATE tracker SET archived_at = ?,
                   status = CASE WHEN status = 'applying' THEN 'not_sent' ELSE status END
                 WHERE job_id = ?`
              : "UPDATE tracker SET archived_at = ? WHERE job_id = ?",
          ).run(at, row.job_id);
          if (archived) {
            for (const run of sql(
              `SELECT r.id FROM application_answer_runs r JOIN applications a ON a.id = r.application_id
               WHERE a.job_id = ? AND r.dismissed = 0`,
            ).all(row.job_id)) {
              change.capture({
                table: "application_answer_runs",
                id: Number(run.id),
              });
            }
            sql(
              `UPDATE application_answer_runs SET dismissed = 1
               WHERE dismissed = 0 AND application_id IN (
                 SELECT id FROM applications WHERE job_id = ?
               )`,
            ).run(row.job_id);
          }
        }
        const receipt = change.finish();
        if (current.length) {
          changed(current.map((row) => row.job_id));
        }
        return { changed: current.length, ...receipt };
      });
    },

    setTags(
      ids: readonly number[],
      add: readonly string[],
      remove: readonly string[],
    ) {
      return store.transaction(() => {
        const json = JSON.stringify(ids);
        const change = undo.begin();
        for (const job_id of new Set(ids))
          for (const tag of new Set([...add, ...remove]))
            change.capture({ table: "tracker_tags", job_id, tag });
        let changes = 0;
        for (const tag of add)
          changes += Number(
            sql(
              `INSERT OR IGNORE INTO tracker_tags (tag, job_id)
               SELECT ?, job_id FROM tracker WHERE job_id IN (SELECT value FROM json_each(?))`,
            ).run(tag, json).changes,
          );
        for (const tag of remove)
          changes += Number(
            sql(
              "DELETE FROM tracker_tags WHERE tag = ? AND job_id IN (SELECT value FROM json_each(?))",
            ).run(tag, json).changes,
          );
        if (changes > 0) changed([...ids]);
        return { changed: changes, ...change.finish() };
      });
    },

    tags() {
      return {
        tags: sql(
          "SELECT tag, count(*) AS count FROM tracker_tags GROUP BY tag ORDER BY tag",
        ).all() as { tag: string; count: number }[],
      };
    },

    saveView(name: string, filter: TrackerFilterInput, sort: TrackerSort) {
      const normalized = TrackerFilterSchema.parse(filter);
      return store.transaction(() => {
        const change = undo.begin();
        const existing = views().views.find((view) => view.name === name);
        if (existing)
          change.capture({ table: "tracker_views", id: existing.id });
        sql(`INSERT INTO tracker_views (name, filter_json, sort) VALUES (?, ?, ?)
          ON CONFLICT (name) DO UPDATE SET filter_json = excluded.filter_json, sort = excluded.sort`).run(
          name,
          JSON.stringify(normalized),
          sort,
        );
        const view = views().views.find((view) => view.name === name)!;
        if (!existing)
          change.capture({ table: "tracker_views", id: view.id }, null);
        const result = { ...view, ...change.finish() };
        changed([]);
        return result;
      });
    },

    deleteView(id: number) {
      return store.transaction(() => {
        const change = undo.begin();
        change.capture({ table: "tracker_views", id });
        const deleted =
          Number(
            sql("DELETE FROM tracker_views WHERE id = ?").run(id).changes,
          ) > 0;
        const result = { deleted, ...change.finish() };
        if (deleted) changed([]);
        return result;
      });
    },
  };
}
