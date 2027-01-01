import type {
  SourceDebugWorkerAttempt,
  SourceIntelligenceArtifact,
} from "@nestor/contracts";
import { isSourceDebugRunDiagnostic } from "./source-instruction-evidence";
import { deduplicateTopicLines } from "./source-guidance-topics";

const DETAIL_GUIDANCE_OBSERVATION_PATTERN =
  /\b(?:detail (?:page|view|url|route|frame|content|section|pane|pattern)|job detail|job description|child frame|injected frame|iframe|canonical (?:url|link)|\/<[^<>]+>|\/\{[^{}]+\})\b/iu;

export function buildDetailGuidanceFromEvidence(input: {
  attempts: readonly SourceDebugWorkerAttempt[];
  intelligence: Pick<SourceIntelligenceArtifact, "collection">;
  explicitDetailGuidance?: readonly string[];
}): string[] {
  const orderedAttempts = [
    ...input.attempts.filter(
      (attempt) => attempt.phase !== "replay_verification",
    ),
    ...input.attempts.filter(
      (attempt) => attempt.phase === "replay_verification",
    ),
  ];

  const detailLines: string[] = [...(input.explicitDetailGuidance ?? [])];

  for (const attempt of orderedAttempts) {
    const isDetailPhase = attempt.phase === "job_detail_validation";
    const candidates = [
      ...(isDetailPhase ? [attempt.resultSummary] : []),
      ...attempt.confirmedFacts,
    ];
    for (const rawLine of candidates) {
      const line = rawLine.trim();
      if (!line || isSourceDebugRunDiagnostic(line, attempt)) {
        continue;
      }
      if (/^(?:apply note|reliable control|filter note):/iu.test(line)) {
        continue;
      }
      if (
        isDetailPhase ||
        /^detail note:/iu.test(line) ||
        DETAIL_GUIDANCE_OBSERVATION_PATTERN.test(line)
      ) {
        detailLines.push(line);
      }
    }
  }

  const patterns = input.intelligence.collection.detailRoutePatterns.map(
    (entry) => entry.pattern,
  );
  if (patterns.length > 0) {
    const joined = detailLines.join(" ").toLowerCase();
    const missingPatterns = patterns.filter((pattern) => {
      const normalizedPattern = pattern.toLowerCase();
      const angleVariant = normalizedPattern.replace(/\{([^{}]+)\}/gu, "<$1>");
      return (
        !joined.includes(normalizedPattern) && !joined.includes(angleVariant)
      );
    });
    if (missingPatterns.length > 0) {
      detailLines.push(
        `Detail note: Job detail pages follow observed route ${missingPatterns.length === 1 ? "pattern" : "patterns"} ${missingPatterns.join(", ")}.`,
      );
    }
  }

  return deduplicateTopicLines(detailLines);
}
