import type { DailyRunReport } from "@nestor/contracts";
import type { createDailyPreparation } from "./preparation";
import type { JobStore } from "../shared/store";
import { toIso } from "../shared/to-iso";
import { type CycleRow, toCycle } from "./records";

/** What a day's run did, for its report. */
export function createDailyRunReport(
  store: JobStore,
  { preparation }: { preparation: ReturnType<typeof createDailyPreparation> },
) {
  const { sql } = store;

  return {
    readReport({
      cycleId,
      state: filter,
      offset = 0,
      preparationOffset = 0,
      limit = 25,
    }: {
      cycleId?: string | undefined;
      state?: keyof DailyRunReport["current"] | undefined;
      offset?: number;
      preparationOffset?: number | undefined;
      limit?: number;
    } = {}): DailyRunReport | null {
      const cycle = sql(
        `SELECT *, rowid AS sequence FROM daily_run_cycles
         ${cycleId === undefined ? "" : "WHERE id = ?"}
         ORDER BY started_at DESC, rowid DESC LIMIT 1`,
      ).get(...(cycleId === undefined ? [] : [cycleId])) as
        | (CycleRow & { sequence: number })
        | undefined;
      if (!cycle) return null;
      const adjacent = (older: boolean) => {
        const order = older ? "DESC" : "ASC";
        const neighbor = sql(
          `SELECT id FROM daily_run_cycles
           WHERE (started_at, rowid) ${older ? "<" : ">"} (?, ?)
           ORDER BY started_at ${order}, rowid ${order} LIMIT 1`,
        ).get(cycle.started_at, cycle.sequence);
        return neighbor ? String(neighbor.id) : null;
      };
      // Empty sets yield NULL. Only label a form parked if it has an
      // outstanding step and the person parked every outstanding step.
      const state = `CASE WHEN a.posting_closed = 1 THEN 'closed'
                     WHEN a.state='needs_you' AND (a.disposition IS NULL OR a.disposition='blocked')
                       AND (SELECT MIN(t.parked_at IS NOT NULL)
                            FROM application_needs_you n JOIN needs_you t ON t.id=n.task_id
                            WHERE n.application_id=a.id AND t.resolved_at IS NULL)
                       THEN 'parked'
                     ELSE COALESCE(a.disposition, a.state) END`;
      const linked = `FROM daily_run_applications d
                      JOIN applications a ON a.id = d.application_id
                      JOIN jobs j ON j.id = a.job_id WHERE d.cycle_id = ?`;
      const current: DailyRunReport["current"] = {};
      let total = 0;
      let sentAfterRun = 0;
      for (const row of sql(
        `SELECT ${state} AS outcome, COUNT(*) AS n,
                COUNT(*) FILTER (WHERE a.submitted_at > ?) AS sentLater
         ${linked} GROUP BY outcome`,
      ).all(cycle.finished_at, cycle.id) as {
        outcome: keyof typeof current;
        n: number;
        sentLater: number;
      }[]) {
        total += row.n;
        current[row.outcome] = row.n;
        if (row.outcome === "submitted") sentAfterRun = row.sentLater;
      }
      // A send made during the run can be confirmed only after it, for
      // example an uncertain send the person settled later. It keeps its send
      // time, so it is neither in sentAfterRun nor in the recorded sentCount.
      // The earliest ledger confirmation wins over a later re-check.
      let confirmedAfterRun = 0;
      if (cycle.finished_at !== null && current.submitted) {
        for (const row of sql(
          `SELECT a.submission_outcome_json AS receipt,
             (SELECT json_group_array(COALESCE(json_extract(so.value, '$.verifiedAt'),
                                               json_extract(so.value, '$.attemptedAt')))
              FROM send_outcomes so
              WHERE so.job_id = CAST(a.job_id AS TEXT) AND json_valid(so.value)
                AND json_extract(so.value, '$.outcome') = 'submitted') AS confirmations
           ${linked} AND ${state} = 'submitted' AND a.submitted_at <= ?`,
        ).all(cycle.id, cycle.finished_at) as {
          receipt: string | null;
          /** JSON array of every submitted receipt time for the job. */
          confirmations: string | null;
        }[]) {
          const times = (JSON.parse(row.confirmations ?? "[]") as unknown[])
            .map((at) => (typeof at === "string" ? Date.parse(at) : Number.NaN))
            .filter(Number.isFinite);
          let confirmed = times.length ? Math.min(...times) : Number.NaN;
          if (!times.length && row.receipt) {
            try {
              const receipt = JSON.parse(row.receipt) as {
                verifiedAt?: unknown;
                attemptedAt?: unknown;
              };
              const at = receipt.verifiedAt ?? receipt.attemptedAt;
              if (typeof at === "string") confirmed = Date.parse(at);
            } catch {
              // A malformed projection has no confirmation time to report.
            }
          }
          if (confirmed > cycle.finished_at) confirmedAfterRun++;
        }
      }
      // A shared question has a link per form, sometimes even per field.
      // Keep parked tasks separate and never count a receipt check as a question.
      const attention = sql(
        `SELECT COUNT(DISTINCT a.id) FILTER (WHERE t.parked_at IS NULL) AS applications,
           COUNT(DISTINCT t.id) FILTER (WHERE t.parked_at IS NULL AND t.kind='question' AND t.input<>'file') AS questions,
           COUNT(DISTINCT t.id) FILTER (WHERE t.parked_at IS NULL AND t.kind='question' AND t.input='file') AS files,
           COUNT(DISTINCT t.id) FILTER (WHERE t.parked_at IS NULL AND t.kind<>'question') AS browserSteps,
           COUNT(DISTINCT t.id) FILTER (WHERE t.parked_at IS NOT NULL) AS parked
         FROM daily_run_applications d
         JOIN applications a ON a.id=d.application_id
         JOIN application_needs_you n ON n.application_id=a.id
         JOIN needs_you t ON t.id=n.task_id
         WHERE d.cycle_id=? AND a.state='needs_you' AND a.posting_closed=0
           AND (a.disposition IS NULL OR a.disposition='blocked') AND t.resolved_at IS NULL`,
      ).get(cycle.id) as DailyRunReport["attention"];
      // Application identity stays stable while an answer or a receipt changes
      // its state. Paging by status would skip or repeat rows during recovery.
      const rows = sql(
        `SELECT a.id, a.job_id AS jobId, j.title, j.company, j.location,
          ${state} AS state, a.updated_at AS updatedAt, a.error ${linked}
         ${filter ? `AND ${state} = ?` : ""}
         ORDER BY d.application_id LIMIT ? OFFSET ?`,
      ).all(cycle.id, ...(filter ? [filter] : []), limit, offset) as Array<
        Omit<DailyRunReport["applications"][number], "updatedAt"> & {
          updatedAt: number;
        }
      >;
      return {
        cycle: toCycle(cycle),
        search:
          (sql(
            "SELECT added, merged, already_saved AS alreadySaved FROM searches WHERE id = ?",
          ).get(cycle.search_id) as DailyRunReport["search"] | undefined) ??
          null,
        preparation: preparation.report(
          cycle.id,
          cycle.shortlisted_count - Math.max(total, cycle.applied_count),
          preparationOffset,
          limit,
        ),
        previousCycleId: adjacent(true),
        nextCycleId: adjacent(false),
        current,
        sentAfterRun,
        confirmedAfterRun,
        attention,
        total,
        applications: rows.map((row) => ({
          ...row,
          updatedAt: toIso(row.updatedAt),
        })),
      };
    },
  };
}
