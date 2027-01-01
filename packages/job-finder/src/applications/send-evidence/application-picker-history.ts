import {
  normalizeFormQuestionPrompt,
  type ApplicationRow,
  type ApplyExecutionResult,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";

export function createApplicationPickerHistory({
  applications,
}: {
  applications: ApplicationStore;
}) {
  /**
   * The picker choices earlier runs tried and the form refused, minus the
   * questions the person answered in Needs you since the last run. Their
   * answer says the choice is there; the old refusal (often the fence's,
   * before a fix) must not refuse it again, nor make their own pick on the
   * page read as the run's leftover search.
   */
  function pickerAttemptsAfterAnswers(
    row: ApplicationRow,
    execution: ApplyExecutionResult,
  ): ApplyExecutionResult["pickerAttempts"] {
    const answered = new Set(
      execution.questions
        .filter(
          (question) =>
            applications.needsYou.fieldAnswer(row.id, question.id)?.attempt ===
            row.attempt - 1,
        )
        .map((question) => normalizeFormQuestionPrompt(question.prompt)),
    );
    return (execution.pickerAttempts ?? []).map((attempt) =>
      answered.has(attempt.question)
        ? { ...attempt, tried: [], notOffered: [] }
        : attempt,
    );
  }
  return { pickerAttemptsAfterAnswers };
}
