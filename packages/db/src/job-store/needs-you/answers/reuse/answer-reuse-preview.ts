import { type NeedsYouTriageCommandInput } from "@nestor/contracts";
import type { JobStore } from "../../../shared/store";
import type { Task } from "../../cards/task";
import {
  waitingApplications,
  waitsOnItem,
  taskLinkedCompanies,
  answerGroupKey,
  answerCards,
} from "../../cards/card-queries";
import { type NeedsYouBulkDeps } from "../../workbench/workbench-context";
import type { createAnswerReuseTargets } from "./answer-reuse-targets";
import type { createWorkbenchLinks } from "../../workbench/workbench-links";
export function createAnswerReusePreview(context: {
  store: JobStore;
  deps: NeedsYouBulkDeps;
  sameAnswerGroupSiblings: ReturnType<
    typeof createAnswerReuseTargets
  >["sameAnswerGroupSiblings"];
  openLinks: ReturnType<typeof createWorkbenchLinks>["openLinks"];
}) {
  const { store, deps, sameAnswerGroupSiblings, openLinks } = context;

  /**
   * Card members joined to the answered question only through the asking
   * models' links (`same_as_task_id`, or one `fact_key` in another control),
   * not by the same question. Their form's model reads the answer on recheck
   * and fits it to its own field; it is never copied into theirs.
   */
  function linkedOnly(lead: Task, members: readonly Task[]) {
    const others = members.filter((task) => task.id !== lead.id);
    if (!others.length) return [];
    const companies = taskLinkedCompanies(store, [
      lead.id,
      ...others.map((task) => task.id),
    ]);
    // The person may explicitly select several separate cards. Only
    // different formats *within* a card need a model recheck. Preserve
    // the chosen representative of each card, including an edited lead.
    const selected = [lead, ...others];
    const { cards } = answerCards(selected, () => false, deps, companies);
    return cards.flatMap((card) => {
      if (card.length < 2) return [];
      const first = selected.find((task) => card.includes(task))!;
      const key = answerGroupKey(first, deps, companies);
      return card.filter(
        (task) => answerGroupKey(task, deps, companies) !== key,
      );
    });
  }

  function fitAnswers(tasks: Task[], answer: string, leftOpen: number[] = []) {
    const fitted = new Map<number, string>();
    for (const task of tasks)
      try {
        fitted.set(task.id, deps.validateAnswer(task, answer));
      } catch {
        leftOpen.push(task.id);
      }
    return fitted;
  }

  /** Read the current recipients using the same matches as Save. The editor
   * never passes the preview back as instructions to change another role. */
  function previewAnswerReuse({
    taskIds,
    answer,
    answerScope,
  }: NeedsYouTriageCommandInput<"preview_answer_reuse">) {
    const chosen = [...new Set(taskIds)]
      .map(deps.get)
      .filter(
        (row): row is Task =>
          !!row && row.kind === "question" && row.resolved_at === null,
      );
    const lead = chosen[0];
    if (!lead || lead.id !== taskIds[0]) return [];
    let validated: string;
    try {
      validated = deps.validateAnswer(lead, answer);
    } catch {
      return [];
    }
    const others: number[] = [];
    if (answerScope === "global") {
      const siblings = chosen.slice(1);
      const tasks = [...siblings, ...sameAnswerGroupSiblings(chosen)];
      const linkedMembers = linkedOnly(lead, tasks);
      others.push(
        ...fitAnswers(
          tasks.filter((task) => !linkedMembers.includes(task)),
          validated,
        ).keys(),
      );
    } else {
      deps.resolveExactMatches(lead, validated, (row) => {
        if (row.id !== lead.id) others.push(row.id);
        return 0;
      });
    }
    return others.length
      ? waitingApplications(openLinks(others).filter(waitsOnItem))
      : [];
  }
  return { linkedOnly, fitAnswers, previewAnswerReuse };
}
