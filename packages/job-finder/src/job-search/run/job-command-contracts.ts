import type {
  JOB_COMMANDS,
  JobCommandName,
  JobCommandOutputs,
  JobSearchSettings,
  JobSearchStatus,
} from "@nestor/contracts";
import type { z } from "zod";

/** What the commands need from the search runner. */
export interface JobSearchControl {
  start(settings: JobSearchSettings): Promise<unknown>;
  stop(): void;
  retrySource(id: number): Promise<unknown>;
  keepReading(id?: number): Promise<unknown>;
  status(): JobSearchStatus;
  /** Scores new jobs and saved jobs that are due for a refresh. */
  scoreUnscored(explicit?: boolean, ids?: readonly number[]): Promise<number>;
  prioritizeFit?(ids: readonly number[]): void;
}

export type JobCommandHandlers = {
  [K in JobCommandName]: (
    input: z.output<(typeof JOB_COMMANDS)[K]["input"]>,
  ) => JobCommandOutputs[K] | Promise<JobCommandOutputs[K]>;
};
