import type { createNeedsYouBulk } from "../workbench/workbench";
import {
  SaveNeedsYouDraftInputSchema,
  type NeedsYouDetails,
  type SaveNeedsYouDraftInput,
  type SaveNeedsYouDraftResult,
} from "@nestor/contracts";
import type { createPriorRoleDecisions } from "../employers/prior-role-decisions";
import { liveApplicationWaitsOnItem } from "../../status/status";
import type { JobStore } from "../../shared/store";
import { toTask } from "../cards/task";
import { readNeedsYouDraft } from "../cards/draft";
import type { createTaskReads } from "../cards/task-reads";

export function createQuestionDetails(context: {
  get: ReturnType<typeof createTaskReads>["get"];
  sql: JobStore["sql"];
  priorDecisions: ReturnType<typeof createPriorRoleDecisions>;
  bulk: ReturnType<typeof createNeedsYouBulk>;
  store: JobStore;
  changed: () => void;
}) {
  const { get, sql, priorDecisions, bulk, store, changed } = context;

  return {
    details(id: number): NeedsYouDetails | null {
      const task = get(id);
      if (!task || task.resolved_at !== null) return null;
      // A browser step's page check is pending for each application whose
      // current attempt was handed back and not yet claimed by Apply.
      const rows =
        sql(`SELECT DISTINCT a.id, a.job_id AS jobId, j.title, j.company, j.location, COALESCE(a.disposition,a.state) AS state,
          (t.kind <> 'question' AND a.state='needs_you' AND d.access_recheck IS 2) AS checkPending
        FROM application_needs_you n JOIN needs_you t ON t.id = n.task_id
        JOIN applications a ON a.id = n.application_id JOIN jobs j ON j.id = a.job_id
        LEFT JOIN application_details d ON d.application_id = a.id AND d.attempt = a.attempt
        WHERE n.task_id = +? AND ${liveApplicationWaitsOnItem("t")}
        ORDER BY a.id`).all(id) as Array<
          Omit<NeedsYouDetails["applications"][number], "checkPending"> & {
            checkPending: number;
          }
        >;
      const applications: NeedsYouDetails["applications"] = rows.map(
        ({ checkPending, ...application }) =>
          checkPending ? { ...application, checkPending: true } : application,
      );
      const draft = sql(
        "SELECT answer, remember, revision, workbench_json FROM needs_you_drafts WHERE task_id = ?",
      ).get(id);
      const prior =
        task.kind === "question"
          ? priorDecisions
              .forQuestions([
                {
                  ...task,
                  fields: sql(`SELECT DISTINCT j.company,
                        json_extract(n.question_context_json, '$.options') AS options_json
                      FROM application_needs_you n JOIN needs_you t ON t.id = n.task_id
                      JOIN applications a ON a.id = n.application_id
                      JOIN jobs j ON j.id = a.job_id
                      WHERE n.task_id = +? AND ${liveApplicationWaitsOnItem("t")}`).all(
                    id,
                  ) as Array<{
                    company: string;
                    options_json: string | null;
                  }>,
                },
              ])
              .get(id)
          : undefined;
      return {
        task: bulk.withEligibilityChoice(toTask(task)),
        applications,
        ...(applications.some((application) => application.checkPending)
          ? { checkPending: true }
          : {}),
        ...(prior?.length ? { priorDecisions: prior } : {}),
        draft: draft ? readNeedsYouDraft(draft) : null,
      };
    },
    saveDraft(input: SaveNeedsYouDraftInput): SaveNeedsYouDraftResult {
      const value = SaveNeedsYouDraftInputSchema.parse(input);
      return store.transaction(() => {
        const task = get(value.id);
        const draft = sql(
          "SELECT revision FROM needs_you_drafts WHERE task_id = ?",
        ).get(value.id) as { revision: number } | undefined;
        const revision = draft?.revision ?? 0;
        if (
          !task ||
          task.resolved_at !== null ||
          task.kind !== "question" ||
          revision !== value.revision
        )
          return { saved: false, revision };
        // A cleared Workbench answer releases any pending recheck. All items
        // can also save a scope choice before the person starts typing.
        if (value.workbench && !value.answer.trim()) {
          sql("DELETE FROM needs_you_drafts WHERE task_id=?").run(value.id);
          if (draft) changed();
          return { saved: true, revision: 0 };
        }
        sql(`INSERT INTO needs_you_drafts(task_id,answer,remember,revision,workbench_json) VALUES(?,?,?,?,?)
          ON CONFLICT(task_id) DO UPDATE SET answer=excluded.answer,remember=excluded.remember,revision=excluded.revision,workbench_json=excluded.workbench_json`).run(
          value.id,
          value.answer,
          value.remember ? 1 : 0,
          revision + 1,
          value.workbench ? JSON.stringify(value.workbench) : null,
        );
        return { saved: true, revision: revision + 1 };
      });
    },
  };
}
