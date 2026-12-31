import type { ParsedQuestionRequest } from "./needs-you-request-context";
import {
  normalizeFormQuestionPrompt,
  savedQuestionMatches,
  type RequestNeedsYouResult,
} from "@nestor/contracts";
import { type Task } from "./needs-you-task";
import {
  uniquePromptAnswer,
  sameFormat,
  compatibleYesNoQuestion,
  validateAnswer,
} from "./needs-you-question-format";

import type { QuestionRequestContext } from "./needs-you-request-context";
export function usePreviousQuestionAnswer(
  value: ParsedQuestionRequest,
  degrade: boolean,
  context: Pick<QuestionRequestContext, "asCorrected" | "sql" | "link">,
): Extract<RequestNeedsYouResult, { status: "answered" }> | undefined {
  const { asCorrected, sql, link } = context;
  let previous = asCorrected(
    sql(
      `SELECT t.* FROM needs_you t JOIN application_needs_you n ON n.task_id = t.id
               WHERE n.application_id = ? AND t.kind = 'question' AND t.answer_key = ?
                 AND t.country = ? AND t.site_origin = ? AND t.answer IS NOT NULL
               ORDER BY t.id DESC LIMIT 1`,
    ).get(
      value.applicationId,
      value.key,
      value.scope.country,
      value.scope.siteOrigin,
    ) as Task | undefined,
  );
  if (!previous && value.reusePrompt) {
    const matching = (
      sql(`SELECT t.* FROM needs_you t JOIN application_needs_you n ON n.task_id=t.id
              WHERE n.application_id=? AND t.kind='question' AND t.country=? AND t.site_origin=?
                AND t.answer IS NOT NULL ORDER BY t.id DESC`).all(
        value.applicationId,
        value.scope.country,
        value.scope.siteOrigin,
      ) as Task[]
    )
      .map(asCorrected)
      .filter(
        (candidate): candidate is Task & { answer: string } =>
          candidate?.answer != null,
      )
      .filter(
        (candidate) =>
          candidate.reuse_prompt === 1 &&
          (sameFormat(candidate, value) ||
            compatibleYesNoQuestion(candidate, value)) &&
          savedQuestionMatches(
            candidate.prompt,
            value.prompt,
            candidate.answer,
          ),
      );
    const exact = matching.filter(
      (candidate) =>
        normalizeFormQuestionPrompt(candidate.prompt) ===
        normalizeFormQuestionPrompt(value.prompt),
    );
    previous =
      uniquePromptAnswer(exact.length ? exact : matching, value.prompt) ??
      undefined;
  }
  if (previous?.answer !== undefined && previous?.answer !== null) {
    if (
      !sameFormat(previous, value) &&
      !compatibleYesNoQuestion(previous, value)
    ) {
      if (!degrade)
        throw new Error(
          "A shared question key must use the same answer format.",
        );
    } else {
      try {
        const answer = validateAnswer(
          {
            input: value.input,
            options_json: JSON.stringify(value.options),
          },
          previous.answer,
        );
        link(value, previous.id);
        return { status: "answered", answer };
      } catch {
        // A text answer other than Yes/No does not answer native choices.
      }
    }
  }
}
