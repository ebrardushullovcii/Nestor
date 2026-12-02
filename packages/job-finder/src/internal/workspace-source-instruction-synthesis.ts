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

const NOTE_LABEL_PREFIX_PATTERN =
  /^(navigation note|reliable control|filter note|apply note|detail note):/iu;

const REPLAY_UPDATE_CUE_PATTERN =
  /\b(?:now|updated|changed|instead|actually|no longer|replaced|rather than|corrected|previously|was|not an?|doesn t|does not|without)\b/iu;

const NOTE_STOPWORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "for",
  "from",
  "has",
  "have",
  "in",
  "into",
  "is",
  "it",
  "its",
  "note",
  "of",
  "on",
  "or",
  "that",
  "the",
  "this",
  "to",
  "was",
  "were",
  "with",
]);

function extractNoteLabel(line: string): string | null {
  const match = NOTE_LABEL_PREFIX_PATTERN.exec(line.trim());
  return match ? match[1]!.toLowerCase() : null;
}

function extractTopicTokens(line: string): Set<string> {
  const withoutLabel = line.replace(NOTE_LABEL_PREFIX_PATTERN, "");
  const normalized = normalizeText(withoutLabel);
  const tokens = new Set<string>();
  for (const raw of normalized.split(/\s+/u)) {
    if (!raw || /^\d+$/u.test(raw) || raw.length < 3 || NOTE_STOPWORDS.has(raw)) {
      continue;
    }
    const singular =
      raw.length > 4 && raw.endsWith("s") && !raw.endsWith("ss")
        ? raw.slice(0, -1)
        : raw;
    tokens.add(singular);
  }
  return tokens;
}

function extractNumbers(line: string): Set<string> {
  const matches = line.match(/\b\d+\b/gu) ?? [];
  return new Set(matches);
}

function setsEqual(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left.size !== right.size) {
    return false;
  }
  for (const item of left) {
    if (!right.has(item)) {
      return false;
    }
  }
  return true;
}

function isSupersededByReplay(
  draftLine: string,
  replayLines: readonly string[],
): boolean {
  const draftTokens = extractTopicTokens(draftLine);
  if (draftTokens.size === 0) {
    return false;
  }
  const draftNumbers = extractNumbers(draftLine);
  const draftLabel = extractNoteLabel(draftLine);

  for (const replayLine of replayLines) {
    const replayTokens = extractTopicTokens(replayLine);
    if (replayTokens.size === 0) {
      continue;
    }

    let sharedCount = 0;
    for (const token of draftTokens) {
      if (replayTokens.has(token)) {
        sharedCount += 1;
      }
    }
    if (sharedCount === 0) {
      continue;
    }

    const minSize = Math.min(draftTokens.size, replayTokens.size);
    const overlapRatio = sharedCount / minSize;
    const replayNumbers = extractNumbers(replayLine);

    if (
      draftNumbers.size > 0 &&
      replayNumbers.size > 0 &&
      !setsEqual(draftNumbers, replayNumbers) &&
      (sharedCount >= 2 ||
        (sharedCount >= 1 &&
          (draftTokens.has("step") ||
            draftTokens.has("page") ||
            draftTokens.has("card") ||
            draftTokens.has("wizard"))))
    ) {
      return true;
    }

    const normalizedReplay = normalizeText(
      replayLine.replace(NOTE_LABEL_PREFIX_PATTERN, ""),
    );
    if (
      REPLAY_UPDATE_CUE_PATTERN.test(normalizedReplay) &&
      sharedCount >= 2 &&
      overlapRatio >= 0.25
    ) {
      return true;
    }

    const replayLabel = extractNoteLabel(replayLine);
    if (
      draftLabel &&
      replayLabel === draftLabel &&
      sharedCount >= 3 &&
      overlapRatio >= 0.6
    ) {
      return true;
    }
  }

  return false;
}

function mergeDraftAndReplayNotes(
  attempts: readonly SourceDebugWorkerAttempt[],
): {
  navigation: string[];
  search: string[];
  detail: string[];
  apply: string[];
} {
  const succeededReplayAttempts = attempts.filter(
    (attempt) =>
      attempt.phase === "replay_verification" &&
      attempt.outcome === "succeeded",
  );
  const latestReplayAttempt = succeededReplayAttempts.at(-1) ?? null;

  if (!latestReplayAttempt) {
    return fileCheckNotes(
      uniqueStrings(attempts.flatMap(collectAttemptInstructionGuidance)),
    );
  }

  const draftAttempts = attempts.filter(
    (attempt) => attempt.phase !== "replay_verification",
  );
  const replayFiled = fileCheckNotes(
    uniqueStrings(collectAttemptInstructionGuidance(latestReplayAttempt)),
  );
  const allReplayLines = uniqueStrings([
    ...replayFiled.navigation,
    ...replayFiled.search,
    ...replayFiled.detail,
    ...replayFiled.apply,
  ]);
  const draftFiled = fileCheckNotes(
    uniqueStrings(
      draftAttempts.flatMap((attempt) => {
        const lines = collectAttemptInstructionGuidance(attempt);
        if (
          replayFiled.apply.length > 0 &&
          attempt.phase === "apply_path_validation"
        ) {
          return lines.filter((line) => line !== attempt.resultSummary.trim());
        }
        return lines;
      }),
    ),
  );

  const replayHasFilterNotes = replayFiled.search.some((line) =>
    /^filter note:/iu.test(line),
  );
  const retainedDraftSearch = draftFiled.search.filter((line) => {
    if (replayHasFilterNotes && /^filter note:/iu.test(line)) {
      return false;
    }
    return !isSupersededByReplay(line, allReplayLines);
  });

  return {
    navigation: [
      ...draftFiled.navigation.filter(
        (line) => !isSupersededByReplay(line, allReplayLines),
      ),
      ...replayFiled.navigation,
    ],
    search: [...retainedDraftSearch, ...replayFiled.search],
    detail:
      replayFiled.detail.length > 0
        ? replayFiled.detail
        : draftFiled.detail.filter(
            (line) => !isSupersededByReplay(line, allReplayLines),
          ),
    apply:
      replayFiled.apply.length > 0
        ? replayFiled.apply
        : draftFiled.apply.filter(
            (line) => !isSupersededByReplay(line, allReplayLines),
          ),
  };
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
  const checkNotes = mergeDraftAndReplayNotes(attempts);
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
