import {
  EFFECTIVE_ANSWER,
  EFFECTIVE_EMPLOYER_SCOPE,
  EMPLOYER_ANSWER_EDIT_JOIN,
} from "../../employers/employer-answer-edits";
import { APPLICATION_NOT_ARCHIVED } from "../../../status/status";
import type { JobStore } from "../../../shared/store";

export function createApplicationFieldAnswers(context: {
  sql: JobStore["sql"];
  store: JobStore;
  changed: () => void;
}) {
  const { sql, store, changed } = context;

  return {
    /** Whether this application's current attempt still waits on this field. */
    waitsOn(applicationId: number, fieldKey: string): boolean {
      return !!sql(`SELECT 1 FROM application_needs_you n JOIN needs_you t ON t.id=n.task_id
        JOIN applications a ON a.id=n.application_id
        WHERE n.application_id=? AND n.field_key=? AND n.attempt=a.attempt AND t.resolved_at IS NULL`).get(
        applicationId,
        fieldKey,
      );
    },

    /**
     * The person's answer to this application's field, with the attempt it
     * was asked in and the words it asked with, once they gave one.
     */
    fieldAnswer(
      applicationId: number,
      fieldKey: string,
    ): { answer: string; attempt: number; prompt: string } | null {
      const row = sql(`SELECT t.answer, n.attempt,
          COALESCE(json_extract(n.question_context_json, '$.prompt'), t.prompt) AS prompt
        FROM application_needs_you n
        JOIN needs_you t ON t.id=n.task_id
        WHERE n.application_id=? AND n.field_key=? AND t.resolved_at IS NOT NULL`).get(
        applicationId,
        fieldKey,
      ) as
        | { answer: string | null; prompt: string; attempt: number }
        | undefined;
      return row?.answer
        ? { answer: row.answer, attempt: row.attempt, prompt: row.prompt }
        : null;
    },

    /** Answered links survive retries even when the latest page no longer
     * shows the field. A consolidated link keeps its own original wording. */
    answeredFields(applicationId: number) {
      const rows =
        sql(`SELECT n.field_key, ${EFFECTIVE_ANSWER} AS answer, t.answer AS given,
          t.answer_scope, t.resolved_at, COALESCE(w.withdrawn_at, e.updated_at) AS edited_at,
          CASE WHEN w.task_id IS NOT NULL THEN 'withdrawn'
            WHEN t.answer_scope = 'employer' THEN ${EFFECTIVE_EMPLOYER_SCOPE} END AS kept,
          COALESCE(json_extract(n.question_context_json, '$.siteOrigin'), t.site_origin) AS site_origin,
          COALESCE(json_extract(n.question_context_json, '$.country'), t.country) AS country,
          COALESCE(json_extract(n.question_context_json, '$.options'), t.options_json) AS options_json,
          json_extract(COALESCE(json_extract(n.question_context_json, '$.askReasonJson'),
            t.ask_reason_json), '$.eligibilityContext.kind') AS eligibility_kind,
          COALESCE(json_extract(n.question_context_json, '$.prompt'), t.prompt) AS prompt
        FROM application_needs_you n JOIN needs_you t ON t.id = n.task_id
        ${EMPLOYER_ANSWER_EDIT_JOIN}
        LEFT JOIN forgotten_form_answer_sources w ON w.task_id=t.id
        WHERE n.application_id = ? AND t.kind = 'question' AND t.input <> 'file'
          AND t.answer IS NOT NULL AND t.resolved_at IS NOT NULL
        ORDER BY t.id`).all(applicationId) as Array<{
          field_key: string;
          prompt: string;
          answer: string;
          given: string;
          answer_scope: string | null;
          kept: "employer" | "role" | "withdrawn" | null;
          eligibility_kind: "work_authorization" | "visa_sponsorship" | null;
          site_origin: string;
          country: string;
          options_json: string;
          resolved_at: number;
          edited_at: number | null;
        }>;
      // The person's later correction is the answer; a withdrawn one is
      // history the form must not reuse, kept so the model knows why.
      return rows.map((row) => ({
        fieldKey: row.field_key,
        prompt: row.prompt,
        answer: row.answer,
        scoped: row.answer_scope === "employer",
        eligibilityKind: row.eligibility_kind,
        siteOrigin: row.site_origin,
        country: row.country,
        options: JSON.parse(row.options_json) as string[],
        savedAt: row.resolved_at,
        ...(row.edited_at !== null && row.answer !== row.given
          ? { correctedAt: row.edited_at }
          : {}),
        ...(row.kept === "withdrawn" && row.edited_at !== null
          ? { withdrawnAt: row.edited_at }
          : {}),
      }));
    },

    /** The words of the open item this application waits on for a field. */
    openPrompt(applicationId: number, fieldKey: string): string | null {
      const row = sql(`SELECT
        COALESCE(json_extract(n.question_context_json, '$.prompt'), t.prompt) AS prompt
        FROM application_needs_you n
        JOIN needs_you t ON t.id=n.task_id
        WHERE n.application_id=? AND n.field_key=? AND t.resolved_at IS NULL`).get(
        applicationId,
        fieldKey,
      ) as { prompt: string } | undefined;
      return row?.prompt ?? null;
    },

    /**
     * The site settled this field itself, such as an upload it now accepts:
     * the application stops waiting on it, and the task closes once nothing
     * else waits on it. A waiting application with nothing left is refilled.
     * Only the application's current attempt may settle it, an item asked
     * in that attempt or before, and only while the task is still open; an
     * answered task keeps the person's answer.
     */
    dropQuestion(
      applicationId: number,
      attempt: number,
      fieldKey: string,
    ): boolean {
      return store.transaction(() => {
        const link = sql(`SELECT n.task_id FROM application_needs_you n
          JOIN needs_you t ON t.id=n.task_id JOIN applications a ON a.id=n.application_id
          WHERE n.application_id=? AND n.field_key=? AND a.attempt=? AND n.attempt<=? AND ${APPLICATION_NOT_ARCHIVED}
            AND t.resolved_at IS NULL`).get(
          applicationId,
          fieldKey,
          attempt,
          attempt,
        ) as { task_id: number } | undefined;
        if (!link) return false;
        sql(
          "DELETE FROM application_needs_you WHERE application_id=? AND field_key=?",
        ).run(applicationId, fieldKey);
        const closed =
          sql(`UPDATE needs_you SET resolved_at=? WHERE id=? AND resolved_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM application_needs_you WHERE task_id=?)`).run(
            Date.now(),
            link.task_id,
            link.task_id,
          );
        if (closed.changes)
          sql("DELETE FROM needs_you_drafts WHERE task_id = ?").run(
            link.task_id,
          );
        sql(`UPDATE applications SET state='queued',queued_at=?,updated_at=? WHERE id=? AND state IN ('needs_you','failed')
          AND NOT EXISTS (SELECT 1 FROM application_needs_you n JOIN needs_you t ON t.id=n.task_id
          WHERE n.application_id=applications.id AND n.attempt=applications.attempt AND t.resolved_at IS NULL)`).run(
          Date.now(),
          Date.now(),
          applicationId,
        );
        changed();
        return true;
      });
    },
  };
}
