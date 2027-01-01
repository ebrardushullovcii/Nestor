import { confirmedPreparationWork } from "../submission-details/confirmed-preparation-work";
import {
  ApplicationResumeArtifactSchema,
  ApplicationReviewCardSchema,
  ApplyExecutionResultSchema,
} from "@nestor/contracts";
import { recordObservedApplicationTargets } from "../../postings/observed-apply-urls";
import type { ApplicationContext } from "../preparation/application-context";
import type { ApplicationWork } from "../preparation/attempt-resume-files";
import { rebaseResumeArtifactPaths } from "../history/resume-artifact-reads";
export function preparationWork(
  context: Pick<
    ApplicationContext,
    | "store"
    | "sql"
    | "dataDir"
    | "archivePreviousResume"
    | "changed"
    | "getApplication"
  >,
) {
  const {
    store,
    sql,
    dataDir,
    archivePreviousResume,
    changed,
    getApplication,
  } = context;
  return {
    saveWork(
      id: number,
      work: Omit<ApplicationWork, "accessRecheck">,
    ): boolean {
      const parsedArtifact = ApplicationResumeArtifactSchema.parse(
        work.resumeArtifact,
      );
      const resumeArtifact = rebaseResumeArtifactPaths(parsedArtifact, dataDir);
      const execution = ApplyExecutionResultSchema.parse(work.execution);
      const review = ApplicationReviewCardSchema.nullable().parse(
        work.reviewCard,
      );
      return store.transaction(() => {
        const current = getApplication(id);
        if (
          !current ||
          current.attempt !== work.attempt ||
          current.state !== "running"
        )
          return false;
        if (resumeArtifact.jobId !== String(current.jobId))
          throw new Error("The application resume belongs to another job.");
        archivePreviousResume(id, work.attempt);
        sql(
          "DELETE FROM application_resume_archive WHERE application_id = ? AND attempt = ?",
        ).run(id, work.attempt);
        const executionJson = JSON.stringify(execution);
        const reviewJson = review ? JSON.stringify(review) : null;
        sql(`INSERT INTO application_details
          (application_id, attempt, resume_artifact_json, execution_json, review_json, authority_envelope_id, profile_digest)
          VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(application_id) DO UPDATE SET
          attempt = excluded.attempt, resume_artifact_json = excluded.resume_artifact_json,
          execution_json = excluded.execution_json, review_json = excluded.review_json,
          authority_envelope_id = excluded.authority_envelope_id, profile_digest = excluded.profile_digest, access_recheck = 0`).run(
          id,
          work.attempt,
          JSON.stringify(resumeArtifact),
          executionJson,
          reviewJson,
          work.authorityEnvelopeId,
          work.profileDigest,
        );
        recordObservedApplicationTargets(sql, current.jobId, {
          executionJson,
          reviewJson,
        });
        changed([current.jobId]);
        return true;
      });
    },
    ...confirmedPreparationWork(context),

    /** A refused answer must no longer appear as a filled answer in the review. */
    discardReviewAnswers(
      id: number,
      attempt: number,
      questions: readonly string[],
      refusedLetterText?: string,
    ): boolean {
      return store.transaction(() => {
        const current = getApplication(id);
        if (
          !current ||
          current.attempt !== attempt ||
          !["running", "ready", "needs_you"].includes(current.state)
        )
          return false;
        const row = sql(
          "SELECT review_json FROM application_details WHERE application_id=? AND attempt=?",
        ).get(id, attempt) as { review_json: string | null } | undefined;
        if (!row?.review_json) return false;
        const card = ApplicationReviewCardSchema.parse(
          JSON.parse(row.review_json),
        );
        const refused = new Set(questions);
        const answers = card.answers.filter(
          (answer) => !refused.has(answer.question),
        );
        const refusedLetter =
          card.letter &&
          ((card.letter.text === refusedLetterText &&
            ((card.letter.fields ?? []).some((field) => refused.has(field)) ||
              (refused.has("Cover letter") && !card.letter.fields?.length))) ||
            card.answers.some(
              (answer) =>
                refused.has(answer.question) &&
                answer.answer === card.letter!.text,
            ));
        const review = ApplicationReviewCardSchema.parse({
          ...card,
          answers,
          ...(refusedLetter ? { letter: null } : {}),
        });
        sql(
          "UPDATE application_details SET review_json=? WHERE application_id=? AND attempt=?",
        ).run(JSON.stringify(review), id, attempt);
        changed([current.jobId]);
        return true;
      });
    },
  };
}
