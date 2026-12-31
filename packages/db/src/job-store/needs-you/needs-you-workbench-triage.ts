import {
  NEEDS_YOU_TRIAGE_COMMANDS,
  type NeedsYouTriage,
} from "@nestor/contracts";
import type { createPriorRoleDecisions } from "./prior-role-decisions";
import type { JobStore } from "../shared/store";
import { relatedChoices } from "./needs-you-related-choices";
import { waitsOnItem } from "./needs-you-card-queries";
import { type NeedsYouBulkDeps } from "./needs-you-bulk-context";
import type { createWorkbenchLinks } from "./needs-you-workbench-links";
import type { createEligibilityChoices } from "./needs-you-eligibility-choices";
import type { createAnswerProgress } from "./needs-you-answer-progress";
import { readTriage } from "./needs-you-triage-reads";
import { buildTriageItems } from "./needs-you-triage-items";
import { buildTriageAnswerCards } from "./needs-you-triage-answer-cards";
import { buildTriagePageGroups } from "./needs-you-triage-page-groups";
export function createWorkbenchTriage(context: {
  openTasks: ReturnType<typeof createWorkbenchLinks>["openTasks"];
  eligibilityChoices: ReturnType<
    typeof createEligibilityChoices
  >["eligibilityChoices"];
  sql: JobStore["sql"];
  openLinks: ReturnType<typeof createWorkbenchLinks>["openLinks"];
  store: JobStore;
  priorDecisions: ReturnType<typeof createPriorRoleDecisions>;
  withEligibilityChoice: ReturnType<
    typeof createEligibilityChoices
  >["withEligibilityChoice"];
  deps: NeedsYouBulkDeps;
  answerProgress: ReturnType<typeof createAnswerProgress>["answerProgress"];
}) {
  function triage(): NeedsYouTriage {
    const reads = readTriage(context);
    const items = buildTriageItems({
      reads,
      deps: context.deps,
      withEligibilityChoice: context.withEligibilityChoice,
    });
    const cards = buildTriageAnswerCards({ reads, items, deps: context.deps });
    const onPage = buildTriagePageGroups({ reads, items, cards });
    const { tasks, links, drafts } = reads;
    const { answerOnce, writeUpload, parked } = cards;
    const { store, answerProgress } = context;
    const progress = answerProgress();
    const singles = new Set([
      ...answerOnce
        .filter((group) => group.taskIds.length === 1)
        .map((group) => group.lead.id),
      ...writeUpload.map((item) => item.task.id),
    ]);
    const related = relatedChoices(
      store,
      tasks.filter((t) => singles.has(t.id)),
      links.filter(waitsOnItem),
      (id) => !!drafts.get(id)?.answer.trim(),
    );
    return NEEDS_YOU_TRIAGE_COMMANDS.needs_you_triage.output.parse({
      ...(related.length ? { relatedChoices: related } : {}),
      ...(progress.length ? { answerProgress: progress } : {}),
      answerOnce,
      onPage,
      writeUpload,
      parked,
      total: tasks.length,
    });
  }
  return { triage };
}
