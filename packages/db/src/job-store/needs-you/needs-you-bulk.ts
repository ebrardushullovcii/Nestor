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

import { createPriorRoleDecisions } from "./prior-role-decisions";

import type { JobStore } from "../shared/store";
import { createJournal } from "./needs-you-journal";
import { type NeedsYouBulkDeps } from "./needs-you-bulk-context";

import { createWorkbenchLinks } from "./needs-you-workbench-links";
import { createAnswerProgress } from "./needs-you-answer-progress";
import { createEligibilityChoices } from "./needs-you-eligibility-choices";
import { createWorkbenchTriage } from "./needs-you-workbench-triage";
import { createAnswerJournal } from "./needs-you-answer-journal";
import { createProfileAnswers } from "./needs-you-profile-answers";
import { createAnswerReuseTargets } from "./needs-you-answer-reuse-targets";
import { createAnswerRechecks } from "./needs-you-answer-rechecks";
import { createReusableAnswerWrites } from "./needs-you-reusable-answer-writes";
import { createSingleAnswer } from "./needs-you-single-answer";
import { createAnswerReusePreview } from "./needs-you-answer-reuse-preview";
import { createGroupAnswer } from "./needs-you-group-answer";
import { createReviewedAnswers } from "./needs-you-reviewed-answers";
import { createSkippedItems } from "./needs-you-skipped-items";
import { createParkedItems } from "./needs-you-parked-items";
import { createDeclinedQuestions } from "./needs-you-declined-questions";
import { createRecheckedItems } from "./needs-you-rechecked-items";
import { createClosedItems } from "./needs-you-closed-items";
import { createPromotedAnswers } from "./needs-you-promoted-answers";
import { createEmployerAnswerHistory } from "./needs-you-employer-answer-history";
import { createEmployerAnswerChanges } from "./needs-you-employer-answer-changes";
import { createWorkbenchUndo } from "./needs-you-workbench-undo";
export function createNeedsYouBulk(store: JobStore, deps: NeedsYouBulkDeps) {
  const { sql } = store;
  const journal = createJournal(store);
  const priorDecisions = createPriorRoleDecisions(store);
  const { openTasks, openLinks, waitingQuestions } = createWorkbenchLinks({
    sql,
    store,
    deps,
  });
  const { answerProgress, dismissAnswerProgress } = createAnswerProgress({
    sql,
  });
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
    answerProgress,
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
  const { answerReviewedQuestions } = createReviewedAnswers({
    store,
    waitingQuestions,
    journal,
    matchesRoleDraft,
    deps,
    answerGroup,
    writeReusableAnswer,
  });
  const { skip } = createSkippedItems({
    store,
    sql,
    journal,
    captureTasks,
    deps,
  });
  const { park } = createParkedItems({ store, journal, sql, deps });
  const { decline } = createDeclinedQuestions({
    store,
    deps,
    sameAnswerGroupSiblings,
    journal,
    captureTasks,
  });
  const { recheckItems } = createRecheckedItems({
    store,
    sql,
    deps,
    journal,
    captureTasks,
    openLinks,
    recheck,
  });
  const { archiveClosed } = createClosedItems({
    store,
    triage,
    journal,
    captureTasks,
    sql,
    deps,
  });
  const { promoteAnswers } = createPromotedAnswers({
    store,
    sql,
    journal,
    captureAnswers,
    captureTasks,
    remapAnswerSources,
    deps,
    recheckLinked,
  });
  const { employerAnswerRoles, employerAnswers } = createEmployerAnswerHistory({
    sql,
    deps,
  });
  const { changeEmployerAnswer } = createEmployerAnswerChanges({
    store,
    sql,
    deps,
    employerAnswerRoles,
    journal,
  });
  const { undo, undoEmployerAnswerChange } = createWorkbenchUndo({
    store,
    journal,
    deps,
    sql,
  });

  return {
    triage,
    withEligibilityChoice,
    answerProgress,
    dismissAnswerProgress,
    waitingQuestions,
    answerReviewedQuestions,
    answerQuestion,
    previewAnswerReuse,
    recheckLinked,
    answerGroup,
    skip,
    park,
    decline,
    recheckItems,
    archiveClosed,
    promoteAnswers,
    employerAnswers,
    changeEmployerAnswer,
    undoEmployerAnswerChange,
    undo,
  };
}
