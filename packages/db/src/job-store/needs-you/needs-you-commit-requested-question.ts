import type { ParsedQuestionRequest } from "./needs-you-request-context";
import {
  normalizeFormQuestionPrompt,
  type RequestNeedsYouResult,
} from "@nestor/contracts";
import { toTask } from "./needs-you-task";

import type {
  QuestionRequestContext,
  QuestionRequestRun,
} from "./needs-you-request-context";
export function commitRequestedQuestion(
  value: ParsedQuestionRequest,
  run: QuestionRequestRun,
  format: { shouldUpgradeTaskToBoolean: boolean; degrade: boolean },
  context: Pick<
    QuestionRequestContext,
    | "resolveConsolidationPlan"
    | "sql"
    | "get"
    | "applyConsolidationPlan"
    | "link"
    | "changed"
  >,
): RequestNeedsYouResult {
  const {
    resolveConsolidationPlan,
    sql,
    get,
    applyConsolidationPlan,
    link,
    changed,
  } = context;
  let { task } = run;
  const {
    effectiveTaskKey,
    effectiveExistingQuestionId,
    effectiveConsolidateQuestionIds,
    appEmployer,
  } = run;
  const { shouldUpgradeTaskToBoolean, degrade } = format;
  const consolidationPlan =
    task && effectiveConsolidateQuestionIds?.length
      ? resolveConsolidationPlan(
          shouldUpgradeTaskToBoolean
            ? {
                ...task,
                input: "boolean",
                options_json: JSON.stringify(value.options),
              }
            : task,
          effectiveConsolidateQuestionIds,
          degrade,
        )
      : null;
  if (task && shouldUpgradeTaskToBoolean) {
    sql("UPDATE needs_you SET input='boolean',options_json=? WHERE id=?").run(
      JSON.stringify(value.options),
      task.id,
    );
    task = get(task.id)!;
  }
  if (!task) {
    const created = sql(
      `INSERT INTO needs_you
             (kind, answer_key, country, site_origin, prompt, input, multiple, options_json, opened_at, prompt_key, reuse_prompt, blocked_url, page_url)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      value.kind,
      effectiveTaskKey,
      value.scope.country,
      value.scope.siteOrigin,
      value.prompt,
      value.input === "multi_choice" ? "choice" : value.input,
      value.input === "multi_choice" ? 1 : 0,
      JSON.stringify(value.options),
      Date.now(),
      normalizeFormQuestionPrompt(value.prompt),
      value.reusePrompt ? 1 : 0,
      value.kind !== "question" ? (value.blockedUrl ?? null) : null,
      value.kind !== "question" ? (value.pageUrl ?? null) : null,
    );
    task = get(Number(created.lastInsertRowid))!;
  }
  if (consolidationPlan && consolidationPlan.duplicates.length > 0)
    task = applyConsolidationPlan(task, consolidationPlan);
  const shared =
    value.kind === "question" &&
    !!sql(
      "SELECT 1 FROM application_needs_you WHERE task_id=? AND application_id<>? LIMIT 1",
    ).get(task.id, value.applicationId);
  link(
    effectiveExistingQuestionId === value.existingQuestionId &&
      effectiveConsolidateQuestionIds === value.consolidateQuestionIds
      ? value
      : {
          ...value,
          existingQuestionId: effectiveExistingQuestionId,
          consolidateQuestionIds: effectiveConsolidateQuestionIds,
        },
    task.id,
    shared,
  );
  if (value.askReason && !shared) {
    const earlier = toTask(task).askReason?.eligibilityContext;
    const current = value.askReason.eligibilityContext;
    const askReason =
      earlier?.legacyAnswerId &&
      current &&
      !current.legacyAnswerId &&
      earlier.fingerprint === current.fingerprint &&
      earlier.country === current.country &&
      earlier.jobId === current.jobId &&
      earlier.kind === current.kind
        ? {
            ...value.askReason,
            eligibilityContext: {
              ...current,
              legacyAnswerId: earlier.legacyAnswerId,
            },
          }
        : value.askReason;
    sql("UPDATE needs_you SET ask_reason_json=? WHERE id=?").run(
      JSON.stringify(askReason),
      task.id,
    );
    task = get(task.id)!;
  }
  if (
    value.answerScope ||
    value.profileTarget ||
    value.factKey ||
    value.sameAsTaskId
  ) {
    // The model's links for this fact; a later ask without them keeps them.
    sql(`UPDATE needs_you SET answer_scope=COALESCE(?,answer_scope),
            question_employer_key=CASE WHEN ? IS NULL THEN question_employer_key ELSE ? END,
            profile_target=COALESCE(?,profile_target), fact_key=COALESCE(?,fact_key),
            same_as_task_id=COALESCE(?,same_as_task_id) WHERE id=?`).run(
      value.answerScope ?? null,
      value.answerScope ?? null,
      value.answerScope === "employer" ? appEmployer.strictKey : null,
      value.profileTarget ?? null,
      value.factKey ?? null,
      value.sameAsTaskId && value.sameAsTaskId !== task.id
        ? value.sameAsTaskId
        : null,
      task.id,
    );
    task = get(task.id)!;
  }
  sql(
    "UPDATE applications SET state = 'needs_you', updated_at = ? WHERE id = ?",
  ).run(Date.now(), value.applicationId);
  changed();
  return { status: "needs_you", task: toTask(task) };
}
