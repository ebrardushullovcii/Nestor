import { isResumeImportRunInProgress } from "@nestor/contracts";
import type { ResumeImportFieldCandidateSummary } from "@nestor/contracts";
import { getResumeImportStageFallbackSummary } from "./resume-import-quality-note";
import { resumeReadRefusedMessage } from "../../shared/notices/ai-account-import-message";
import type { useAiAccountRefusals } from "../../shared/notices/use-ai-account-needs";
import type { ProfileResumePanelProps } from "./profile-resume-panel-types";

/**
 * Written by `describeResumeImportStageFallback` in the import workflow. These
 * sentences say, in plain language, which part of the resume the configured
 * model never got to read. They are rendered on their own as the import
 * quality note, so they are kept out of the general notes list rather than
 * printed twice.
 */
const RESUME_IMPORT_STAGE_FALLBACK_PATTERN =
  /^job finder could not use the ai model for /;

export function getResumeImportStageFallbackNotes(
  warnings: readonly string[],
): string[] {
  return warnings.filter((warning) =>
    RESUME_IMPORT_STAGE_FALLBACK_PATTERN.test(warning.trim().toLowerCase()),
  );
}

/**
 * The notes Job Finder itself writes for the person after an import. The
 * stored list also carries the import model's own working notes ("No target
 * roles or salary statements; search_preferences omitted.", "Per
 * instructions, do not create…") and parser diagnostics; those are for
 * debugging and never shown under Import notes.
 */
const PERSON_FACING_IMPORT_NOTE_PATTERNS: readonly RegExp[] = [
  /^\d+ optional proof suggestions? (?:is|are) available to review\b/u,
  /^paste plain-text resume content\b/u,
  /^could not import\b/u,
  /^job finder could not read\b/u,
];

function isPersonFacingImportNote(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return PERSON_FACING_IMPORT_NOTE_PATTERNS.some((pattern) =>
    pattern.test(normalized),
  );
}

function shouldHideAnalysisWarning(value: string): boolean {
  const normalized = value.trim().toLowerCase();

  return (
    RESUME_IMPORT_STAGE_FALLBACK_PATTERN.test(normalized) ||
    normalized.includes("pdfplumber is unavailable") ||
    /^\d+ imported suggestions? still need review\b/.test(normalized) ||
    normalized.includes("pypdf is unavailable") ||
    normalized.includes(
      "python resume parser sidecar returned no usable parse",
    ) ||
    normalized.includes("python resume parser sidecar fallback:") ||
    normalized.includes(
      "fell back to the deterministic staged resume importer after the model call failed",
    ) ||
    normalized.includes("primary ai import stage failed:") ||
    normalized.includes(
      "fell back to the deterministic resume parser after the model call failed",
    ) ||
    normalized.includes("primary ai extraction failed:") ||
    // Vision-branch diagnostics are provider output, not advice for the user.
    normalized.includes("vision branch used") ||
    normalized.includes("configured resume vision provider failed") ||
    normalized.startsWith("error from provider (")
  );
}

function getFallbackResumeImportWarnings(
  warnings: readonly string[],
): string[] {
  // A named stage that lost its model call is the specific, actionable version
  // of this note, so it wins over the generic "a fallback path was used" copy.
  const stageFallbackNotes = getResumeImportStageFallbackNotes(warnings);

  if (stageFallbackNotes.length > 0) {
    return stageFallbackNotes;
  }

  const normalizedWarnings = warnings.map((warning) =>
    warning.trim().toLowerCase(),
  );
  const usedFallback = normalizedWarnings.some(
    (warning) =>
      warning.includes("python resume parser sidecar fallback:") ||
      warning.includes(
        "python resume parser sidecar returned no usable parse",
      ) ||
      warning.includes(
        "fell back to the deterministic staged resume importer after the model call failed",
      ) ||
      warning.includes(
        "fell back to the deterministic resume parser after the model call failed",
      ) ||
      warning.includes("primary ai import stage failed:") ||
      warning.includes("primary ai extraction failed:"),
  );

  if (!usedFallback) {
    return [];
  }

  return [
    "This import used a fallback parsing path, so review the imported details more closely before saving them.",
  ];
}

export function buildResumeRunCopy(
  {
    profile,
    latestResumeImportRun,
  }: Pick<ProfileResumePanelProps, "profile" | "latestResumeImportRun">,
  aiAccount: ReturnType<typeof useAiAccountRefusals>[number] | null,
) {
  const latestRunSummary = latestResumeImportRun
    ? latestResumeImportRun.status === "review_ready"
      ? `${latestResumeImportRun.candidateCounts.autoApplied} imported automatically, ${latestResumeImportRun.candidateCounts.needsReview} flagged for review during import.`
      : latestResumeImportRun.status === "applied"
        ? `${latestResumeImportRun.candidateCounts.autoApplied} imported automatically; the resume is ready to use.`
        : latestResumeImportRun.status === "failed"
          ? profile.baseResume.extractionStatus === "ready"
            ? "A later import step could not finish, but the details already extracted from this resume are in your profile."
            : "The latest resume import failed. Replace the file or refresh the import before relying on these details."
          : isResumeImportRunInProgress(latestResumeImportRun)
            ? "The latest resume import is still in progress."
            : null
    : null;
  // Run warnings are secondary: they never change the strip's status, they
  // only explain it in a quieter sentence underneath.
  const runWarning =
    latestResumeImportRun && latestResumeImportRun.status !== "failed"
      ? (latestResumeImportRun.warnings.find(
          (warning) =>
            !shouldHideAnalysisWarning(warning) &&
            /superseded|changed while|could not|not applied|timed out/i.test(
              warning,
            ),
        ) ?? null)
      : null;
  // Sections the AI account refused to read are the account's step, not a
  // resume or connection problem.
  const latestRunWarning =
    runWarning &&
    aiAccount &&
    latestResumeImportRun?.timing?.textStages.some(
      (stage) => stage.status !== "completed",
    )
      ? resumeReadRefusedMessage(aiAccount)
      : runWarning;

  return { latestRunSummary, latestRunWarning };
}

export function buildResumeImportWarnings(
  {
    profile,
    latestResumeImportRun,
  }: Pick<ProfileResumePanelProps, "profile" | "latestResumeImportRun">,
  latestResumeImportReviewCandidates: readonly ResumeImportFieldCandidateSummary[],
): {
  visibleAnalysisWarnings: string[];
  fallbackResumeImportWarnings: string[];
  resumeImportStageFallbackSummary: ReturnType<
    typeof getResumeImportStageFallbackSummary
  >;
} {
  const pendingReviewLabels = new Set(
    latestResumeImportReviewCandidates.map((candidate) =>
      candidate.label.trim().toLowerCase(),
    ),
  );
  const visibleAnalysisWarnings = profile.baseResume.analysisWarnings.filter(
    (warning) =>
      isPersonFacingImportNote(warning) &&
      !shouldHideAnalysisWarning(warning) &&
      !pendingReviewLabels.has(warning.trim().toLowerCase()),
  );
  const fallbackResumeImportWarnings = getFallbackResumeImportWarnings(
    profile.baseResume.analysisWarnings,
  );
  const resumeImportStageFallbackSummary = getResumeImportStageFallbackSummary(
    latestResumeImportRun,
  );

  return {
    visibleAnalysisWarnings,
    fallbackResumeImportWarnings,
    resumeImportStageFallbackSummary,
  };
}
