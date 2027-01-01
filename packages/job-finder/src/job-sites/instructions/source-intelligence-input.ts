import type {
  JobDiscoveryTarget,
  SourceDebugWorkerAttempt,
  SourceInstructionArtifact,
} from "@nestor/contracts";

export type BuildSourceIntelligenceInput = {
  target: JobDiscoveryTarget;
  attempts: readonly SourceDebugWorkerAttempt[];
  currentArtifact: SourceInstructionArtifact | null;
  verification?: SourceInstructionArtifact["verification"];
  missingProviderApiUrl?: string;
};
