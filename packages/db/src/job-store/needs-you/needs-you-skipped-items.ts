import {
  NEEDS_YOU_TRIAGE_COMMANDS,
  type NeedsYouTriageCommandInput,
  type NeedsYouTriageCommandOutput,
} from "@nestor/contracts";
import { APPLICATION_NOT_ARCHIVED } from "../status/status";
import type { JobStore } from "../shared/store";
import { invalidateEmployerFits } from "../fit/employer-fits";
import type { createJournal } from "./needs-you-journal";
import {
  type NeedsYouBulkDeps,
  SKIPPED_IN_NEEDS_YOU,
} from "./needs-you-bulk-context";
import type { createAnswerJournal } from "./needs-you-answer-journal";
export function createSkippedItems(context: {
  store: JobStore;
  sql: JobStore["sql"];
  journal: ReturnType<typeof createJournal>;
  captureTasks: ReturnType<typeof createAnswerJournal>["captureTasks"];
  deps: NeedsYouBulkDeps;
}) {
  const { store, sql, journal, captureTasks, deps } = context;

  function skip(
    input: NeedsYouTriageCommandInput<"skip_needs_you">,
  ): NeedsYouTriageCommandOutput<"skip_needs_you"> {
    const { taskIds } =
      NEEDS_YOU_TRIAGE_COMMANDS.skip_needs_you.input.parse(input);
    return store.transaction(() => {
      const ids = JSON.stringify(taskIds);
      // Only what the card holds now (as openLinks): an open item and the
      // attempt it was asked in. A resolved item, or a link from an earlier
      // attempt, never stops a newer attempt of the same application.
      const applications = sql(`SELECT DISTINCT a.id, a.state, a.posting_closed,
          CASE
            WHEN a.submission_outcome_json IS NULL THEN 0
            WHEN NOT json_valid(a.submission_outcome_json) THEN 1
            ELSE COALESCE(json_extract(a.submission_outcome_json, '$.outcome'), 'outcome_uncertain') <> 'not_submitted'
          END AS sent, j.company
        FROM application_needs_you n
        JOIN needs_you t ON t.id = n.task_id AND t.resolved_at IS NULL
        JOIN applications a ON a.id = n.application_id AND n.attempt = a.attempt
        JOIN jobs j ON j.id = a.job_id
        WHERE n.task_id IN (SELECT value FROM json_each(?)) AND a.submitted_at IS NULL AND ${APPLICATION_NOT_ARCHIVED}
          AND a.state IN ('queued', 'running', 'submitting', 'needs_you', 'failed')`).all(
        ids,
      ) as Array<{
        id: number;
        state: string;
        posting_closed: number;
        sent: number;
        company: string;
      }>;
      // A run at work (including a browser step currently Checking… in the
      // background, whose application is in `running`) keeps going; a form
      // that may already have been sent waits for its proof; a closed posting
      // is archived, not skipped.
      const skippable = applications.filter(
        (a) =>
          !["running", "submitting"].includes(a.state) &&
          !a.sent &&
          !a.posting_closed,
      );
      const appIds = JSON.stringify(skippable.map((a) => a.id));
      const affected = (
        sql(`SELECT DISTINCT task_id AS id FROM application_needs_you
          WHERE application_id IN (SELECT value FROM json_each(?))
          UNION SELECT value FROM json_each(?)`).all(appIds, ids) as {
          id: number;
        }[]
      ).map((row) => row.id);
      const openBefore = (
        sql(
          "SELECT count(*) AS n FROM needs_you WHERE id IN (SELECT value FROM json_each(?)) AND resolved_at IS NULL",
        ).get(JSON.stringify(affected)) as { n: number }
      ).n;
      const entry = journal.begin();
      captureTasks(entry, affected);
      entry.captureWhere(
        "application_needs_you",
        "application_id IN (SELECT value FROM json_each(?))",
        [appIds],
      );
      const now = Date.now();
      for (const application of skippable) {
        sql(`UPDATE applications SET state = 'stopped', disposition = 'skipped', error = ?,
          updated_at = ?, answer_recheck_at = NULL WHERE id = ?`).run(
          SKIPPED_IN_NEEDS_YOU,
          now,
          application.id,
        );
        sql("DELETE FROM application_needs_you WHERE application_id = ?").run(
          application.id,
        );
      }
      // An item nothing else waits on closes (the link triggers close most);
      // a job site's sign-in stays.
      sql(`UPDATE needs_you SET resolved_at = ? WHERE id IN (SELECT value FROM json_each(?))
        AND resolved_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM application_needs_you n JOIN applications a ON a.id = n.application_id
          WHERE n.task_id = needs_you.id AND n.attempt = a.attempt
            AND a.state IN ('queued', 'running', 'submitting', 'needs_you', 'failed'))
        AND NOT EXISTS (SELECT 1 FROM source_needs_you s WHERE s.task_id = needs_you.id)`).run(
        now,
        JSON.stringify(affected),
      );
      sql(`DELETE FROM needs_you_drafts WHERE task_id IN (SELECT value FROM json_each(?))
        AND EXISTS (SELECT 1 FROM needs_you t WHERE t.id = task_id AND t.resolved_at IS NOT NULL)`).run(
        JSON.stringify(affected),
      );
      const openAfter = (
        sql(
          "SELECT count(*) AS n FROM needs_you WHERE id IN (SELECT value FROM json_each(?)) AND resolved_at IS NULL",
        ).get(JSON.stringify(affected)) as { n: number }
      ).n;
      for (const company of new Set(skippable.map((a) => a.company)))
        invalidateEmployerFits(store, company);
      deps.changed();
      return {
        skipped: skippable.length,
        closedItems: openBefore - openAfter,
        kept: applications.length - skippable.length,
        undoId: entry.finish("skip"),
      };
    });
  }
  return { skip };
}
