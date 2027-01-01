import { type NeedsYouTask } from "@nestor/contracts";
import {
  NEEDS_YOU_ITEM_IS_OPEN_WORK,
  liveApplicationWaitsOnItem,
} from "../../../status/status";
import type { JobStore } from "../../../shared/store";
import { type Task, toTask } from "../../cards/task";
import { NOT_ELIGIBILITY_CONFLICT_CONFIRM } from "../../answers/saved/answer-facts-snapshot";

export function createApplicationQuestions(context: { sql: JobStore["sql"] }) {
  const { sql } = context;

  return {
    forApplication(id: number): NeedsYouTask[] {
      return (
        sql(`SELECT DISTINCT t.* FROM application_needs_you n
        JOIN applications a ON a.id = n.application_id AND a.attempt = n.attempt
        JOIN needs_you t ON t.id = n.task_id
        WHERE a.id = ? AND t.resolved_at IS NULL ORDER BY t.id`).all(
          id,
        ) as Task[]
      ).map(toTask);
    },
    /** Outstanding facts are kept across attempts until the model or person settles them. */
    openFactQuestions(applicationId: number) {
      const rows =
        sql(`SELECT t.*, n.field_key, MAX(n.attempt) AS latest_attempt,
          COALESCE(json_extract(n.question_context_json, '$.prompt'), t.prompt) AS field_prompt,
          COALESCE(json_extract(n.question_context_json, '$.key'), t.answer_key) AS field_answer_key,
          COALESCE(json_extract(n.question_context_json, '$.siteOrigin'), t.site_origin) AS field_origin,
          COALESCE(json_extract(n.question_context_json, '$.country'), t.country) AS field_country,
          COALESCE(
            json_extract(n.question_context_json, '$.askReasonJson'),
            t.ask_reason_json
          ) AS field_ask_reason_json
        FROM application_needs_you n
        JOIN needs_you t ON t.id=n.task_id WHERE n.application_id=?
        AND t.kind='question' AND t.input<>'file' AND t.resolved_at IS NULL
        AND ${NOT_ELIGIBILITY_CONFLICT_CONFIRM}
        GROUP BY t.id, CASE WHEN n.question_context_json IS NOT NULL THEN n.field_key END
        ORDER BY t.id, n.field_key`).all(applicationId) as (Task & {
          field_key: string;
          field_prompt: string;
          field_answer_key: string;
          field_origin: string;
          field_country: string;
          field_ask_reason_json: string | null;
        })[];
      return rows.map((row) => ({
        fieldKey: row.field_key,
        task: toTask({
          ...row,
          prompt: row.field_prompt,
          answer_key: row.field_answer_key,
          site_origin: row.field_origin,
          country: row.field_country,
          ask_reason_json: row.field_ask_reason_json,
        }),
      }));
    },
    /** Open questions from every posting, in their original wording. */
    openQuestions() {
      const tasks = (
        sql(
          `SELECT * FROM needs_you t
           WHERE t.kind='question' AND t.input<>'file' AND t.resolved_at IS NULL
             AND ${NEEDS_YOU_ITEM_IS_OPEN_WORK} AND ${NOT_ELIGIBILITY_CONFLICT_CONFIRM}
           ORDER BY t.id`,
        ).all() as Task[]
      ).map((row) => {
        const {
          id,
          prompt,
          input,
          options,
          scope,
          answerScope,
          profileTarget,
          factKey,
          sameAsTaskId,
          askReason,
        } = toTask(row);
        const eligibility = askReason?.eligibilityContext;
        const country = eligibility?.country || scope.country;
        return {
          id,
          prompt,
          input,
          options,
          siteOrigin: scope.siteOrigin,
          ...(country ? { country } : {}),
          ...(eligibility ? { eligibilityKind: eligibility.kind } : {}),
          ...(askReason?.roleSpecific ? { roleSpecific: true } : {}),
          ...(answerScope ? { answerScope } : {}),
          ...(profileTarget ? { profileTarget } : {}),
          ...(factKey ? { factKey } : {}),
          ...(sameAsTaskId ? { sameAsTaskId } : {}),
          applications: [] as Array<{
            id: number;
            jobId: number;
            title: string;
            company: string;
            location: string;
          }>,
        };
      });
      const byId = new Map(tasks.map((task) => [task.id, task]));
      const links =
        sql(`SELECT DISTINCT t.id AS taskId, a.id, a.job_id AS jobId, j.title, j.company, j.location
        FROM needs_you t JOIN application_needs_you n ON n.task_id=t.id
        JOIN applications a ON a.id=n.application_id JOIN jobs j ON j.id=a.job_id
        WHERE t.kind='question' AND t.input<>'file'
          AND ${liveApplicationWaitsOnItem("t")} AND ${NOT_ELIGIBILITY_CONFLICT_CONFIRM}
        ORDER BY t.id, a.id`).all() as Array<{
          taskId: number;
          id: number;
          jobId: number;
          title: string;
          company: string;
          location: string;
        }>;
      for (const { taskId, ...application } of links)
        byId.get(taskId)?.applications.push(application);
      return tasks;
    },
  };
}
