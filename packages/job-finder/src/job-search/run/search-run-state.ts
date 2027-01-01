import type {
  JobDiscoveryTarget,
  JobSearchProgress,
  JobSearchRecord,
} from "@nestor/contracts";
import type { createSearchSourcesStore } from "@nestor/db/job-store";
import type { createFitQueue } from "../fit-queue";

export type FitQueue = ReturnType<typeof createFitQueue>;

export type PendingRateLimitContinuation = ReturnType<
  ReturnType<typeof createSearchSourcesStore>["pendingRateLimitContinuations"]
>[number];

export interface ActiveSearch {
  suspended?: boolean;
  controller: AbortController;
  record: JobSearchRecord | null;
  starting: Promise<JobSearchRecord> | null;
  fits: FitQueue | null;
  ready: Promise<FitQueue | null>;
  setReady(fits: FitQueue | null): void;
  queueProgress?: () => Partial<JobSearchProgress>;
  wakeBrowserPool?: () => void;
  flush?: () => void;
  enqueue?: (
    target: JobDiscoveryTarget,
    force: boolean,
    full?: boolean,
  ) => void;
}
