import {
  NeedsYouSelectionQuerySchema,
  type NeedsYouSelectionQuery,
  NeedsYouListQuerySchema,
  type NeedsYouPage,
  type NeedsYouListQuery,
} from "@nestor/contracts";

import { fixedPlan } from "../../shared/statements";
import { liveApplicationWaitsOnItem } from "../../status/status";
import type { JobStore } from "../../shared/store";
import { type Task, toTask } from "./task";
import { totalCap, activeEmployerTasks, selectionFilter } from "./selection";
import type { createTaskReads } from "./task-reads";
import { summarizeEmployerNeedsYouRows } from "../employers/employer-needs-you-summary";

export function createTaskSelection(context: {
  store: JobStore;
  sql: JobStore["sql"];
  counts: ReturnType<typeof createTaskReads>["counts"];
}) {
  const { store, sql, counts } = context;

  return {
    validateSelection(input: NeedsYouSelectionQuery) {
      const { tab, ids, text, kind, employer } =
        NeedsYouSelectionQuerySchema.parse(input);
      const table = tab === "tasks" ? "needs_you t" : "form_answers";
      const existing = selectionFilter(store, { tab });
      const matching = selectionFilter(store, { tab, text, kind, employer });
      const read = ({ where, params }: ReturnType<typeof selectionFilter>) =>
        (
          sql(
            fixedPlan(
              `SELECT id FROM ${table} WHERE id IN (SELECT value FROM json_each(?)) AND ${where}`,
            ),
          ).all(JSON.stringify(ids), ...params) as { id: number }[]
        ).map((row) => row.id);
      return { existingIds: read(existing), matchingIds: read(matching) };
    },

    /** Oldest first: newly arriving cards never insert above the one being answered. */
    list(input: NeedsYouListQuery = {}): NeedsYouPage {
      const { after, limit, kind, group, text, employer } =
        NeedsYouListQuerySchema.parse(input);
      const filter = selectionFilter(store, {
        tab: "tasks",
        text,
        kind,
        employer,
      });
      const where = group
        ? `${filter.where} AND id ${group === "sites" ? "IN" : "NOT IN"} (SELECT task_id FROM source_needs_you)`
        : filter.where;
      const { params } = filter;
      const records = sql(
        fixedPlan(`SELECT t.*, s.id AS source_id, s.label AS source_label, s.url AS source_url,
           w.company AS waiting_company, w.title AS waiting_title,
           (SELECT count(DISTINCT a.id) FROM application_needs_you n
             JOIN applications a ON a.id = n.application_id
             WHERE n.task_id = t.id AND ${liveApplicationWaitsOnItem("t")}) AS waiting_count
         FROM (SELECT * FROM needs_you t WHERE ${where} AND id > ? ORDER BY id LIMIT ?) t
         LEFT JOIN jobs w ON w.id = (SELECT a.job_id FROM application_needs_you n
           JOIN applications a ON a.id = n.application_id
           WHERE n.task_id = t.id AND ${liveApplicationWaitsOnItem("t")}
           ORDER BY a.id LIMIT 1)
         LEFT JOIN source_needs_you n ON n.task_id = t.id
         LEFT JOIN job_sites s ON s.id = n.source_id ORDER BY t.id`),
      ).all(...params, after, limit + 1) as Task[];
      const rows = records.slice(0, limit).map(toTask);
      const countsNow = counts();
      const employerSummaries = summarizeEmployerNeedsYouRows(
        activeEmployerTasks(store),
      );
      const total =
        text || group || employer.trim()
          ? (
              sql(
                fixedPlan(
                  `SELECT count(*) AS n FROM (SELECT id FROM needs_you t WHERE ${where} LIMIT ?)`,
                ),
              ).get(...params, totalCap + 1) as { n: number }
            ).n
          : kind
            ? countsNow[kind]
            : countsNow.question +
              countsNow.sign_in +
              countsNow.captcha +
              countsNow.mfa +
              countsNow.other;
      return {
        rows,
        nextCursor: records.length > limit ? rows.at(-1)!.id : null,
        total: Math.min(total, totalCap),
        totalCapped: total > totalCap,
        counts: countsNow,
        employerSummaries,
      };
    },
  };
}
