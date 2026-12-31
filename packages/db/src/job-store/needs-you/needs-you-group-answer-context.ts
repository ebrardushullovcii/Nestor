import { type NeedsYouTriageCommandInput } from "@nestor/contracts";
import type { JobStore } from "../shared/store";
import type { Task } from "./needs-you-task";
import type { createJournal } from "./needs-you-journal";
import { type NeedsYouBulkDeps } from "./needs-you-bulk-context";
import type { createWorkbenchLinks } from "./needs-you-workbench-links";
import type { createEligibilityChoices } from "./needs-you-eligibility-choices";
import type { createSingleAnswer } from "./needs-you-single-answer";
import type { createAnswerReusePreview } from "./needs-you-answer-reuse-preview";
import type { createAnswerRechecks } from "./needs-you-answer-rechecks";
import type { createProfileAnswers } from "./needs-you-profile-answers";
import type { createAnswerReuseTargets } from "./needs-you-answer-reuse-targets";
import type { createAnswerJournal } from "./needs-you-answer-journal";
import type { createReusableAnswerWrites } from "./needs-you-reusable-answer-writes";
import type { Journal } from "./needs-you-journal";

export type GroupAnswerContext = {
  sql: JobStore["sql"];
  store: JobStore;
  deps: NeedsYouBulkDeps;
  journal: ReturnType<typeof createJournal>;
  openLinks: ReturnType<typeof createWorkbenchLinks>["openLinks"];
  eligibilityChoices: ReturnType<
    typeof createEligibilityChoices
  >["eligibilityChoices"];
  answerQuestion: ReturnType<typeof createSingleAnswer>["answerQuestion"];
  linkedOnly: ReturnType<typeof createAnswerReusePreview>["linkedOnly"];
  fitAnswers: ReturnType<typeof createAnswerReusePreview>["fitAnswers"];
  answeredCopy: ReturnType<typeof createAnswerRechecks>["answeredCopy"];
  saveEmployerFact: ReturnType<typeof createProfileAnswers>["saveEmployerFact"];
  recheck: ReturnType<typeof createAnswerRechecks>["recheck"];
  sameAnswerGroupSiblings: ReturnType<
    typeof createAnswerReuseTargets
  >["sameAnswerGroupSiblings"];
  captureTasks: ReturnType<typeof createAnswerJournal>["captureTasks"];
  writeReusableAnswer: ReturnType<
    typeof createReusableAnswerWrites
  >["writeReusableAnswer"];
  saveToProfile: ReturnType<typeof createProfileAnswers>["saveToProfile"];
  recheckLinked: ReturnType<typeof createAnswerRechecks>["recheckLinked"];
};

export interface GroupAnswerRun {
  lead: Task;
  chosen: Task[];
  answer: string;
  value: NeedsYouTriageCommandInput<"answer_needs_you_group">;
  entry: Journal;
  batch: { entry: Journal; recipientKey: string } | undefined;
  result: () => {
    resolved: number;
    queued: number;
    rechecking: number;
    leftOpen: number[];
    savedToProfile: boolean;
  };
  leftOpen: number[];
  resolved: number;
  queued: number;
  rechecking: number;
  savedToProfile: boolean;
}
