import { applicationListPage } from "./application-list-page";
import { type ApplicationRow } from "@nestor/contracts";
import type { SQLInputValue } from "node:sqlite";
import { APPLICATION_AWAITS_APPROVAL } from "../../status/shortlist-status";
import { DEFAULT_RESUME_LEVEL_IS_AGGRESSIVE } from "../../resumes/resumes";
import { type Row, COLUMNS } from "./application-rows";
import { loadClaimableWorkCache } from "../queue/claimable-work";
import type { ApplicationContext } from "../preparation/application-context";
export function applicationLists(
  context: Pick<ApplicationContext, "store" | "sql" | "changed" | "toRows">,
) {
  const { store, sql, changed, toRows } = context;
  return {
    /** A crash in preparation is retryable; an interrupted send requires proof. */
    recoverPreparation(): void {
      store.transaction(() => {
        const result = sql(
          "UPDATE applications SET state = 'queued', updated_at = ? WHERE state = 'running'",
        ).run(Date.now());
        if (result.changes) changed();
      });
    },

    /** Leave answered forms queued. Their next attempt can pick up a new approval. */
    unstartedAwaitingApproval(
      changedJobIds: readonly number[] | null,
    ): number[] {
      const filter =
        changedJobIds === null
          ? ""
          : "AND a.job_id IN (SELECT value FROM json_each(?))";
      return sql(`SELECT a.id FROM applications a JOIN jobs j ON j.id=a.job_id
          WHERE a.state='queued' AND a.attempt=0 AND a.posting_closed=0
            AND a.disposition IS NULL AND a.submitted_at IS NULL
            ${filter} AND ${APPLICATION_AWAITS_APPROVAL}`)
        .all(...(changedJobIds === null ? [] : [JSON.stringify(changedJobIds)]))
        .map((row) => Number(row.id));
    },

    /** A prepared form is tied to its own attachment. Earlier attempts are history. */
    preparedForResumeReview(changedJobIds: readonly number[] | null) {
      const filter =
        changedJobIds === null
          ? ""
          : "AND a.job_id IN (SELECT value FROM json_each(?))";
      const attachment =
        "COALESCE(d.resume_artifact_json,h.resume_artifact_json)";
      return sql(`SELECT a.id, a.job_id AS jobId, a.attempt
        FROM applications a
        LEFT JOIN resumes r ON r.job_id=a.job_id
        LEFT JOIN application_details d ON d.application_id=a.id AND d.attempt=a.attempt
        LEFT JOIN application_resume_archive h ON h.application_id=a.id AND h.attempt=a.attempt
        WHERE a.state='ready' AND a.posting_closed=0 AND a.disposition IS NULL AND a.submitted_at IS NULL
          ${filter}
          AND (r.level='aggressive' OR (r.job_id IS NULL AND ${DEFAULT_RESUME_LEVEL_IS_AGGRESSIVE})
            OR CASE WHEN json_valid(${attachment}) THEN json_extract(${attachment},'$.level')='aggressive' END)`).all(
        ...(changedJobIds === null ? [] : [JSON.stringify(changedJobIds)]),
      ) as {
        id: number;
        jobId: number;
        attempt: number;
      }[];
    },

    listWorkInState(
      state: ApplicationRow["state"],
      limit: number | null = null,
    ): ApplicationRow[] {
      const where =
        state === "closed"
          ? "a.posting_closed = 1"
          : "a.state = ? AND a.posting_closed <> 1";
      const params: SQLInputValue[] = state === "closed" ? [] : [state];
      if (limit === null || limit < 0) {
        return toRows(
          sql(`SELECT ${COLUMNS} FROM applications a JOIN jobs j ON j.id = a.job_id
          WHERE ${where} ORDER BY a.updated_at, a.id`).all(...params) as Row[],
        );
      }
      return toRows(
        sql(`SELECT ${COLUMNS} FROM applications a JOIN jobs j ON j.id = a.job_id
        WHERE ${where} ORDER BY a.updated_at, a.id LIMIT ?`).all(
          ...params,
          limit,
        ) as Row[],
      );
    },

    hasActiveExecution(): boolean {
      const cache = loadClaimableWorkCache(store);
      if (cache.hasActiveExecution === undefined) {
        const row = sql(`SELECT (
          EXISTS(SELECT 1 FROM applications a JOIN jobs j ON j.id = a.job_id
            WHERE a.state = 'running' AND a.posting_closed <> 1)
          OR EXISTS(SELECT 1 FROM applications a JOIN jobs j ON j.id = a.job_id
            WHERE a.state = 'submitting' AND a.posting_closed <> 1)
        ) AS active`).get() as { active: number } | undefined;
        cache.hasActiveExecution = Boolean(row?.active);
      }
      return cache.hasActiveExecution;
    },

    /** How many applications sit in each state; for diagnostics. */
    stateCounts(): Partial<Record<ApplicationRow["state"], number>> {
      return Object.fromEntries(
        (
          sql(
            "SELECT CASE WHEN posting_closed=1 THEN 'closed' ELSE state END AS state, COUNT(*) AS n FROM applications GROUP BY CASE WHEN posting_closed=1 THEN 'closed' ELSE state END",
          ).all() as { state: ApplicationRow["state"]; n: number }[]
        ).map((row) => [row.state, row.n]),
      );
    },
    ...applicationListPage(context),
  };
}
