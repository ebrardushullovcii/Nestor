import type { ParsedQuestionRequest } from "./needs-you-request-context";
import { type Task } from "./needs-you-task";
import {
  formatDigest,
  sameFormat,
  compatibleYesNoFormat,
  compatibleYesNoQuestion,
} from "./needs-you-question-format";

import type {
  QuestionRequestContext,
  QuestionRequestRun,
} from "./needs-you-request-context";
export function prepareRequestedQuestion(
  value: ParsedQuestionRequest,
  degrade: boolean,
  run: QuestionRequestRun,
  context: Pick<
    QuestionRequestContext,
    "sql" | "get" | "taskEmployerCompatible"
  >,
) {
  const { sql, get, taskEmployerCompatible } = context;
  const { explicit, appEmployer, needsSameEmployer } = run;
  let { task } = run;
  if (task && value.kind !== "question") {
    sql(
      `UPDATE needs_you SET kind=?,prompt=?,blocked_url=?,page_url=? WHERE id=?`,
    ).run(
      value.kind,
      value.prompt,
      value.blockedUrl ?? null,
      value.pageUrl ?? null,
      task.id,
    );
    task = get(task.id)!;
    run.task = task;
  }
  let shouldUpgradeTaskToBoolean = false;
  if (task && !sameFormat(task, value)) {
    if (
      (explicit && compatibleYesNoFormat(task, value)) ||
      compatibleYesNoQuestion(task, value)
    ) {
      // Native choices validate both renderings. Never downgrade them to text.
      if (value.input === "boolean") shouldUpgradeTaskToBoolean = true;
    } else if (degrade && value.kind === "question") {
      run.effectiveExistingQuestionId = undefined;
      run.effectiveConsolidateQuestionIds = undefined;
      run.effectiveTaskKey = `${run.effectiveTaskKey}:fmt:${formatDigest(value)}`;
      const disambiguated = sql(
        `SELECT * FROM needs_you WHERE kind = ? AND answer_key = ? AND country = ?
                AND site_origin = ? AND resolved_at IS NULL`,
      ).get(
        value.kind,
        run.effectiveTaskKey,
        value.scope.country,
        value.scope.siteOrigin,
      ) as Task | undefined;
      task =
        disambiguated &&
        (!value.scope.siteOrigin ||
          taskEmployerCompatible(
            disambiguated,
            appEmployer,
            value.scope.siteOrigin,
            needsSameEmployer(disambiguated),
          )) &&
        (sameFormat(disambiguated, value) ||
          compatibleYesNoFormat(disambiguated, value))
          ? disambiguated
          : undefined;
      run.task = task;
    } else
      throw new Error("A shared question key must use the same answer format.");
  }
  return shouldUpgradeTaskToBoolean;
}
