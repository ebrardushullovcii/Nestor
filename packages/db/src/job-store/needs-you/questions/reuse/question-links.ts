import { type RequestNeedsYouInput } from "@nestor/contracts";
import type { JobStore } from "../../../shared/store";

export function createQuestionLinks(context: { sql: JobStore["sql"] }) {
  const { sql } = context;

  const link = (
    input: RequestNeedsYouInput,
    taskId: number,
    shared = false,
  ) => {
    // Keep the answered association when a genuinely refused write needs a
    // new task for this field. It remains an application-local answer source.
    sql(`INSERT OR IGNORE INTO application_needs_you(application_id,attempt,field_key,task_id,question_context_json)
      SELECT n.application_id,n.attempt,n.field_key || ':answered:' || n.task_id,n.task_id,n.question_context_json
      FROM application_needs_you n JOIN needs_you t ON t.id=n.task_id
      WHERE n.application_id=? AND n.field_key=? AND n.task_id<>? AND t.answer IS NOT NULL`).run(
      input.applicationId,
      input.fieldKey,
      taskId,
    );
    return sql(
      `INSERT INTO application_needs_you (application_id, attempt, field_key, task_id, question_context_json)
     VALUES (?, ?, ?, ?, ?) ON CONFLICT(application_id, field_key) DO UPDATE SET
       attempt = excluded.attempt, task_id = excluded.task_id,
       question_context_json = CASE WHEN excluded.task_id = application_needs_you.task_id
         THEN COALESCE(application_needs_you.question_context_json, excluded.question_context_json)
         ELSE excluded.question_context_json END`,
    ).run(
      input.applicationId,
      input.attempt,
      input.fieldKey,
      taskId,
      // The lead remains editable. Keep each additional field's own
      // wording, site and reason, including automatic same-key matches.
      shared || input.existingQuestionId === taskId
        ? JSON.stringify({
            prompt: input.prompt,
            key: input.key,
            siteOrigin: input.scope.siteOrigin,
            country: input.scope.country,
            options: input.options,
            reusePrompt: input.reusePrompt ? 1 : 0,
            askReasonJson: input.askReason
              ? JSON.stringify(input.askReason)
              : null,
          })
        : null,
    );
  };
  return { link };
}
