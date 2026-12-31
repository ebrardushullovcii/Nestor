import type { RequestNeedsYouInputSchema } from "@nestor/contracts";
import { type RequestNeedsYouInput } from "@nestor/contracts";
import type { JobStore } from "../shared/store";
import { type Task } from "./needs-you-task";
import type { createCorrectedAnswers } from "./needs-you-corrected-answers";
import type { createQuestionLinks } from "./needs-you-question-links";
import type { createAnswerRecordReads } from "./needs-you-answer-record-reads";
import type { createTaskReads } from "./needs-you-task-reads";
import type { createQuestionEmployers } from "./needs-you-question-employers";
import type { createQuestionConsolidation } from "./needs-you-question-consolidation";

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
  needsSameEmployer(candidate: Pick<Task, "answer_scope">): boolean;
}

export type ParsedQuestionRequest = ReturnType<
  typeof RequestNeedsYouInputSchema.parse
>;
