import { isEligibilityConflictConfirmKey } from "@nestor/contracts";
import { applicationsDueForRecheck } from "../answers/reuse/answer-recheck";
import type { createPriorRoleDecisions } from "../employers/prior-role-decisions";
import type { JobStore } from "../../shared/store";
import { type Link, waitsOnItem, taskLinkedCompanies } from "./card-queries";
import { readNeedsYouDraft } from "./draft";
import type { createWorkbenchLinks } from "../workbench/workbench-links";
import type { createEligibilityChoices } from "../answers/group/eligibility-choices";

export function readTriage(context: {
  openTasks: ReturnType<typeof createWorkbenchLinks>["openTasks"];
  eligibilityChoices: ReturnType<
    typeof createEligibilityChoices
  >["eligibilityChoices"];
  sql: JobStore["sql"];
  openLinks: ReturnType<typeof createWorkbenchLinks>["openLinks"];
  store: JobStore;
  priorDecisions: ReturnType<typeof createPriorRoleDecisions>;
}) {
  const {
    openTasks,
    eligibilityChoices,
    sql,
    openLinks,
    store,
    priorDecisions,
  } = context;
  const tasks = openTasks();
  const choices = tasks.some((task) =>
    isEligibilityConflictConfirmKey(task.answer_key),
  )
    ? eligibilityChoices()
    : undefined;
  // One read for the entire Workbench. Keep drafts out of the question facts
  // supplied to Apply, including when the person reopens a parked card.
  const drafts = new Map(
    sql(`SELECT d.* FROM needs_you_drafts d JOIN needs_you t ON t.id=d.task_id
        WHERE t.resolved_at IS NULL AND t.kind='question'`)
      .all()
      .map((row) => [Number(row.task_id), readNeedsYouDraft(row)] as const),
  );
  const links = openLinks(undefined, true);
  const companiesByTask = taskLinkedCompanies(store);
  // Forms that will read the person's facts again before asking them.
  const due = applicationsDueForRecheck(store);
  const linksByTask = new Map<number, Link[]>();
  const openByApplication = new Map<number, Set<number>>();
  for (const link of links) {
    linksByTask.set(link.task_id, [
      ...(linksByTask.get(link.task_id) ?? []),
      link,
    ]);
    if (waitsOnItem(link))
      openByApplication.set(
        link.application_id,
        (openByApplication.get(link.application_id) ?? new Set()).add(
          link.task_id,
        ),
      );
  }
  const liveLinks = (ids: Iterable<number>) =>
    [...ids].flatMap((id) => (linksByTask.get(id) ?? []).filter(waitsOnItem));
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  // Earlier one-role answers to each question, shown with their own scope.
  const prior = priorDecisions.forQuestions(
    tasks
      .filter((task) => task.kind === "question" && task.source_id == null)
      .map((task) => ({
        ...task,
        fields: (linksByTask.get(task.id) ?? []).map((link) => ({
          company: link.company,
          options_json: link.field_options,
        })),
      })),
  );
  const priorFor = (ids: readonly number[]) => {
    const seen = new Set<number>();
    const list = ids
      .flatMap((id) => prior.get(id) ?? [])
      .filter((entry) => !seen.has(entry.taskId) && !!seen.add(entry.taskId))
      .sort((a, b) => b.resolvedAt.localeCompare(a.resolvedAt));
    return list.length ? { priorDecisions: list } : {};
  };
  return {
    tasks,
    choices,
    drafts,
    links,
    companiesByTask,
    due,
    linksByTask,
    openByApplication,
    liveLinks,
    taskById,
    priorFor,
  };
}
