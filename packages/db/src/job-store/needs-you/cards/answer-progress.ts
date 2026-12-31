import { type NeedsYouTriageCommandOutput } from "@nestor/contracts";
import type { JobStore } from "../../shared/store";

export function createAnswerProgress(context: { sql: JobStore["sql"] }) {
  const { sql } = context;

  function answerProgress(): NeedsYouTriageCommandOutput<"answer_progress"> {
    // A dismissed newer answer must not uncover an older update for that role,
    // and archived applications stay out of Needs you once archived.
    return sql(`SELECT r.id AS progressId, a.id, j.id AS jobId, j.company, j.title,
        CASE WHEN r.started_at IS NOT NULL THEN r.answered_attempt + 1 END AS startedAttempt
      FROM application_answer_runs r
      JOIN applications a ON a.id=r.application_id JOIN jobs j ON j.id=a.job_id
      WHERE r.dismissed=0
        AND NOT EXISTS (
          SELECT 1 FROM tracker t
          WHERE t.job_id=j.id AND t.archived_at IS NOT NULL
        )
        AND NOT EXISTS (
          SELECT 1 FROM application_answer_runs newer
          WHERE newer.application_id=r.application_id AND newer.id>r.id
        ) ORDER BY r.id DESC`).all() as NeedsYouTriageCommandOutput<"answer_progress">;
  }

  function dismissAnswerProgress(ids: number[]) {
    return Number(
      sql(`UPDATE application_answer_runs SET dismissed=1
        WHERE dismissed=0 AND id IN (SELECT value FROM json_each(?))`).run(
        JSON.stringify(ids),
      ).changes,
    );
  }
  return { answerProgress, dismissAnswerProgress };
}
