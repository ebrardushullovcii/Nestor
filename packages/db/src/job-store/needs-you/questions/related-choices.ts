import { strictEmployerKey } from "../employers/employer-needs-you";
import type { JobStore } from "../../shared/store";
import { inputOf, toTask, type Task } from "../cards/task";

import { type Link, perApplicationTask } from "../cards/card-queries";

export type ChoiceLink = Pick<
  Link,
  | "task_id"
  | "application_id"
  | "company"
  | "field_origin"
  | "field_country"
  | "field_options"
  | "field_key"
>;

/** Same original question from one employer, presented once for manual
 * review. Each role keeps its own field, answer scope and history. */
export function relatedChoices(
  store: JobStore,
  tasks: readonly Task[],
  live: readonly ChoiceLink[],
  edited: (id: number) => boolean,
) {
  const fields = new Map<number, ChoiceLink[]>();
  for (const link of live) {
    const group = fields.get(link.task_id) ?? [];
    group.push(link);
    fields.set(link.task_id, group);
  }
  const byForm = new Map<string, { shared: boolean; groups: ChoiceLink[][] }>();
  for (const task of tasks) {
    const input = inputOf(task);
    if (input !== "boolean" && input !== "choice") continue;
    const links = fields.get(task.id);
    const first = links?.[0];
    if (!links || !first || !strictEmployerKey(first.company)) continue;
    if (
      links.some(
        (f) =>
          f.company !== first.company || f.field_origin !== first.field_origin,
      )
    )
      continue;
    const options = first.field_options ?? task.options_json;
    const shared =
      task.kind === "question" &&
      task.source_id == null &&
      task.answer_scope === "employer" &&
      !task.blocked_url &&
      !edited(task.id) &&
      !perApplicationTask(task) &&
      links.every(
        (f) =>
          f.field_country === first.field_country &&
          (f.field_options ?? task.options_json) === options,
      );
    // A country-less eligibility fingerprint separates *saved answers*.
    // It need not split a manual review of identical employer form text.
    // Retain actual country and job scopes. Saving still uses each role's
    // original task, with its own fingerprint, via answerReviewedQuestions.
    const context = shared
      ? toTask(task).askReason?.eligibilityContext
      : undefined;
    const key = JSON.stringify([
      first.company,
      first.field_origin,
      input,
      shared
        ? [
            first.field_country,
            context?.country ?? task.country,
            context?.jobId,
            options,
            task.fact_key,
          ]
        : null,
    ]);
    const group = byForm.get(key) ?? { shared, groups: [] };
    group.groups.push(links);
    byForm.set(key, group);
  }
  const candidates = [...byForm.values()].filter((g) => g.groups.length > 1);
  if (!candidates.length) return [];
  // Only read descriptions for possible matches on the current attempt.
  const ids = new Set(
    candidates.flatMap((g) => g.groups.flat().map((f) => f.application_id)),
  );
  const descriptions = new Map<
    string,
    { text: string; linkedTo: number | null }
  >();
  for (const row of store
    .sql(
      `SELECT d.application_id, q.value ->> '$.id' AS field,
        q.value ->> '$.description' AS description, q.value ->> '$.existingQuestionId' AS linked
      FROM application_details d JOIN applications a ON a.id=d.application_id AND a.attempt=d.attempt,
        json_each(d.execution_json, '$.questions') q
      WHERE d.application_id IN (SELECT value FROM json_each(?))
        AND json_valid(d.execution_json) AND q.type='object'`,
    )
    .all(JSON.stringify([...ids]))) {
    if (typeof row.application_id === "number" && typeof row.field === "string")
      descriptions.set(`${row.application_id}:${row.field}`, {
        text: typeof row.description === "string" ? row.description.trim() : "",
        linkedTo: typeof row.linked === "number" ? row.linked : null,
      });
  }
  return candidates.flatMap(({ shared, groups }) => {
    const byText = new Map<string, number[]>();
    for (const links of groups) {
      const texts = new Set<string>();
      for (const link of links) {
        const field = descriptions.get(
          `${link.application_id}:${link.field_key}`,
        );
        if (field?.text) texts.add(field.text);
        // Older forms sometimes saved just a prompt and an explicit link
        // to this task. Keep that role on the task the model chose. Only
        // actual descriptions can link two different tasks for display.
        else if (shared && field?.linkedTo !== link.task_id) texts.add("");
      }
      const [text] = texts;
      if (!text || texts.size !== 1) continue;
      byText.set(text, [...(byText.get(text) ?? []), links[0]!.task_id]);
    }
    return [...byText].flatMap(([formText, taskIds]) =>
      taskIds.length > 1
        ? [
            {
              formText,
              taskIds,
              ...(shared ? { sharedCard: true as const } : {}),
            },
          ]
        : [],
    );
  });
}
