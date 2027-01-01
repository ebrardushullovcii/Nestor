import {
  JobSourceAdapterKindSchema,
  type JobDiscoveryTarget,
  type JobSource,
  type SourceInstructionArtifact,
} from "@nestor/contracts";
import { uniqueStrings } from "../../shared/job-finder-text-and-ids";
import {
  SOURCE_DEBUG_APP_SCHEMA_VERSION,
  SOURCE_DEBUG_PROMPT_PROFILE_VERSION,
  SOURCE_DEBUG_TOOLSET_VERSION,
} from "../../shared/workspace-defaults";
import { prefixedLines } from "./source-instruction-filtering";

export function resolveAdapterKind(target: JobDiscoveryTarget): JobSource {
  JobSourceAdapterKindSchema.parse(target.adapterKind);
  return "target_site";
}

export function buildSourceInstructionVersionInfo(adapterKind: JobSource) {
  return {
    promptProfileVersion: SOURCE_DEBUG_PROMPT_PROFILE_VERSION,
    toolsetVersion: SOURCE_DEBUG_TOOLSET_VERSION,
    adapterVersion: `${adapterKind}-adapter-v1`,
    appSchemaVersion: SOURCE_DEBUG_APP_SCHEMA_VERSION,
  };
}

/**
 * What a site's learned instruction tells the agent, as the review wrote it
 * (ADR 0041). No keyword list second-guesses which lines are worth reading.
 */
export function buildInstructionGuidance(
  artifact: SourceInstructionArtifact | null,
): string[] {
  if (!artifact) {
    return [];
  }

  const lines = (values: readonly string[]) =>
    values.map((value) => value.replace(/\s+/gu, " ").trim()).filter(Boolean);
  const navigationLines = lines(artifact.navigationGuidance);
  const searchLines = lines(artifact.searchGuidance);
  const detailLines = lines(artifact.detailGuidance);
  const applyLines = lines(artifact.applyGuidance);

  return uniqueStrings([
    ...prefixedLines("[Navigation] ", navigationLines),
    ...prefixedLines("[Search] ", searchLines),
    ...prefixedLines("[Detail] ", detailLines),
    ...prefixedLines("[Apply] ", applyLines),
  ]);
}

export function resolveActiveSourceInstructionArtifact(
  target: JobDiscoveryTarget,
  artifacts: readonly SourceInstructionArtifact[],
): SourceInstructionArtifact | null {
  const draftInstruction = target.draftInstructionId
    ? (artifacts.find(
        (artifact) =>
          artifact.id === target.draftInstructionId &&
          artifact.targetId === target.id &&
          artifact.status === "draft",
      ) ?? null)
    : null;

  if (draftInstruction) {
    return draftInstruction;
  }

  return target.validatedInstructionId
    ? (artifacts.find(
        (artifact) =>
          artifact.id === target.validatedInstructionId &&
          artifact.targetId === target.id &&
          artifact.status === "validated",
      ) ?? null)
    : null;
}
