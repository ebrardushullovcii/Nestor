import type { ParsedQuestionRequest } from "./needs-you-request-context";
import { type Task } from "./needs-you-task";

import type {
  QuestionRequestContext,
  QuestionRequestRun,
} from "./needs-you-request-context";
export function matchEmployerQuestionKey(
  value: ParsedQuestionRequest,
  run: QuestionRequestRun,
  context: Pick<
    QuestionRequestContext,
    "taskEmployerCompatible" | "employerKeyDigest" | "sql"
  >,
) {
  const { taskEmployerCompatible, employerKeyDigest, sql } = context;
  const { explicit, appEmployer, needsSameEmployer } = run;
  // Never merge two different employers on a shared ATS host (e.g.
  // boards.greenhouse.io) even when both forms emit the same answer_key.
  if (
    run.task &&
    !explicit &&
    value.kind === "question" &&
    value.scope.siteOrigin &&
    !taskEmployerCompatible(
      run.task,
      appEmployer,
      value.scope.siteOrigin,
      needsSameEmployer(run.task),
    )
  ) {
    if (appEmployer.strictKey) {
      run.effectiveTaskKey = `${value.key}:emp:${employerKeyDigest(appEmployer.strictKey)}`;
      const employerTask = sql(
        `SELECT * FROM needs_you WHERE kind = ? AND answer_key = ? AND country = ?
                AND site_origin = ? AND resolved_at IS NULL`,
      ).get(
        value.kind,
        run.effectiveTaskKey,
        value.scope.country,
        value.scope.siteOrigin,
      ) as Task | undefined;
      run.task =
        employerTask &&
        taskEmployerCompatible(
          employerTask,
          appEmployer,
          value.scope.siteOrigin,
          needsSameEmployer(employerTask),
        )
          ? employerTask
          : undefined;
    } else {
      run.effectiveTaskKey = `${value.key}:app:${value.applicationId}`;
      run.task = sql(
        `SELECT * FROM needs_you WHERE kind = ? AND answer_key = ? AND country = ?
                AND site_origin = ? AND resolved_at IS NULL`,
      ).get(
        value.kind,
        run.effectiveTaskKey,
        value.scope.country,
        value.scope.siteOrigin,
      ) as Task | undefined;
    }
  }
}
