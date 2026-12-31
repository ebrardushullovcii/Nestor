import { type NeedsYouTask } from "@nestor/contracts";
import type { JobStore } from "../shared/store";
import { type Task, effectiveTaskCountryScope, toTask } from "./needs-you-task";
import { sameFormat, compatibleYesNoFormat } from "./needs-you-question-format";
import type { createTaskReads } from "./needs-you-task-reads";

export function createQuestionConsolidation(context: {
  get: ReturnType<typeof createTaskReads>["get"];
  sql: JobStore["sql"];
}) {
  const { get, sql } = context;

  const resolveConsolidationPlan = (
    survivor: Task,
    ids: readonly number[],
    degradeOnConflict: boolean,
  ): {
    duplicates: Task[];
    format: Task;
    answer: { input: NeedsYouTask["input"]; options: string[] };
  } => {
    const survivorScope = effectiveTaskCountryScope(
      survivor.country,
      toTask(survivor).askReason,
      survivor.id,
    );
    const uniqueIds = [...new Set(ids)].filter((id) => id !== survivor.id);
    if (!degradeOnConflict) {
      const duplicates = uniqueIds.map((id) => {
        const task = get(id);
        if (task?.kind !== "question" || task.resolved_at !== null)
          throw new Error(`Needs you question ${id} is no longer open.`);
        if (
          effectiveTaskCountryScope(
            task.country,
            toTask(task).askReason,
            task.id,
          ) !== survivorScope
        )
          throw new Error(
            `Needs you question ${id} belongs to a different country or eligibility scope.`,
          );
        return task;
      });
      // A native Yes/No field needs a Yes/No answer even when another site used text.
      const format =
        [survivor, ...duplicates].find((task) => task.input === "boolean") ??
        survivor;
      const answer = {
        input: toTask(format).input,
        options: JSON.parse(format.options_json) as string[],
      };
      for (const task of [survivor, ...duplicates]) {
        if (!sameFormat(task, answer) && !compatibleYesNoFormat(task, answer))
          throw new Error(
            `Needs you question ${task.id} uses an incompatible answer format.`,
          );
      }
      return { duplicates, format, answer };
    }

    const duplicates: Task[] = [];
    let format: Task = survivor;
    let answer = {
      input: toTask(format).input,
      options: JSON.parse(format.options_json) as string[],
    };
    for (const id of uniqueIds) {
      const candidate = get(id);
      if (candidate?.kind !== "question" || candidate.resolved_at !== null)
        continue;
      if (
        effectiveTaskCountryScope(
          candidate.country,
          toTask(candidate).askReason,
          candidate.id,
        ) !== survivorScope
      )
        continue;
      if (
        !sameFormat(candidate, answer) &&
        !compatibleYesNoFormat(candidate, answer)
      )
        continue;
      if (format.input !== "boolean" && candidate.input === "boolean") {
        const nextAnswer = {
          input: toTask(candidate).input,
          options: JSON.parse(candidate.options_json) as string[],
        };
        if (
          [survivor, ...duplicates].every(
            (existing) =>
              sameFormat(existing, nextAnswer) ||
              compatibleYesNoFormat(existing, nextAnswer),
          )
        ) {
          format = candidate;
          answer = nextAnswer;
        } else {
          continue;
        }
      }
      duplicates.push(candidate);
    }
    return { duplicates, format, answer };
  };

  const applyConsolidationPlan = (
    survivor: Task,
    plan: {
      duplicates: Task[];
      format: Task;
      answer: { input: NeedsYouTask["input"]; options: string[] };
    },
  ) => {
    if (plan.duplicates.length === 0) return survivor;
    if (!sameFormat(survivor, plan.answer)) {
      sql("UPDATE needs_you SET input='boolean',options_json=? WHERE id=?").run(
        plan.format.options_json,
        survivor.id,
      );
    }
    for (const task of [survivor, ...plan.duplicates]) {
      sql(`UPDATE application_needs_you
        SET task_id=?, question_context_json=COALESCE(question_context_json, ?)
        WHERE task_id=?`).run(
        survivor.id,
        JSON.stringify({
          prompt: task.prompt,
          key: task.answer_key,
          siteOrigin: task.site_origin,
          country: task.country,
          options: JSON.parse(task.options_json) as string[],
          reusePrompt: task.reuse_prompt,
          askReasonJson: task.ask_reason_json ?? null,
        }),
        task.id,
      );
      if (task.id !== survivor.id)
        sql(
          "UPDATE needs_you SET resolved_at=? WHERE id=? AND resolved_at IS NULL",
        ).run(Date.now(), task.id);
    }
    return get(survivor.id)!;
  };
  return { resolveConsolidationPlan, applyConsolidationPlan };
}
