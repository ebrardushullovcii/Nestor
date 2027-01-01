import {
  NEEDS_YOU_TRIAGE_COMMANDS,
  type NeedsYouTriage,
  type NeedsYouTriageCommandOutput,
} from "@nestor/contracts";
import type { createPriorRoleDecisions } from "../employers/prior-role-decisions";
import type { JobStore } from "../../shared/store";
import { relatedChoices } from "../questions/related-choices";
import { waitsOnItem } from "../cards/card-queries";
import { type NeedsYouBulkDeps } from "./workbench-context";
import type { createWorkbenchLinks } from "./workbench-links";
import type { createEligibilityChoices } from "../answers/group/eligibility-choices";

import { readTriage } from "../cards/triage-reads";
import { buildTriageItems } from "../cards/triage-items";
import { buildTriageAnswerCards } from "../cards/triage-answer-cards";
import { buildTriagePageGroups } from "../cards/triage-page-groups";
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

export function createAnswerProgress(context: { sql: JobStore["sql"] }) {
  const { sql } = context;

  function answerProgress(): NeedsYouTriageCommandOutput<"answer_progress"> {
    // A dismissed newer answer must not uncover an older update for that role,
    // and archived applications stay out of Needs you once archived.
    return sql(`SELECT r.id AS progressId, a.id, j.id AS jobId, j.company, j.title,
        CASE WHEN r.started_at IS NOT NULL THEN r.answered_attempt + 1 END AS startedAttempt
      FROM application_answer_runs r
      JOIN applications a ON a.id=r.application_id JOIN jobs j ON j.id=a.job_id
      WHERE r.dismissed=0
        AND NOT EXISTS (
          SELECT 1 FROM tracker t
          WHERE t.job_id=j.id AND t.archived_at IS NOT NULL
        )
        AND NOT EXISTS (
          SELECT 1 FROM application_answer_runs newer
          WHERE newer.application_id=r.application_id AND newer.id>r.id
        ) ORDER BY r.id DESC`).all() as NeedsYouTriageCommandOutput<"answer_progress">;
  }

  function dismissAnswerProgress(ids: number[]) {
    return Number(
      sql(`UPDATE application_answer_runs SET dismissed=1
        WHERE dismissed=0 AND id IN (SELECT value FROM json_each(?))`).run(
        JSON.stringify(ids),
      ).changes,
    );
  }
  return { answerProgress, dismissAnswerProgress };
}
