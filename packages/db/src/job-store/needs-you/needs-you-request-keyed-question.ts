import type { ParsedQuestionRequest } from "./needs-you-request-context";
import { type Task, effectiveTaskCountryScope, toTask } from "./needs-you-task";
import { sameFormat, compatibleYesNoFormat } from "./needs-you-question-format";
import { applicationAccessKey } from "./needs-you-access-migration";

import type {
  QuestionRequestContext,
  QuestionRequestRun,
} from "./needs-you-request-context";
export function keyedQuestionForRequest(
  value: ParsedQuestionRequest,
  degrade: boolean,
  context: Pick<
    QuestionRequestContext,
    "get" | "employerIdentityForApplication" | "sql"
  >,
): QuestionRequestRun {
  const { get, employerIdentityForApplication, sql } = context;
  if (value.kind !== "question" && !value.scope.siteOrigin)
    throw new Error("A browser access task needs a site origin.");
  const taskKey =
    value.kind === "question"
      ? value.key
      : applicationAccessKey(value.applicationId, value.fieldKey);
  let effectiveExistingQuestionId = value.existingQuestionId;
  let effectiveConsolidateQuestionIds = value.consolidateQuestionIds;
  const incomingScope = effectiveTaskCountryScope(
    value.scope.country,
    value.askReason,
  );
  const named =
    value.kind === "question" && effectiveExistingQuestionId
      ? get(effectiveExistingQuestionId)
      : undefined;
  const explicit =
    named?.kind === "question" &&
    named.resolved_at === null &&
    effectiveTaskCountryScope(
      named.country,
      toTask(named).askReason,
      named.id,
    ) === incomingScope &&
    (sameFormat(named, value) || compatibleYesNoFormat(named, value))
      ? named
      : undefined;
  // After the run, a link that cannot hold (no open survivor in a
  // compatible format, or duplicates named without one) is dropped and
  // the question is kept on its own; the run already ended.
  if (!explicit && degrade) {
    effectiveExistingQuestionId = undefined;
    effectiveConsolidateQuestionIds = undefined;
  }
  if (effectiveConsolidateQuestionIds?.length && !explicit)
    throw new Error(
      "The surviving Needs you question must be open and use a compatible answer format.",
    );
  const baseEmployer =
    value.kind === "question"
      ? employerIdentityForApplication(value.applicationId)
      : { strictKey: null, urls: [], observedUrls: [] };
  const appEmployer =
    value.kind === "question" && (value.pageUrl || value.blockedUrl)
      ? {
          ...baseEmployer,
          observedUrls: [
            ...baseEmployer.observedUrls,
            ...[value.pageUrl, value.blockedUrl].filter((u): u is string =>
              Boolean(u),
            ),
          ],
        }
      : baseEmployer;
  const effectiveTaskKey = taskKey;
  const task =
    explicit ??
    ((value.kind === "question"
      ? sql(`SELECT * FROM needs_you WHERE kind = ? AND answer_key = ? AND country = ?
              AND site_origin = ? AND resolved_at IS NULL`).get(
          value.kind,
          value.key,
          value.scope.country,
          value.scope.siteOrigin,
        )
      : sql(`SELECT * FROM needs_you WHERE answer_key=? AND country=? AND site_origin=?
              AND kind<>'question' AND resolved_at IS NULL`).get(
          taskKey,
          value.scope.country,
          value.scope.siteOrigin,
        )) as Task | undefined);
  // Employer-scoped questions must never merge across distinct employers,
  // even on a generic board or shared agency intake URL whose listing
  // URLs do not name either company.
  const needsSameEmployer = (candidate: Pick<Task, "answer_scope">) =>
    value.answerScope === "employer" || candidate.answer_scope === "employer";
  return {
    task,
    effectiveTaskKey,
    effectiveExistingQuestionId,
    effectiveConsolidateQuestionIds,
    explicit,
    appEmployer,
    needsSameEmployer,
  };
}
