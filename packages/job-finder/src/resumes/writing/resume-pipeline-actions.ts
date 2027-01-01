import type { ResumeWriteLease } from "@nestor/db/job-store";
import type { StageActivityLookup } from "./resume-writer-state";
import type { ResumeWriterInputs } from "../write-resume";
import type { requireJob } from "./resume-write-job";
import type { createResumeListingReader } from "../read-resume-listing";

export interface ResumeWriteRun {
  immediate: boolean;
  releaseVerify: (() => void) | null;
  releaseWrite: (() => void) | null;
  inWriterBuffer: boolean;
  activeStage: "verify" | "write";
}

export interface ResumeWriteFailure {
  jobId: number;
  signal: AbortSignal;
  lease: ResumeWriteLease;
  run: ResumeWriteRun;
  recoveryAtStart: number;
  listingVerified: boolean;
}

export interface ResumePermitRequest {
  jobId: number;
  stage: "verify" | "write";
  signal: AbortSignal;
  immediate: boolean;
  onPromoted?: () => void;
}

export interface ResumePipelineActions {
  createStageActivityLookup(this: void): StageActivityLookup;
  effectiveVerifyAutoLimit(this: void, activity?: StageActivityLookup): number;
  effectiveWriteAutoLimit(this: void, activity?: StageActivityLookup): number;
  freeAutoWriteSlots(this: void, activity?: StageActivityLookup): number;
  canStartAutoVerify(this: void, activity?: StageActivityLookup): boolean;
  canStartAutoWrite(this: void, activity?: StageActivityLookup): boolean;
  scheduleQueueRecheck(this: void): void;
  wakeStageGates(this: void): void;
  syncSpeedLevel(this: void, settings: ResumeWriterInputs["settings"]): void;
  deferAllGateWaiters(this: void): void;
  promoteParkedWaiter(this: void, jobId: number): boolean;
  acquireStagePermit(
    this: void,
    input: ResumePermitRequest,
  ): Promise<() => void>;
  syncWriteOnShortlist(this: void): void;
  updateWriteSettings(this: void, inputs: ResumeWriterInputs): void;
  waitForWriteProfile(
    this: void,
    input: {
      jobId: number;
      inputs: ResumeWriterInputs;
      readAtRevision: number;
      run: ResumeWriteRun;
    },
  ): boolean;
  write(
    this: void,
    jobId: number,
    controller: AbortController,
    immediate: boolean,
  ): Promise<void>;
  canReuseListing(
    this: void,
    job: ReturnType<typeof requireJob>,
    listingVerified: boolean,
  ): boolean;
  verifyListingForLease(
    this: void,
    jobId: number,
    signal: AbortSignal,
    lease: ResumeWriteLease,
  ): ReturnType<ReturnType<typeof createResumeListingReader>>;
  settleWriterError(
    this: void,
    error: unknown,
    write: ResumeWriteFailure,
  ): boolean;
  launch(this: void, jobId: number, immediate?: boolean): void;
  pump(this: void, immediateId?: number): void;
  stopWritesThatLeft(this: void): void;
  retryRefusedWrites(this: void): boolean;
  probeOneRefusedWrite(this: void): boolean;
  checkWithOneWrite(this: void): boolean;
}
