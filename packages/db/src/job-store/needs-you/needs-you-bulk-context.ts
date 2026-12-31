import type { NeedsYouTask, RememberFormAnswerInput } from "@nestor/contracts";
import type { Task } from "./needs-you-task";

export const SKIPPED_IN_NEEDS_YOU = "Skipped in Needs you.";

/** A standing fact line for a question the person chose not to answer. */
export const DECLINED_FACT_PREFIX = "I chose not to answer";

export const DECLINED_FACT_RULE =
  'Don\'t ask me again. Leave it blank where it is optional; where a form requires it, use a "prefer not to say" choice if there is one, otherwise decide from my other facts without asking me.';

export const STANDING_FACTS = "applicationFacts.standingFacts";

export interface NeedsYouBulkDeps {
  changed: () => void;
  get: (id: number) => Task | undefined;
  toTask: (row: Task) => NeedsYouTask;
  inputOf: (row: Task) => string;
  validateAnswer: (task: Task, answer: string) => string;
  resolve: (
    task: Task,
    answer: string | null,
    origin?: "reply" | "reuse",
    answerId?: number,
  ) => number;
  resolveExactMatches: (
    task: Task,
    answer: string,
    resolveMatch: NeedsYouBulkDeps["resolve"],
  ) => number;
  writeAnswer: (input: RememberFormAnswerInput) => number;
  /** Removes the copies kept to one site (recorded for the answer-change undo too). */
  forgetSiteAnswers: (key: string, country: string) => number[];
  savedAnswersChanged: () => void;
}
