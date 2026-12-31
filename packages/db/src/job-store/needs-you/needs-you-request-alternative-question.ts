import type { ParsedQuestionRequest } from "./needs-you-request-context";
import {
  normalizeFormQuestionPrompt,
  savedQuestionMatches,
} from "@nestor/contracts";
import { type Task } from "./needs-you-task";
import {
  sameFormat,
  compatibleYesNoQuestion,
} from "./needs-you-question-format";

import type {
  QuestionRequestContext,
  QuestionRequestOptions,
  QuestionRequestRun,
} from "./needs-you-request-context";
export function matchAlternativeQuestion(
  value: ParsedQuestionRequest,
  options: QuestionRequestOptions,
  run: QuestionRequestRun,
  context: Pick<QuestionRequestContext, "sql" | "taskEmployerCompatible">,
) {
  const { sql, taskEmployerCompatible } = context;
  const { appEmployer, needsSameEmployer } = run;
  if (
    !run.task &&
    value.kind === "question" &&
    value.reusePrompt &&
    (options.reuseAnswers !== false || value.scope.siteOrigin)
  ) {
    const alternatives = sql(
      `SELECT * FROM needs_you t WHERE kind='question' AND reuse_prompt=1 AND resolved_at IS NULL AND country=? AND site_origin=?
              AND NOT EXISTS (SELECT 1 FROM application_needs_you n WHERE n.task_id=t.id AND n.application_id=? AND n.attempt=? AND n.field_key<>?) ORDER BY id`,
    ).all(
      value.scope.country,
      value.scope.siteOrigin,
      value.applicationId,
      value.attempt,
      value.fieldKey,
    ) as Task[];
    run.task = alternatives.find(
      (candidate) =>
        (!value.scope.siteOrigin ||
          taskEmployerCompatible(
            candidate,
            appEmployer,
            value.scope.siteOrigin,
            needsSameEmployer(candidate),
          )) &&
        sameFormat(candidate, value) &&
        (options.reuseAnswers === false
          ? normalizeFormQuestionPrompt(candidate.prompt) ===
            normalizeFormQuestionPrompt(value.prompt)
          : savedQuestionMatches(candidate.prompt, value.prompt)),
    );
  }
  // A field can redraw as a native Yes/No choice on the same application.
  if (!run.task && value.kind === "question" && value.reusePrompt)
    run.task = (
      sql(`SELECT * FROM needs_you WHERE kind='question' AND reuse_prompt=1
            AND resolved_at IS NULL AND country=? AND site_origin=? ORDER BY id`).all(
        value.scope.country,
        value.scope.siteOrigin,
      ) as Task[]
    ).find(
      (candidate) =>
        (!value.scope.siteOrigin ||
          taskEmployerCompatible(
            candidate,
            appEmployer,
            value.scope.siteOrigin,
            needsSameEmployer(candidate),
          )) &&
        compatibleYesNoQuestion(candidate, value),
    );
  // Deduplicate sibling postings for the same verified employer across
  // ATS host variants when exact normalized prompt & format match.
  if (
    !run.task &&
    value.kind === "question" &&
    value.reusePrompt &&
    value.scope.siteOrigin &&
    (appEmployer.strictKey ||
      appEmployer.urls.length > 0 ||
      appEmployer.observedUrls.length > 0)
  ) {
    const normalizedPrompt = normalizeFormQuestionPrompt(value.prompt);
    if (normalizedPrompt) {
      const employerAlternatives = sql(
        `SELECT * FROM needs_you t
               WHERE kind = 'question' AND reuse_prompt = 1 AND resolved_at IS NULL AND country = ?
                 AND site_origin <> ''
                 AND NOT EXISTS (
                   SELECT 1 FROM application_needs_you n
                   WHERE n.task_id = t.id AND n.application_id = ? AND n.attempt = ? AND n.field_key <> ?
                 )
               ORDER BY id`,
      ).all(
        value.scope.country,
        value.applicationId,
        value.attempt,
        value.fieldKey,
      ) as Task[];
      run.task = employerAlternatives.find(
        (candidate) =>
          (sameFormat(candidate, value) ||
            compatibleYesNoQuestion(candidate, value)) &&
          normalizeFormQuestionPrompt(candidate.prompt) === normalizedPrompt &&
          taskEmployerCompatible(
            candidate,
            appEmployer,
            value.scope.siteOrigin,
            needsSameEmployer(candidate),
          ),
      );
    }
  }
}
