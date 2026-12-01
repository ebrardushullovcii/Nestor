import {
  SourceInstructionArtifactSchema,
  type JobDiscoveryTarget,
  type JobSource,
  type SourceDebugRunRecord,
  type SourceDebugWorkerAttempt,
  type SourceInstructionArtifact,
} from "@nestor/contracts";
import {
  collectAttemptInstructionGuidance,
  filterSourceDebugWarnings,
} from "./source-instructions";
import { normalizeText, uniqueStrings } from "./shared";
import { buildSourceInstructionVersionInfo } from "./workspace-helpers";
import { buildSourceIntelligenceArtifact } from "./workspace-source-intelligence";

/**
 * Files the check's own notes by the field the agent wrote them in. The
 * labels are the ones the source check put on its finish fields.
 */
function fileCheckNotes(lines: readonly string[]): {
  navigation: string[];
  search: string[];
  detail: string[];
  apply: string[];
} {
  const filed = {
    navigation: [] as string[],
    search: [] as string[],
    detail: [] as string[],
    apply: [] as string[],
  };
  for (const line of lines) {
    if (/^(?:reliable control|filter note):/iu.test(line)) {
      filed.search.push(line);
    } else if (/^apply note:/iu.test(line)) {
      filed.apply.push(line);
    } else {
      filed.navigation.push(line);
    }
  }
  return filed;
}

function cleanLines(lines: readonly string[]): string[] {
  const seen = new Set<string>();
  return lines
    .map((line) => line.replace(/\s+/gu, " ").trim())
    .filter((line) => {
      const key = normalizeText(line);
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

/**
 * The instruction a source check leaves for future searches on its site.
 *
 * Persist the source-check model's findings and the replay outcome.
 */
export function synthesizeSourceInstructionArtifact(
  target: JobDiscoveryTarget,
  run: SourceDebugRunRecord,
  attempts: readonly SourceDebugWorkerAttempt[],
  adapterKind: JobSource,
  verification: SourceInstructionArtifact["verification"],
  currentArtifact?: SourceInstructionArtifact | null,
): SourceInstructionArtifact {
  const hasPartialTimeoutEvidence = attempts.some(
    (attempt) => attempt.completionMode === "timed_out_with_partial_evidence",
  );
  const hasUnstructuredFailure = attempts.some(
    (attempt) =>
      attempt.completionMode === "timed_out_without_evidence" ||
      attempt.completionMode === "runtime_failed" ||
      attempt.completionMode === "interrupted" ||
      attempt.completionMode === "stalled",
  );
  const checkNotes = fileCheckNotes(
    uniqueStrings(attempts.flatMap(collectAttemptInstructionGuidance)),
  );
  const navigationGuidance = cleanLines(checkNotes.navigation);
  const searchGuidance = cleanLines(checkNotes.search);
  const detailGuidance = cleanLines(checkNotes.detail);
  const applyGuidance = cleanLines(checkNotes.apply);
  const warnings = uniqueStrings([
    ...filterSourceDebugWarnings(
      attempts.flatMap((attempt) => [attempt.blockerSummary]),
    ),
    ...(hasPartialTimeoutEvidence
      ? [
          "The check ran out of time before it could finish its report, so this guidance is partial. Check the source again to complete it.",
        ]
      : []),
    ...(hasUnstructuredFailure
      ? [
          "The check ended before it could report what it learned, so this guidance is a draft. Check the source again to complete it.",
        ]
      : []),
  ]);
  const hasGuidance =
    navigationGuidance.length + searchGuidance.length + detailGuidance.length >
    0;
  const status =
    verification?.outcome === "passed" &&
    hasGuidance &&
    !hasPartialTimeoutEvidence &&
    !hasUnstructuredFailure
      ? "validated"
      : warnings.some((warning) =>
            warning.toLowerCase().includes("unsupported"),
          )
        ? "unsupported"
        : "draft";
  const intelligence = buildSourceIntelligenceArtifact({
    target,
    attempts,
    currentArtifact: currentArtifact ?? null,
  });

  return SourceInstructionArtifactSchema.parse({
    id:
      run.instructionArtifactId ??
      `source_instruction_${target.id}_${Date.now()}`,
    targetId: target.id,
    status,
    createdAt: attempts[0]?.startedAt ?? new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    acceptedAt: status === "validated" ? new Date().toISOString() : null,
    basedOnRunId: run.id,
    basedOnAttemptIds: attempts.map((attempt) => attempt.id),
    notes: run.finalSummary ?? null,
    navigationGuidance,
    searchGuidance,
    detailGuidance,
    applyGuidance,
    warnings,
    intelligence,
    versionInfo: buildSourceInstructionVersionInfo(adapterKind),
    verification,
  });
}
