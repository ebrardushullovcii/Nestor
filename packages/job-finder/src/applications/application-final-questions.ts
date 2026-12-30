import type { ApplicationRow, ApplyExecutionResult } from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { resolveApplicationSendReview } from "./application-final-review-snapshot";

export function collectApplicationFinalQuestions(state: {
  prepared: NonNullable<
    ReturnType<typeof resolveApplicationSendReview>
  >["prepared"];
  openQuestions: ReturnType<ApplicationStore["needsYou"]["openFactQuestions"]>;
  result: ApplyExecutionResult;
  previousQuestions: Map<string, ApplyExecutionResult["questions"][number]>;
  applications: ApplicationStore;
  row: ApplicationRow;
}) {
  const {
    prepared,
    openQuestions,
    result,
    previousQuestions,
    applications,
    row,
  } = state;

  const settled = new Set(prepared?.settledQuestionIds);
  const settledIds = openQuestions
    .map(({ task }) => task.id)
    .filter((id) => settled.has(id));
  const questions = [...result.questions];
  if (result.state !== "ready") {
    // Keep context for cards on earlier steps and answers given directly
    // to this application, so the next attempt can still use them.
    const stillOpen = new Set(
      openQuestions
        .filter(({ task }) => !settled.has(task.id))
        .map(({ fieldKey }) => fieldKey),
    );
    const asked = new Set(questions.map(({ id }) => id));
    for (const question of previousQuestions.values()) {
      if (
        !asked.has(question.id) &&
        (stillOpen.has(question.id) ||
          applications.needsYou.fieldAnswer(row.id, question.id))
      )
        questions.push(question);
    }
  }
  return { settledIds, questions };
}
