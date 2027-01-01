import type { RequestNeedsYouInputSchema } from "@nestor/contracts";
import { type RequestNeedsYouInput } from "@nestor/contracts";
import type { JobStore } from "../../../shared/store";
import { type Task } from "../../cards/task";

import type { createQuestionLinks } from "../reuse/question-links";
import type { createAnswerRecordReads } from "../../answers/saved/answer-record-reads";
import type { createTaskReads } from "../../cards/task-reads";
import type { createQuestionEmployers } from "../question-employers";
import type { createQuestionConsolidation } from "../reuse/question-consolidation";
import type { createCorrectedAnswers } from "../../answers/saved/saved-answer-edits";

export interface QuestionRequestContext {
  store: JobStore;
  sql: JobStore["sql"];
  asCorrected: ReturnType<typeof createCorrectedAnswers>["asCorrected"];
  link: ReturnType<typeof createQuestionLinks>["link"];
  findAnswerRecord: ReturnType<
    typeof createAnswerRecordReads
  >["findAnswerRecord"];
  get: ReturnType<typeof createTaskReads>["get"];
  employerIdentityForApplication: ReturnType<
    typeof createQuestionEmployers
  >["employerIdentityForApplication"];
  taskEmployerCompatible: ReturnType<
    typeof createQuestionEmployers
  >["taskEmployerCompatible"];
  employerKeyDigest: ReturnType<
    typeof createQuestionEmployers
  >["employerKeyDigest"];
  resolveConsolidationPlan: ReturnType<
    typeof createQuestionConsolidation
  >["resolveConsolidationPlan"];
  applyConsolidationPlan: ReturnType<
    typeof createQuestionConsolidation
  >["applyConsolidationPlan"];
  changed: () => void;
}
export interface QuestionRequestOptions {
  reuseAnswers?: boolean;
  degradeOnConflict?: boolean;
}
export interface QuestionRequestRun {
  task: Task | undefined;
  effectiveTaskKey: string;
  effectiveExistingQuestionId: RequestNeedsYouInput["existingQuestionId"];
  effectiveConsolidateQuestionIds: RequestNeedsYouInput["consolidateQuestionIds"];
  explicit: Task | undefined;
  appEmployer: ReturnType<
    ReturnType<typeof createQuestionEmployers>["employerIdentityForApplication"]
  >;
  needsSameEmployer: (candidate: Pick<Task, "answer_scope">) => boolean;
}

export type ParsedQuestionRequest = ReturnType<
  typeof RequestNeedsYouInputSchema.parse
>;
