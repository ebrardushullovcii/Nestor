import { type NeedsYouTriageCommandInput } from "@nestor/contracts";
import type { JobStore } from "../../shared/store";
import type { Task } from "../cards/task";
import type { createJournal } from "../workbench/journal";
import { type NeedsYouBulkDeps } from "../workbench/workbench-context";
import type { createWorkbenchLinks } from "../workbench/workbench-links";
import type { createEligibilityChoices } from "./eligibility-choices";
import type { createSingleAnswer } from "./single-answer";
import type { createAnswerReusePreview } from "./answer-reuse-preview";
import type { createAnswerRechecks } from "./answer-rechecks";
import type { createProfileAnswers } from "./profile-answers";
import type { createAnswerReuseTargets } from "./answer-reuse-targets";
import type { createAnswerJournal } from "./answer-journal";
import type { createReusableAnswerWrites } from "./reusable-answer-writes";
import type { Journal } from "../workbench/journal";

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
