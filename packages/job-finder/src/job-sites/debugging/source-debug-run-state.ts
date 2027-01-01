import type { SourceDebugPhase } from "@nestor/contracts";
import type { jobSiteTarget } from "@nestor/contracts";
import {
  type SourceDebugRunRecord,
  type SourceInstructionArtifact,
  type SourceDebugWorkerAttempt,
  type SourceDebugProgressEvent,
} from "@nestor/contracts";
import type { buildSourceDebugProgressEmitter } from "./source-debug-progress";
import type { ProfileContext } from "../../shared/profile-context";
import type { resolveAdapterKind } from "../instructions/source-instruction-versions";

export type SourceDebugRunState = {
  run: SourceDebugRunRecord;
  synthesizedInstruction: SourceInstructionArtifact | null;
  browserSetupMs: number | null;
  finalizationMs: number | null;
  finishedEarlyAfterUsefulDraft: boolean;
  providerApiFailure: { missingApiUrl: string; httpStatus: number } | null;
};

export type SourceDebugTarget = ReturnType<typeof jobSiteTarget>;

export type SourceDebugProgress = ReturnType<
  typeof buildSourceDebugProgressEmitter
>;

export type SourceDebugResult = Awaited<
  ReturnType<NonNullable<ProfileContext["browserRuntime"]["runAgentDiscovery"]>>
>;

export type SourceDebugRoute = {
  normalizedTarget: SourceDebugTarget;
  adapterKind: ReturnType<typeof resolveAdapterKind>;
  reviewInstructionArtifact: SourceInstructionArtifact | undefined;
  preservedRouteHintArtifact: SourceInstructionArtifact | null;
};

export type SourceDebugPhaseHistory = {
  attempts: SourceDebugWorkerAttempt[];
  strategyFingerprints: string[];
  internalRuntimeFailureAttemptIds: Set<string>;
  progressEvents: SourceDebugProgressEvent[];
};

export type SourceDebugPhasePorts = {
  ctx: ProfileContext;
  route: SourceDebugRoute;
  history: SourceDebugPhaseHistory;
  state: SourceDebugRunState;
  emitProgress: SourceDebugProgress;
  executionSignal: AbortSignal;
  targetUrl: URL;
  sourceDebugPhases: SourceDebugPhase[];
  profile: Awaited<ReturnType<ProfileContext["repository"]["getProfile"]>>;
  searchPreferences: Awaited<
    ReturnType<ProfileContext["repository"]["getSearchPreferences"]>
  >;
};
