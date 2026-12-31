import { createRowUndo } from "../shared/row-undo";
import { createPriorRoleDecisions } from "./prior-role-decisions";
import { createWaitAgain } from "./needs-you-wait-again";
import { createNeedsYouBulk } from "./needs-you-bulk";
import type { JobStore } from "../shared/store";
import { inputOf, toTask } from "./needs-you-task";
import {
  formatDigest,
  sameFormat,
  compatibleYesNoQuestion,
  validateAnswer,
} from "./needs-you-question-format";
import { splitLegacyApplicationAccess } from "./needs-you-access-migration";

import type { AnswerChangeState } from "./needs-you-answer-change-state";
import { createCorrectedAnswers } from "./needs-you-corrected-answers";
import { createTaskReads } from "./needs-you-task-reads";
import { createAnswerRecordReads } from "./needs-you-answer-record-reads";
import { createQuestionLinks } from "./needs-you-question-links";
import { createQuestionConsolidation } from "./needs-you-question-consolidation";
import { createQuestionResolution } from "./needs-you-question-resolution";
import { createAnswerRecords } from "./needs-you-answer-records";
import { createWaitingTarget } from "./needs-you-waiting-target";
import { createQuestionEmployers } from "./needs-you-question-employers";
import { createExactQuestionReuse } from "./needs-you-exact-question-reuse";
import { createApplicationQuestions } from "./needs-you-application-questions";
import { createFactQuestionLifecycle } from "./needs-you-fact-question-lifecycle";
import { createRememberedAnswer } from "./needs-you-remembered-answer";
import { createQuestionDetails } from "./needs-you-question-details";
import { createSavedAnswerQueries } from "./needs-you-saved-answer-queries";
import { createTaskSelection } from "./needs-you-task-selection";
import { createSavedAnswerEdits } from "./needs-you-saved-answer-edits";
import { createQuestionAnswers } from "./needs-you-question-answers";
import { createQuestionReuseReview } from "./needs-you-question-reuse-review";
import { createQuestionRequest } from "./needs-you-question-request";
import { createQuestionAnswer } from "./needs-you-question-answer";
import { createAccessQuestions } from "./needs-you-access-questions";
import { createApplicationFieldAnswers } from "./needs-you-application-field-answers";
import { createEmployerAnswerRecall } from "./needs-you-employer-answer-recall";
import { createSavedAnswerUndo } from "./needs-you-saved-answer-undo";
export function createNeedsYouStore(store: JobStore, changed: () => void) {
  const { sql } = store;
  splitLegacyApplicationAccess(store);
  const priorDecisions = createPriorRoleDecisions(store);
  const savedAnswersChanged = () =>
    store.notify({
      cause: "saved_answers",
      stages: [],
      ids: null,
      searchId: null,
    });
  const undo = createRowUndo(store, {
    journal: "form_answer_undo",
    cause: "application",
  });
  const answerState: AnswerChangeState = { current: null };
  const { asCorrected } = createCorrectedAnswers({ sql });
  const { get, counts } = createTaskReads({ sql, store });
  const { findAnswerRecord, savedAnswer } = createAnswerRecordReads({ sql });
  const { link } = createQuestionLinks({ sql });
  const { resolveConsolidationPlan, applyConsolidationPlan } =
    createQuestionConsolidation({ get, sql });
  const { resolve } = createQuestionResolution({ sql, changed });
  const { ruleForAnswer, forgetSiteAnswers, writeAnswer } = createAnswerRecords(
    { sql, answerState, savedAnswersChanged },
  );
  const { uniqueWaitingTarget } = createWaitingTarget({ sql });
  const {
    employerIdentityForApplication,
    soleEmployerIdentityForTask,
    taskEmployerCompatible,
    employerKeyDigest,
  } = createQuestionEmployers({ sql });
  const { resolveMatching, resolveSameEmployerExactPrompt } =
    createExactQuestionReuse({
      resolve,
      sql,
      taskEmployerCompatible,
      uniqueWaitingTarget,
    });

  const bulk = createNeedsYouBulk(store, {
    changed,
    get,
    toTask,
    inputOf,
    validateAnswer,
    resolve,
    resolveExactMatches(task, answer, resolveMatch) {
      if (task.reuse_prompt !== 1 || toTask(task).askReason?.eligibilityContext)
        return 0;
      const employer = soleEmployerIdentityForTask(task.id);
      const queued = resolveMatching(
        task.answer_key,
        task.prompt,
        task.country,
        task.site_origin,
        answer,
        undefined,
        true,
        employer,
        resolveMatch,
      );
      return employer
        ? queued +
            resolveSameEmployerExactPrompt(task, employer, answer, resolveMatch)
        : queued;
    },
    writeAnswer,
    forgetSiteAnswers,
    savedAnswersChanged,
  });
  const waitAgain = createWaitAgain(store, {
    changed,
    get,
    inputOf,
    employerOf: employerIdentityForApplication,
    sameEmployer: taskEmployerCompatible,
    employerKeyDigest,
    sameFormat,
    compatibleYesNoQuestion,
    formatDigest,
  });
  const api = {
    counts,
    savedAnswer,

    /** An application waits on a field's item again (`createWaitAgain`). */
    waitAgain,
    ...createApplicationQuestions({ sql }),
    ...createFactQuestionLifecycle({ store, sql, changed }),
    ...createRememberedAnswer({
      store,
      writeAnswer,
      resolveMatching,
      bulk,
      changed,
      savedAnswer,
    }),
    ...createQuestionDetails({
      get,
      sql,
      priorDecisions,
      bulk,
      store,
      changed,
    }),
    ...createSavedAnswerQueries({
      sql,
      savedAnswer,
      counts,
      store,
      findAnswerRecord,
    }),
    ...createTaskSelection({ store, sql, counts }),
    ...createSavedAnswerEdits({
      store,
      sql,
      answerState,
      ruleForAnswer,
      savedAnswersChanged,
      resolveMatching,
      bulk,
      changed,
    }),
    ...createQuestionAnswers({ sql }),
    ...createQuestionReuseReview({
      sql,
      savedAnswer,
      store,
      get,
      resolve,
      uniqueWaitingTarget,
    }),
    ...createQuestionRequest({
      store,
      sql,
      asCorrected,
      link,
      findAnswerRecord,
      get,
      employerIdentityForApplication,
      taskEmployerCompatible,
      employerKeyDigest,
      resolveConsolidationPlan,
      applyConsolidationPlan,
      changed,
    }),
    ...createQuestionAnswer({ get, bulk, sql, store }),
    ...createAccessQuestions({ sql, store, get, changed }),
    ...createApplicationFieldAnswers({ sql, store, changed }),
    ...createEmployerAnswerRecall({
      employerIdentityForApplication,
      sql,
      priorDecisions,
    }),
    ...createSavedAnswerUndo({ store, undo, savedAnswersChanged, answerState }),
  };
  return {
    ...api,
    triage: bulk.triage,
    answerProgress: bulk.answerProgress,
    dismissAnswerProgress: bulk.dismissAnswerProgress,
    waitingQuestions: bulk.waitingQuestions,
    answerReviewedQuestions: bulk.answerReviewedQuestions,
    previewAnswerReuse: bulk.previewAnswerReuse,
    answerGroup: bulk.answerGroup,
    skip: bulk.skip,
    park: bulk.park,
    decline: bulk.decline,
    recheckItems: bulk.recheckItems,
    archiveClosed: bulk.archiveClosed,
    promoteAnswers: bulk.promoteAnswers,
    employerAnswers: bulk.employerAnswers,
    changeEmployerAnswer: bulk.changeEmployerAnswer,
    undoEmployerAnswerChange: bulk.undoEmployerAnswerChange,
    undoBulk: bulk.undo,
  };
}
