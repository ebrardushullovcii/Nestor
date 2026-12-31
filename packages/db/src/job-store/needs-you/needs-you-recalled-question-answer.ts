import type { ParsedQuestionRequest } from "./needs-you-request-context";
import {
  reusableAnswerCountry,
  savedQuestionMatches,
  type RequestNeedsYouResult,
} from "@nestor/contracts";
import { type SavedLookup } from "./needs-you-task";
import {
  uniquePromptAnswer,
  sameFormat,
  validateAnswer,
} from "./needs-you-question-format";

import type { QuestionRequestContext } from "./needs-you-request-context";
export function useRecalledQuestionAnswer(
  value: ParsedQuestionRequest,
  degrade: boolean,
  context: Pick<QuestionRequestContext, "sql" | "findAnswerRecord">,
): Extract<RequestNeedsYouResult, { status: "answered" }> | undefined {
  const { sql, findAnswerRecord } = context;
  // An answer the person gave for every site reaches this site too,
  // as Apply's own lookup reads it. One kept to this site comes first.
  const everySite =
    !!value.scope.siteOrigin &&
    value.answerScope !== "employer" &&
    reusableAnswerCountry(value) !== null;
  const promptRows = (siteOrigin: string) =>
    sql(
      `SELECT * FROM form_answers WHERE country=? AND site_origin=? AND needs_confirmation=0 ORDER BY updated_at DESC,id DESC`,
    ).all(value.scope.country, siteOrigin) as SavedLookup[];
  const siteRows = value.reusePrompt ? promptRows(value.scope.siteOrigin) : [];
  const saved = value.reusePrompt
    ? everySite &&
      !siteRows.some((row) =>
        savedQuestionMatches(row.prompt, value.prompt, row.answer),
      )
      ? uniquePromptAnswer(promptRows(""), value.prompt)
      : uniquePromptAnswer(siteRows, value.prompt)
    : (findAnswerRecord(value.key, value.scope) ??
      (everySite
        ? findAnswerRecord(value.key, { country: value.scope.country })
        : null));
  if (saved) {
    if (!value.reusePrompt && !sameFormat(saved, value)) {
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
          saved.answer,
        );
        return { status: "answered", answer };
      } catch {
        /* A remembered answer must still fit this form's own choices. */
      }
    }
  }
}
