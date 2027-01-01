/**
 * The Needs you workbench: one read that sorts every open item into Answer
 * once, Do on a page and Write or upload, and the bulk actions behind it
 * (answer a group, skip, park, archive closed, promote saved answers), each
 * recorded in one undo entry.
 *
 * Items are sorted by their own structure (kind, input, scope, the apply
 * model's fact links), never by reading their words. Answers are the
 * person's; nothing here judges them.
 */

import { createPriorRoleDecisions } from "../employers/prior-role-decisions";
import type { JobStore } from "../../shared/store";
import { createJournal } from "./journal";
import { type NeedsYouBulkDeps } from "./workbench-context";
import { createWorkbenchLinks } from "./workbench-links";

import { createEligibilityChoices } from "../answers/group/eligibility-choices";
import {
  createWorkbenchTriage,
  createAnswerProgress,
} from "./workbench-triage";
import { createAnswerJournal } from "../answers/saved/answer-journal";
import { createProfileAnswers } from "../answers/reuse/profile-answers";
import { createAnswerReuseTargets } from "../answers/reuse/answer-reuse-targets";
import { createAnswerRechecks } from "../answers/reuse/answer-rechecks";
import { createReusableAnswerWrites } from "../answers/reuse/reusable-answer-writes";
import { createSingleAnswer } from "../answers/saved/single-answer";
import { createAnswerReusePreview } from "../answers/reuse/answer-reuse-preview";
import { createGroupAnswer } from "../answers/group/group-answer";
import { createReviewedAnswers } from "../answers/reuse/reviewed-answers";
import { createSkippedItems } from "./skipped-items";

import { createDeclinedQuestions } from "./declined-questions";
import { createRecheckedItems } from "./rechecked-items";
import { createClosedItems } from "./closed-items";
import { createPromotedAnswers } from "../answers/reuse/promoted-answers";
import { createEmployerAnswerHistory } from "../employers/employer-answer-history";
import { createEmployerAnswerChanges } from "../employers/employer-answer-changes";
import { createWorkbenchUndo } from "./workbench-undo";
import {
  NEEDS_YOU_TRIAGE_COMMANDS,
  type NeedsYouTriageCommandInput,
  type NeedsYouTriageCommandOutput,
} from "@nestor/contracts";
export function createNeedsYouBulk(store: JobStore, deps: NeedsYouBulkDeps) {
  const { sql } = store;
  const journal = createJournal(store);
  const priorDecisions = createPriorRoleDecisions(store);
  const { openTasks, openLinks, waitingQuestions } = createWorkbenchLinks({
    sql,
    store,
    deps,
  });
  const progress = createAnswerProgress({ sql });
  const { eligibilityChoices, withEligibilityChoice } =
    createEligibilityChoices({ sql });
  const { triage } = createWorkbenchTriage({
    openTasks,
    eligibilityChoices,
    sql,
    openLinks,
    store,
    priorDecisions,
    withEligibilityChoice,
    deps,
    answerProgress: progress.answerProgress,
  });
  const { captureTasks, captureAnswers } = createAnswerJournal();
  const { saveToProfile, saveEmployerFact } = createProfileAnswers({
    store,
    deps,
  });
  const { sameAnswerGroupSiblings, linkedForRecheck } =
    createAnswerReuseTargets({ sql, store, deps });
  const { answeredCopy, recheck, recheckLinked } = createAnswerRechecks({
    sql,
    linkedForRecheck,
  });
  const { remapAnswerSources, writeReusableAnswer } =
    createReusableAnswerWrites({ sql, captureAnswers, deps });
  const { answerQuestion } = createSingleAnswer({
    deps,
    captureTasks,
    openLinks,
    writeReusableAnswer,
    recheckLinked,
  });
  const { linkedOnly, fitAnswers, previewAnswerReuse } =
    createAnswerReusePreview({
      store,
      deps,
      sameAnswerGroupSiblings,
      openLinks,
    });
  const { matchesRoleDraft, answerGroup } = createGroupAnswer({
    sql,
    store,
    deps,
    journal,
    openLinks,
    eligibilityChoices,
    answerQuestion,
    linkedOnly,
    fitAnswers,
    answeredCopy,
    saveEmployerFact,
    recheck,
    sameAnswerGroupSiblings,
    captureTasks,
    writeReusableAnswer,
    saveToProfile,
    recheckLinked,
  });
  const { employerAnswerRoles, employerAnswers } = createEmployerAnswerHistory({
    sql,
    deps,
  });

  return {
    triage,
    withEligibilityChoice,
    ...progress,
    waitingQuestions,
    answerQuestion,
    previewAnswerReuse,
    recheckLinked,
    answerGroup,
    employerAnswers,
    ...createReviewedAnswers({
      store,
      waitingQuestions,
      journal,
      matchesRoleDraft,
      deps,
      answerGroup,
      writeReusableAnswer,
    }),
    ...createSkippedItems({
      store,
      sql,
      journal,
      captureTasks,
      deps,
    }),
    ...createParkedItems({ store, journal, sql, deps }),
    ...createDeclinedQuestions({
      store,
      deps,
      sameAnswerGroupSiblings,
      journal,
      captureTasks,
    }),
    ...createRecheckedItems({
      store,
      sql,
      deps,
      journal,
      captureTasks,
      openLinks,
      recheck,
    }),
    ...createClosedItems({
      store,
      triage,
      journal,
      captureTasks,
      sql,
      deps,
    }),
    ...createPromotedAnswers({
      store,
      sql,
      journal,
      captureAnswers,
      captureTasks,
      remapAnswerSources,
      deps,
      recheckLinked,
    }),
    ...createEmployerAnswerChanges({
      store,
      sql,
      deps,
      employerAnswerRoles,
      journal,
    }),
    ...createWorkbenchUndo({
      store,
      journal,
      deps,
      sql,
    }),
  };
}

export function createParkedItems(context: {
  store: JobStore;
  journal: ReturnType<typeof createJournal>;
  sql: JobStore["sql"];
  deps: NeedsYouBulkDeps;
}) {
  const { store, journal, sql, deps } = context;

  function park(
    input: NeedsYouTriageCommandInput<"park_needs_you">,
  ): NeedsYouTriageCommandOutput<"park_needs_you"> {
    const { taskIds, parked } =
      NEEDS_YOU_TRIAGE_COMMANDS.park_needs_you.input.parse(input);
    return store.transaction(() => {
      const entry = journal.begin();
      entry.captureWhere(
        "needs_you",
        "id IN (SELECT value FROM json_each(?))",
        [JSON.stringify(taskIds)],
      );
      const result = sql(
        `UPDATE needs_you SET parked_at = ? WHERE id IN (SELECT value FROM json_each(?))
         AND resolved_at IS NULL AND parked_at IS ${parked ? "" : "NOT "}NULL`,
      ).run(parked ? Date.now() : null, JSON.stringify(taskIds));
      if (result.changes) deps.changed();
      return {
        changed: Number(result.changes),
        undoId: entry.finish(parked ? "park" : "unpark"),
      };
    });
  }
  return { park };
}
