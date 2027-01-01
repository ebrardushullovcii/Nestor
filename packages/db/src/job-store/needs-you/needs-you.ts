import { createRowUndo } from "../shared/row-undo";
import { createPriorRoleDecisions } from "./employers/prior-role-decisions";
import { createWaitAgain } from "./questions/requests/wait-again";
import { createNeedsYouBulk } from "./workbench/workbench";
import type { JobStore } from "../shared/store";
import { inputOf, toTask } from "./cards/task";
import {
  formatDigest,
  sameFormat,
  compatibleYesNoQuestion,
  validateAnswer,
} from "./questions/reuse/question-format";
import { splitLegacyApplicationAccess } from "./cards/access-migration";
import type { AnswerChangeState } from "./answers/saved/answer-change-state";
import { createCorrectedAnswers } from "./answers/saved/corrected-answers";
import { createTaskReads } from "./cards/task-reads";
import { createAnswerRecordReads } from "./answers/saved/answer-record-reads";
import { createQuestionLinks } from "./questions/reuse/question-links";
import { createQuestionConsolidation } from "./questions/reuse/question-consolidation";
import { createQuestionResolution } from "./questions/question-resolution";
import { createAnswerRecords } from "./answers/saved/answer-records";
import { createWaitingTarget } from "./questions/requests/waiting-target";
import { createQuestionEmployers } from "./questions/question-employers";
import { createExactQuestionReuse } from "./questions/reuse/exact-question-reuse";
import { createApplicationQuestions } from "./questions/requests/application-questions";
import { createFactQuestionLifecycle } from "./questions/requests/fact-question-lifecycle";
import { createRememberedAnswer } from "./questions/reuse/remembered-answer";
import { createQuestionDetails } from "./questions/question-details";
import { createSavedAnswerQueries } from "./answers/saved/saved-answer-queries";
import { createTaskSelection } from "./cards/task-selection";
import { createSavedAnswerEdits } from "./answers/saved/saved-answer-edits";
import { createQuestionAnswers } from "./questions/question-answers";
import { createQuestionReuseReview } from "./questions/reuse/question-reuse-review";
import { createQuestionRequest } from "./questions/requests/question-request";
import { createQuestionAnswer } from "./questions/question-answer";
import { createAccessQuestions } from "./questions/requests/access-questions";
import { createApplicationFieldAnswers } from "./questions/requests/application-field-answers";
import { createEmployerAnswerRecall } from "./employers/employer-answer-recall";
import { createSavedAnswerUndo } from "./answers/saved/saved-answer-undo";
const notifySavedAnswers = (store: JobStore) =>
  store.notify({
    cause: "saved_answers",
    stages: [],
    ids: null,
    searchId: null,
  });

export function createNeedsYouStore(store: JobStore, changed: () => void) {
  const { sql } = store;
  splitLegacyApplicationAccess(store);
  const priorDecisions = createPriorRoleDecisions(store);
  const savedAnswersChanged = () => notifySavedAnswers(store);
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
  const { resolveMatching, resolveExactMatches } = createExactQuestionReuse({
    resolve,
    sql,
    taskEmployerCompatible,
    soleEmployerIdentityForTask,
    uniqueWaitingTarget,
  });

  const bulk = createNeedsYouBulk(store, {
    changed,
    get,
    toTask,
    inputOf,
    validateAnswer,
    resolve,
    resolveExactMatches,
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
  return {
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
