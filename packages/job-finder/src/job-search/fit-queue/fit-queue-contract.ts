import { type ModelRequestYieldControl } from "@nestor/ai-providers";
import {
  type JobSearchContext,
  type JobSearchRunnerDeps,
} from "../discovery/job-search-runner-contracts";
import { type JobDetail, type JobSearchSettings } from "@nestor/contracts";
import { type FitRequests } from "./fit-requests";

export type FitLane = "visible" | "priority" | "background";

export interface FitBatch {
  entries: { job: JobDetail; queuedAt: number }[];
  lane: FitLane;
  concurrencyLimit: number;
  lead?: boolean;
  freshIds?: ReadonlySet<number>;
}

type QueueDeps = Pick<
  JobSearchRunnerDeps,
  "store" | "engine" | "readContext" | "readRemoteCountsAsAnyLocation"
>;
export interface FitQueueOptions {
  /** Scorer-stale rows that use the background lane until prioritized. */
  backgroundIds?: ReadonlySet<number>;
  /** Throttle all lanes while recovering from a provider rate limit. */
  laneLimit?: (lane: FitLane) => number | undefined;
  /** Background yield control scoped strictly to provider fitJobs calls. */
  yieldControl?: ModelRequestYieldControl;
}
export interface FitQueueConfig {
  deps: QueueDeps;
  context: JobSearchContext;
  signal: AbortSignal;
  limit: number;
  onScored: (count: number) => void;
  onError: (error: unknown) => void;
  settings: JobSearchSettings | undefined;
  onProgress: () => void;
  requests: FitRequests;
  options: FitQueueOptions | undefined;
}
