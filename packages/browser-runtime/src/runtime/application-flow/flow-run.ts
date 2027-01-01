import type {
  ApplyExecutionStage,
  ApplyExecutionTiming,
  JobSource,
} from "@nestor/contracts";
import type { Page } from "playwright";
import type { ApplicationPreparationLease } from "../../pacing/application-preparation-scheduler";
import type {
  BrowserApplicationExecutionOptions,
  ExecuteApplicationFlowInput,
} from "../../shared/runtime-types";
import type { RuntimeState } from "../playwright-runtime-state";

/** One application being prepared: what was asked for and how far it got. */
export interface ApplicationFlowRun {
  runtime: RuntimeState;
  source: JobSource;
  input: ExecuteApplicationFlowInput;
  options: BrowserApplicationExecutionOptions | undefined;
  lease: ApplicationPreparationLease;
  timings: ApplyExecutionTiming[];
  /** The page the form is on, once it opened. */
  page: Page | null;
  /** The application page opened, so there is something to look at or keep. */
  opened: boolean;
}

/** Where one run starts. */
export interface ApplicationFlowTarget {
  startedAt: string;
  targetUrl: string;
  /** The page an earlier run left this form on. */
  retainedPage: Page | null;
}

export function recordTiming(
  run: ApplicationFlowRun,
  stage: ApplyExecutionStage,
  stageStartedAtMs: number,
): void {
  const completedAtMs = Date.now();
  run.timings.push({
    stage,
    startedAt: new Date(stageStartedAtMs).toISOString(),
    completedAt: new Date(completedAtMs).toISOString(),
    durationMs: Math.max(0, completedAtMs - stageStartedAtMs),
  });
}
