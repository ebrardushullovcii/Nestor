import { resumeImportSavedAnswers } from "./resume-import-saved-answers";
import { ResumeImportStageUnreadError } from "@nestor/ai-providers";
import {
  CandidateProfileSchema,
  ResumeDocumentBundleSchema,
  ResumeImportFieldCandidateSchema,
  ResumeImportRunSchema,
  type AiProviderKind,
  type CandidateProfile,
  type JobSearchPreferences,
  type ResumeDocumentBundle,
  type ResumeImportFieldCandidate,
  type ResumeImportBranchStatus,
  type ResumeImportModelRoleState,
  type ResumeImportStageFallbackKind,
  type ResumeImportTextStage,
  type ResumeImportTextStageTiming,
  type ResumeImportRun,
  type ResumeImportVisionArtifact,
} from "@nestor/contracts";

import type { ProfileContext } from "./profile-context";
export { applyResolvedResumeImportCandidatesToWorkspace } from "./resume-import-apply";
export {
  countResumeImportCandidates,
  hasBlockingResumeImportCandidates,
  summarizeCandidateWarnings,
} from "./resume-import-candidate-utils";
import { applyResolvedResumeImportCandidatesToWorkspace } from "./resume-import-apply";
import {
  hasExplicitUserDecision,
  holdConcurrentImportCandidates,
  keepConcurrentImportEdits,
  type ImportEditComparison,
} from "./resume-import-concurrent-edits";
import {
  countResumeImportCandidates,
  hasBlockingResumeImportCandidates,
  RESUME_IMPORT_STAGES,
  summarizeCandidateWarnings,
  toCandidate,
} from "./resume-import-candidate-utils";
import { resolveResumeIdentity } from "./resume-identity";
import { separateInlineSkillCategories } from "./resume-import-source-validation";
import { extractLiteralCandidates } from "./resume-import-literal-extraction";
import { completeResumeImport } from "./resume-import-completeness";
import { enrichExperienceCandidatesFromNearbyMarkers } from "./resume-import-experience-markers";
import {
  NO_AI_PROVIDER_REASON,
  ResumeImportStageExtractionResultSchema,
  type ResumeImportExtractionStage,
  type ResumeImportStageExtractionResult,
  type ResumeVisionExtractionResult,
} from "@nestor/ai-providers";
import {
  isUntouchedFreshStartProfile,
  normalizeSharedMemoryCandidates,
  promoteGroundedSharedMemoryCandidates,
  reconcileCandidates,
} from "./resume-import-reconciliation";
import { createUniqueId, uniqueStrings, normalizeText } from "./shared";
import {
  deriveBaseResumeSourceIdentity,
  stripImportFormatting,
  isObject,
} from "./resume-import-common";
import { deriveResumeTimelineRepairProposals } from "./resume-timeline-repair";
import {
  buildResumeAnalysisCacheIdentity,
  cloneCachedResumeAnalysisArtifacts,
  findCompatibleResumeAnalysisCacheEntry,
  readResumeSourceHistory,
} from "./resume-analysis-cache";
import {
  markUnchangedSourceCandidatesSettled,
  preserveUserCorrectionsForUnchangedSource,
} from "./resume-import-unchanged-source";

/**
 * With a model, the model reads every section and nothing else reads the
 * resume (ADR 0041). Without one (tests, or a build with no AI at all) the
 * rule reader stands in: regex literals beside the built-in stage reader.
 */
function readsWithoutModel(ctx: Pick<ProfileContext, "aiClient">) {
  return ctx.aiClient.getStatus("writing").kind === "deterministic";
}

/**
 * The model returned a fact for this field: a value, not an empty slot.
 * Whether that fact is right is the model's call, not ours.
 */
function modelReturnedValue(candidate: ResumeImportFieldCandidate): boolean {
  if (candidate.resolutionReason === "empty_record_candidate") return false;
  const { value } = candidate;
  if (value === null) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (isObject(value))
    return Object.values(value).some(
      (entry) =>
        entry !== null &&
        entry !== false &&
        !(typeof entry === "string" && !entry.trim()) &&
        !(Array.isArray(entry) && entry.length === 0),
    );
  return true;
}

/**
 * Offline rule reader only (no model configured): its regex readings count
 * when a name, contact, role or school it found is in the text itself or was
 * seen on the page. With a model this is the model's call instead.
 */
function ruleReaderFoundResumeDetails(
  candidates: readonly ResumeImportFieldCandidate[],
  bundle: { fullText?: string | null },
): boolean {
  const sourceText = normalizeText(
    stripImportFormatting(bundle.fullText ?? ""),
  );
  const inText = (value: unknown) =>
    typeof value === "string" &&
    value.trim().length > 0 &&
    sourceText.includes(normalizeText(stripImportFormatting(value)));
  return candidates.some((candidate) => {
    if (
      ["invalid_source_structure", "empty_record_candidate"].includes(
        candidate.resolutionReason ?? "",
      )
    )
      return false;
    const seen = (candidate.visualEvidence?.length ?? 0) > 0;
    const { section, key } = candidate.target;
    if (
      (section === "identity" && key === "fullName") ||
      (section === "contact" && ["email", "phone"].includes(key))
    )
      return inText(candidate.value) || seen;
    if (
      ["experience", "education"].includes(section) &&
      isObject(candidate.value)
    )
      return (
        seen ||
        [
          candidate.value.companyName,
          candidate.value.schoolName,
          candidate.value.title,
          candidate.value.degree,
        ].some(inText)
      );
    return false;
  });
}

/** The rule reader's fill-ins for experience records, only without a model. */
function withRuleReaderMarkers(
  ctx: Pick<ProfileContext, "aiClient">,
  bundle: Parameters<typeof enrichExperienceCandidatesFromNearbyMarkers>[0],
  candidates: ResumeImportFieldCandidate[],
): ResumeImportFieldCandidate[] {
  return readsWithoutModel(ctx)
    ? enrichExperienceCandidatesFromNearbyMarkers(bundle, candidates)
    : candidates;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function normalizeInlineText(value: unknown): string {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
}

/**
 * A resume import that loses its optimistic-revision race is not a failed
 * import: extraction and reconciliation already succeeded. "failed" stays
 * reserved for extraction/parse failures. When a newer profile edit wins the
 * race, the current profile is kept and every candidate that would have been
 * applied automatically is instead held for the user's review.
 */
export const RESUME_IMPORT_SUPERSEDED_MESSAGE =
  "Your profile changed while this resume import was finishing. Your edits were kept, and the imported details are waiting for your review instead of being applied automatically.";
/**
 * The deferred visual-scan stage finalizes after the text stage already
 * applied its fields. Losing that later race must never rewrite the applied
 * run as failed; it only means the visual refinements were not applied.
 */
export const RESUME_IMPORT_VISION_SUPERSEDED_MESSAGE =
  "Your profile changed while the visual resume scan was finishing. The imported text details stayed applied; visual-scan refinements were not applied automatically.";
export const NO_USABLE_RESUME_MESSAGE =
  "No resume details were found in this file. Choose another file.";
export const RESUME_IMPORT_AI_UNAVAILABLE_MESSAGE =
  "The AI connection failed, so your resume could not be read. Your file is saved. Try again when the connection is back, or continue manually.";
const RESUME_IMPORT_HELD_FOR_REVIEW_REASON = "profile_changed_before_apply";

function holdChangedImportPreferences(
  candidates: ResumeImportFieldCandidate[],
  originalProfile: CandidateProfile,
  originalPreferences: JobSearchPreferences,
  latestProfile: CandidateProfile,
  latestPreferences: JobSearchPreferences,
): ResumeImportFieldCandidate[] {
  return candidates.map((candidate) => {
    const key = candidate.target.key;
    if (
      candidate.target.section !== "search_preferences" ||
      (key !== "targetRoles" && key !== "locations")
    )
      return candidate;
    const changed =
      JSON.stringify(originalProfile[key]) !==
        JSON.stringify(latestProfile[key]) ||
      JSON.stringify(originalPreferences[key]) !==
        JSON.stringify(latestPreferences[key]);
    if (
      !changed ||
      candidate.resolution === "rejected" ||
      candidate.resolution === "abstained"
    )
      return candidate;
    return {
      ...candidate,
      resolution: "needs_review",
      resolutionReason: "preferences_changed_during_import",
      resolvedAt: null,
    };
  });
}

/**
 * A degraded extraction stage still returns usable fields, so nothing downstream
 * can tell that the configured model was never consulted. These sentences are
 * the user-facing record of that, and every one of them starts with the shared
 * marker below so a renderer can find them without re-deriving the wording.
 */
export const RESUME_IMPORT_STAGE_FALLBACK_MESSAGE_PREFIX =
  "Job Finder could not use the AI model for";

const RESUME_IMPORT_STAGE_FALLBACK_SUBJECTS: Record<
  ResumeImportTextStage,
  string
> = {
  identity_summary: "your name, contact details, and summary",
  experience: "your work history",
  background: "your skills, education, and projects",
  shared_memory: "your reusable evidence and application answers",
};

function describeResumeImportFallbackCause(input: {
  kind: ResumeImportStageFallbackKind;
  reason?: string | null;
}): string {
  if (input.reason === NO_AI_PROVIDER_REASON) {
    return "no AI model is available right now";
  }
  return input.kind === "timeout"
    ? "the model did not answer in time"
    : "the model call failed";
}

export function describeResumeImportStageFallback(input: {
  stage: ResumeImportTextStage;
  kind: ResumeImportStageFallbackKind;
  reason?: string | null;
}): string {
  const cause = describeResumeImportFallbackCause(input);

  return `${RESUME_IMPORT_STAGE_FALLBACK_MESSAGE_PREFIX} ${RESUME_IMPORT_STAGE_FALLBACK_SUBJECTS[input.stage]} because ${cause}. It filled that part with its built-in text reader instead, so check those details before you rely on them, or import the file again to retry.`;
}

/**
 * When every model stage fell back, one sentence says so. Three sentences
 * that differed only in which part of the resume they named read as three
 * separate problems.
 */
export function describeWholeResumeImportFallback(input: {
  kind: ResumeImportStageFallbackKind;
  reason?: string | null;
}): string {
  const cause = describeResumeImportFallbackCause(input);
  return `${RESUME_IMPORT_STAGE_FALLBACK_MESSAGE_PREFIX} this import because ${cause}. It filled in your profile with its built-in text reader instead, so check the details before you rely on them, or import the file again later to retry.`;
}

function holdResumeImportCandidatesForReview(
  candidates: readonly ResumeImportFieldCandidate[],
): ResumeImportFieldCandidate[] {
  return candidates.map((candidate) =>
    candidate.resolution === "auto_applied"
      ? ResumeImportFieldCandidateSchema.parse({
          ...candidate,
          resolution: "needs_review",
          resolutionReason: RESUME_IMPORT_HELD_FOR_REVIEW_REASON,
          resolvedAt: null,
        })
      : candidate,
  );
}

function isSameStoredResumeDocument(
  left: CandidateProfile["baseResume"],
  right: CandidateProfile["baseResume"],
): boolean {
  return (
    left.id === right.id &&
    left.storagePath === right.storagePath &&
    (left.sha256 ?? null) === (right.sha256 ?? null) &&
    left.textContent === right.textContent
  );
}

/**
 * The stored resume this run is replacing, read once before any stage runs.
 * It is `null` when the persisted profile already moved past the revision the
 * caller captured, because then this run cannot prove which resume it
 * supersedes and must not replace whatever is there now.
 */
async function readSupersededBaseResume(
  ctx: ProfileContext,
  expectedProfileRevision: number,
): Promise<CandidateProfile["baseResume"] | null> {
  const current = await ctx.repository.getProfileWithRevision();
  return current.revision === expectedProfileRevision
    ? current.profile.baseResume
    : null;
}

/**
 * A foreground import that loses the revision race writes nothing, but by then
 * the chosen resume file has already been copied into the workspace and the
 * run plus every held review item are keyed to that new resume id. Leaving the
 * profile on the previous resume produces an orphaned file, a run whose bundle
 * can no longer be looked up by `profile.baseResume.id`, and review items that
 * would apply one person's details on top of another person's resume text.
 *
 * Attaching the copied file is therefore worth doing, but it is still a write
 * to the exact field the compare-and-swap protects, so it is allowed only when
 * it cannot take anything away:
 *  - the persisted resume must still be the one this run superseded, so a
 *    second import that already landed keeps the file the user picked last and
 *    an unrelated writer's resume edit is never rolled back; and
 *  - the resulting profile must stay identity-coherent, because writing an
 *    imported header that contradicts the visible identity hard-blocks resume
 *    generation, preview, export and approval with no way out.
 * When either check declines, the run simply stays superseded and its details
 * wait in review, which is the behaviour that predates the attach.
 */
async function attachImportedBaseResumeAfterStaleFinalization(input: {
  ctx: ProfileContext;
  currentProfile: CandidateProfile;
  currentRevision: number;
  supersededBaseResume: CandidateProfile["baseResume"] | null;
  importedBaseResume: CandidateProfile["baseResume"];
}): Promise<{ profile: CandidateProfile; revision: number } | null> {
  const current = input.currentProfile.baseResume;
  const imported = input.importedBaseResume;
  const superseded = input.supersededBaseResume;

  if (!superseded || isSameStoredResumeDocument(current, imported)) {
    return null;
  }

  if (!isSameStoredResumeDocument(current, superseded)) {
    return null;
  }

  const attachedProfile = CandidateProfileSchema.parse({
    ...input.currentProfile,
    baseResume: imported,
  });
  if (resolveResumeIdentity(attachedProfile).mismatchReasons.length > 0) {
    return null;
  }

  const commit = await input.ctx.repository.commitProfileUpdate(
    (profile) =>
      CandidateProfileSchema.parse({
        ...profile,
        baseResume: imported,
      }),
    { expectedRevision: input.currentRevision },
  );

  return commit.status === "applied"
    ? { profile: commit.profile, revision: commit.revision }
    : null;
}

async function finalizeResumeImportRunAtRevision(input: {
  ctx: ProfileContext;
  signal: AbortSignal | undefined;
  expectedProfileRevision: number;
  profile: CandidateProfile;
  searchPreferences: JobSearchPreferences;
  run: ResumeImportRun;
  documentBundles: readonly ResumeDocumentBundle[];
  fieldCandidates: readonly ResumeImportFieldCandidate[];
  /**
   * The stored resume this run replaces, captured before the run started. Only
   * the `hold_for_review` stale path uses it, to decide whether attaching the
   * copied import file would take away a newer writer's resume.
   */
  supersededBaseResume?: CandidateProfile["baseResume"] | null;
  /**
   * `hold_for_review` (default) persists the run as review-ready with every
   * would-be-applied candidate downgraded to needs-review. `report_only`
   * writes nothing on a stale outcome so the caller can retry against the
   * current revision or fall back to already-applied state.
   */
  staleMode?: "hold_for_review" | "report_only";
}): Promise<{
  status: "applied" | "stale";
  profile: CandidateProfile;
  searchPreferences: JobSearchPreferences;
  revision: number;
  run: ResumeImportRun;
  candidates: ResumeImportFieldCandidate[];
}> {
  throwIfImportStopped(input.signal);
  const outcome = await input.ctx.repository.finalizeResumeImportRun({
    savedAnswers: resumeImportSavedAnswers(input.fieldCandidates),
    profile: input.profile,
    searchPreferences: input.searchPreferences,
    run: input.run,
    documentBundles: input.documentBundles,
    fieldCandidates: input.fieldCandidates,
    expectedProfileRevision: input.expectedProfileRevision,
  });

  if (outcome.status === "applied") {
    return {
      ...outcome,
      run: input.run,
      candidates: [...input.fieldCandidates],
    };
  }

  throwIfImportStopped(input.signal);
  if (input.staleMode === "report_only") {
    return {
      ...outcome,
      run: input.run,
      candidates: [...input.fieldCandidates],
    };
  }

  const heldCandidates = holdResumeImportCandidatesForReview(
    input.fieldCandidates,
  );
  const supersededRun = ResumeImportRunSchema.parse({
    ...input.run,
    status: hasBlockingResumeImportCandidates(heldCandidates)
      ? "review_ready"
      : "applied",
    completedAt: new Date().toISOString(),
    warnings: uniqueStrings([
      ...input.run.warnings,
      RESUME_IMPORT_SUPERSEDED_MESSAGE,
    ]),
    errorMessage: null,
    candidateCounts: countResumeImportCandidates(heldCandidates),
  });
  await input.ctx.repository.replaceResumeImportRunArtifacts({
    run: supersededRun,
    documentBundles: input.documentBundles,
    fieldCandidates: heldCandidates,
  });
  throwIfImportStopped(input.signal);
  const attachedResume = await attachImportedBaseResumeAfterStaleFinalization({
    ctx: input.ctx,
    currentProfile: outcome.profile,
    currentRevision: outcome.revision,
    supersededBaseResume: input.supersededBaseResume ?? null,
    importedBaseResume: input.profile.baseResume,
  });

  return {
    ...outcome,
    profile: attachedResume?.profile ?? outcome.profile,
    revision: attachedResume?.revision ?? outcome.revision,
    run: supersededRun,
    candidates: heldCandidates,
  };
}

function promoteEducationScalarCandidates(
  candidates: readonly ResumeImportFieldCandidate[],
): ResumeImportFieldCandidate[] {
  const promoted: ResumeImportFieldCandidate[] = [];
  const scalarEducationCandidates = candidates.filter(
    (candidate) =>
      candidate.target.section === "education" &&
      candidate.target.key !== "record" &&
      !isObjectRecord(candidate.value),
  );

  for (const candidate of candidates) {
    if (
      candidate.target.section !== "education" ||
      candidate.target.key !== "record" ||
      typeof candidate.value !== "string"
    ) {
      promoted.push(candidate);
      continue;
    }

    const text = normalizeInlineText(candidate.value);
    const relatedScalars = scalarEducationCandidates.filter(
      (entry) =>
        normalizeInlineText(entry.value) &&
        text.includes(normalizeInlineText(entry.value)),
    );
    const schoolScalar = relatedScalars.find(
      (entry) =>
        /institution|school|university|college/i.test(entry.label) ||
        entry.target.key === "institution",
    );
    const degreeScalar = relatedScalars.find((entry) =>
      /degree|bachelor|master|phd/i.test(entry.label),
    );
    const startScalar = relatedScalars.find((entry) =>
      /start/i.test(entry.label),
    );
    const endScalar = relatedScalars.find((entry) =>
      /graduation|end/i.test(entry.label),
    );
    const dateRange = text.match(
      /((?:[A-Za-z]{3,9}\s+)?\d{4})\s*[–—-]\s*((?:[A-Za-z]{3,9}\s+)?\d{4}|present|current)/i,
    );
    const schoolName = normalizeInlineText(schoolScalar?.value) || null;
    let degree = normalizeInlineText(degreeScalar?.value) || null;
    let fieldOfStudy: string | null = null;

    if (degree) {
      const degreeWithField = degree.match(
        /^(.*?(?:degree|bachelor|master|phd)(?:\s*\([^)]*\))?)(?:\s+in\s+|,\s+)(.+)$/i,
      );
      if (degreeWithField) {
        degree = normalizeInlineText(degreeWithField[1]);
        fieldOfStudy = normalizeInlineText(degreeWithField[2]) || null;
      }
    }

    if (!schoolName || !degree) {
      promoted.push(candidate);
      continue;
    }

    promoted.push({
      ...candidate,
      value: {
        schoolName,
        degree,
        fieldOfStudy,
        location: null,
        startDate:
          normalizeInlineText(startScalar?.value) || dateRange?.[1] || null,
        endDate:
          normalizeInlineText(endScalar?.value) || dateRange?.[2] || null,
        summary: null,
      },
      normalizedValue: null,
      valuePreview: null,
      notes: uniqueStrings([
        ...candidate.notes,
        "education_scalar_record_promoted",
      ]),
    });
  }

  return promoted;
}

/** A refresh offers a new read for review; it never replaces confirmed facts. */
function refreshSuggestions(
  trigger: ResumeImportRun["trigger"],
  candidates: ResumeImportFieldCandidate[],
  originalProfile: CandidateProfile,
): ResumeImportFieldCandidate[] {
  const alreadyRead =
    originalProfile.baseResume.lastAnalyzedAt !== null ||
    originalProfile.baseResume.extractionStatus === "ready";
  return trigger !== "refresh" || !alreadyRead
    ? candidates
    : candidates.map((candidate) =>
        candidate.resolution === "auto_applied" &&
        !hasExplicitUserDecision(candidate)
          ? {
              ...candidate,
              resolution: "needs_review",
              resolutionReason: "resume_refresh_review",
              resolvedAt: null,
            }
          : candidate,
      );
}

type ResumeImportTrigger = ResumeImportRun["trigger"];

const CORE_RESUME_IMPORT_STAGES = RESUME_IMPORT_STAGES.filter(
  (stage): stage is Exclude<ResumeImportExtractionStage, "shared_memory"> =>
    stage !== "shared_memory",
);

type ResumeImportMeasuredStageOutcome = {
  outcome: ResumeImportStageExtractionOutcome;
  durationMs: number;
};

type ResumeImportBranchResult =
  | {
      ok: true;
      literalCandidates: ResumeImportFieldCandidate[];
      stageCandidates: ResumeImportFieldCandidate[];
      deferredSharedMemoryPromise: Promise<ResumeImportMeasuredStageOutcome> | null;
      providerKind: Extract<
        AiProviderKind,
        "deterministic" | "openai_compatible"
      > | null;
      providerLabel: string | null;
      warnings: string[];
    }
  | {
      ok: false;
      message: string;
    };

type ResumeImportStageExtractionOutcome =
  | {
      ok: true;
      stage: ResumeImportExtractionStage;
      result: ResumeImportStageExtractionResult;
    }
  | {
      ok: false;
      stage: ResumeImportExtractionStage;
      message: string;
      diagnostic: string;
    };

type ResumeVisionBranchResult =
  | {
      ok: true;
      result: ResumeVisionExtractionResult;
    }
  | {
      ok: false;
      skipped?: true;
      message: string;
    };

type ResumeVisionBranchDeferredResult = {
  ok: false;
  deferred: true;
  message: string;
};

type ResumeVisionBranchResolution =
  | ResumeVisionBranchResult
  | ResumeVisionBranchDeferredResult;

type PromiseSnapshot<T> =
  | {
      settled: false;
    }
  | {
      settled: true;
      value: T;
    };

export const RESUME_IMPORT_CANCELLED_MESSAGE =
  "Import stopped. Your file is saved; continue manually or try it again later.";

function throwIfImportStopped(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error(RESUME_IMPORT_CANCELLED_MESSAGE);
}

async function waitForImport<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) return promise;
  let stop!: () => void;
  const cancelled = new Promise<never>((_resolve, reject) => {
    stop = () => reject(new Error(RESUME_IMPORT_CANCELLED_MESSAGE));
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });
  try {
    const result = await Promise.race([promise, cancelled]);
    throwIfImportStopped(signal);
    return result;
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

function observePromise<T>(promise: Promise<T>): {
  promise: Promise<T>;
  getSnapshot: () => PromiseSnapshot<T>;
} {
  let snapshot: PromiseSnapshot<T> = { settled: false };
  const observedPromise = promise.then((value) => {
    snapshot = { settled: true, value };
    return value;
  });

  return {
    promise: observedPromise,
    getSnapshot: () => snapshot,
  };
}

function isTimeoutLikeMessage(message: string): boolean {
  return /timed out|timeout|aborted/i.test(message);
}

function branchStatusForFailure(message: string): "failed" | "timed_out" {
  return isTimeoutLikeMessage(message) ? "timed_out" : "failed";
}

function messageFromUnknownError(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function resumeImportStageFailureOutcome(
  stage: ResumeImportExtractionStage,
  error: unknown,
): Extract<ResumeImportStageExtractionOutcome, { ok: false }> {
  const message = messageFromUnknownError(
    error,
    "The extraction provider rejected the stage without an error message.",
  );

  return {
    ok: false,
    stage,
    message,
    // A section the model could not read says so in its own words, for the
    // person; anything else keeps the technical note.
    diagnostic:
      error instanceof ResumeImportStageUnreadError
        ? message
        : `Resume import ${stage} stage failed; other text stages continued. ${message}`,
  };
}

function visionBranchDeferredMessage(): string {
  return "Visual scan is still running. Your text import is ready, and visual reconciliation will continue in the background.";
}

function removeVisionDeferredWarnings(warnings: readonly string[]): string[] {
  return warnings.filter(
    (warning) =>
      !/^Visual scan is still running(?: after text import completed;|\.)/.test(
        warning,
      ),
  );
}

function toTextStageTiming(
  measured: ResumeImportMeasuredStageOutcome,
): ResumeImportTextStageTiming {
  const { outcome, durationMs } = measured;
  return {
    stage: outcome.stage,
    status: outcome.ok ? "completed" : branchStatusForFailure(outcome.message),
    providerKind: outcome.ok ? outcome.result.analysisProviderKind : null,
    providerLabel: outcome.ok ? outcome.result.analysisProviderLabel : null,
    durationMs,
    primaryProviderMs: outcome.ok
      ? (outcome.result.timing?.primaryProviderMs ?? null)
      : null,
    deterministicFallbackMs: outcome.ok
      ? (outcome.result.timing?.deterministicFallbackMs ?? null)
      : null,
    candidateCount: outcome.ok ? outcome.result.candidates.length : 0,
    fallbackKind: outcome.ok ? (outcome.result.fallback?.kind ?? null) : null,
    fallbackReason: outcome.ok
      ? (outcome.result.fallback?.reason ?? null)
      : null,
  };
}

function mergeTextStageTimings(
  existing: readonly ResumeImportTextStageTiming[] | undefined,
  incoming: readonly ResumeImportTextStageTiming[],
): ResumeImportTextStageTiming[] {
  const byStage = new Map<ResumeImportTextStage, ResumeImportTextStageTiming>();
  for (const entry of existing ?? []) {
    byStage.set(entry.stage, entry);
  }
  for (const entry of incoming) {
    byStage.set(entry.stage, entry);
  }
  return RESUME_IMPORT_STAGES.flatMap((stage) => {
    const entry = byStage.get(stage);
    return entry ? [entry] : [];
  });
}

async function readPersistedRunById(
  ctx: ProfileContext,
  runId: string,
  sourceResumeId: string,
): Promise<ResumeImportRun | null> {
  const runs = await ctx.repository.listResumeImportRuns({ sourceResumeId });
  return runs.find((entry) => entry.id === runId) ?? null;
}

async function runResumeImportStage(
  ctx: ProfileContext,
  input: ResumeImportWorkflowInput,
  bundle: ResumeDocumentBundle,
  stage: ResumeImportExtractionStage,
): Promise<ResumeImportMeasuredStageOutcome> {
  const started = performance.now();
  try {
    input.signal?.throwIfAborted();
    const rawResult = await ctx.aiClient.extractResumeImportStage({
      stage,
      existingProfile: input.profile,
      existingSearchPreferences: input.searchPreferences,
      documentBundle:
        stage === "background" && readsWithoutModel(ctx) && bundle.fullText
          ? {
              ...bundle,
              fullText: separateInlineSkillCategories(bundle.fullText),
            }
          : bundle,
      ...(input.signal ? { signal: input.signal } : {}),
    });
    const parsedResult =
      ResumeImportStageExtractionResultSchema.safeParse(rawResult);
    if (!parsedResult.success) {
      return {
        outcome: resumeImportStageFailureOutcome(stage, parsedResult.error),
        durationMs: Math.max(0, Math.round(performance.now() - started)),
      };
    }
    if (parsedResult.data.stage !== stage) {
      return {
        outcome: resumeImportStageFailureOutcome(
          stage,
          new Error(
            `The provider returned the ${parsedResult.data.stage} stage instead of ${stage}.`,
          ),
        ),
        durationMs: Math.max(0, Math.round(performance.now() - started)),
      };
    }
    return {
      outcome: {
        ok: true,
        stage,
        result: parsedResult.data,
      },
      durationMs: Math.max(0, Math.round(performance.now() - started)),
    };
  } catch (error) {
    return {
      outcome: resumeImportStageFailureOutcome(stage, error),
      durationMs: Math.max(0, Math.round(performance.now() - started)),
    };
  }
}

function getSharedMemoryWithoutBlockingCoreCompletion(
  observedSharedMemory: ReturnType<
    typeof observePromise<ResumeImportMeasuredStageOutcome>
  >,
): Promise<PromiseSnapshot<ResumeImportMeasuredStageOutcome>> {
  const current = observedSharedMemory.getSnapshot();
  if (current.settled) {
    return Promise.resolve(current);
  }

  let timer: NodeJS.Timeout | null = null;
  const nextTickPromise = new Promise<{ settled: false }>((resolve) => {
    timer = setTimeout(() => {
      resolve({ settled: false });
    }, 0);
  });

  return Promise.race([
    observedSharedMemory.promise.then((value) => ({
      settled: true as const,
      value,
    })),
    nextTickPromise,
  ]).finally(() => {
    if (timer) {
      clearTimeout(timer);
    }
  });
}

function getVisionBranchWithoutBlockingTextCompletion(
  observedVisionBranch: ReturnType<
    typeof observePromise<ResumeVisionBranchResult>
  >,
): Promise<ResumeVisionBranchResolution> {
  let timer: NodeJS.Timeout | null = null;
  const nextTickPromise = new Promise<{ settled: false }>((resolve) => {
    timer = setTimeout(() => {
      resolve({ settled: false });
    }, 0);
  });

  return Promise.race([
    observedVisionBranch.promise.then((value) => ({
      settled: true as const,
      value,
    })),
    nextTickPromise,
  ])
    .then((outcome) => {
      if (outcome.settled) {
        return outcome.value;
      }

      return {
        ok: false as const,
        deferred: true as const,
        message: visionBranchDeferredMessage(),
      };
    })
    .finally(() => {
      if (timer) {
        clearTimeout(timer);
      }
    });
}

function isDeferredVisionBranch(
  visionBranch: ResumeVisionBranchResolution,
): visionBranch is ResumeVisionBranchDeferredResult {
  return !visionBranch.ok && "deferred" in visionBranch;
}

function mergeCurrentResolution(
  candidate: ResumeImportFieldCandidate,
  currentCandidate: ResumeImportFieldCandidate | undefined,
): ResumeImportFieldCandidate {
  if (!currentCandidate || !hasExplicitUserDecision(currentCandidate)) {
    return candidate;
  }

  return {
    ...candidate,
    resolution: currentCandidate.resolution,
    resolutionReason: currentCandidate.resolutionReason,
    resolvedAt: currentCandidate.resolvedAt,
    value: currentCandidate.value,
    normalizedValue: currentCandidate.normalizedValue,
    valuePreview: currentCandidate.valuePreview,
    evidenceText: currentCandidate.evidenceText,
    confidence: currentCandidate.confidence,
    notes: currentCandidate.notes,
    alternatives: currentCandidate.alternatives,
    conflictChoices: currentCandidate.conflictChoices,
    visualEvidence: currentCandidate.visualEvidence,
  };
}

function preserveCurrentCandidateDecisions(
  nextCandidates: readonly ResumeImportFieldCandidate[],
  currentCandidates: readonly ResumeImportFieldCandidate[],
): ResumeImportFieldCandidate[] {
  const currentById = new Map(
    currentCandidates.map((candidate) => [candidate.id, candidate]),
  );

  return nextCandidates.map((candidate) =>
    mergeCurrentResolution(candidate, currentById.get(candidate.id)),
  );
}

async function preserveLatestCandidateDecisions(
  ctx: ProfileContext,
  runId: string,
  candidates: readonly ResumeImportFieldCandidate[],
): Promise<ResumeImportFieldCandidate[]> {
  return preserveCurrentCandidateDecisions(
    candidates,
    await ctx.repository.listResumeImportFieldCandidates({ runId }),
  );
}

function branchStateFromVisionResolution(input: {
  current: ResumeImportModelRoleState["vision"];
  visionBranch: ResumeVisionBranchResolution;
  visionTimeoutMs: number | null;
}) {
  const { current, visionBranch, visionTimeoutMs } = input;

  if (visionBranch.ok) {
    return {
      ...current,
      status: visionBranch.result.primaryErrorMessage
        ? branchStatusForFailure(visionBranch.result.primaryErrorMessage)
        : ("completed" as const),
      completedAt: new Date().toISOString(),
      providerKind: visionBranch.result.analysisProviderKind,
      providerLabel: visionBranch.result.analysisProviderLabel,
      timeoutMs: visionTimeoutMs,
      warning: null,
      errorMessage: visionBranch.result.primaryErrorMessage,
      candidateCount: visionBranch.result.candidates.length,
    };
  }

  if (isDeferredVisionBranch(visionBranch)) {
    return {
      ...current,
      status: "running" as const,
      completedAt: null,
      providerKind: current.providerKind,
      providerLabel: current.providerLabel,
      timeoutMs: visionTimeoutMs,
      warning: visionBranch.message,
      errorMessage: null,
      candidateCount: 0,
    };
  }

  return {
    ...current,
    status:
      "skipped" in visionBranch
        ? ("skipped" as const)
        : branchStatusForFailure(visionBranch.message),
    completedAt: new Date().toISOString(),
    providerKind: null,
    providerLabel: null,
    timeoutMs: visionTimeoutMs,
    warning: visionBranch.message,
    errorMessage: "skipped" in visionBranch ? null : visionBranch.message,
    candidateCount: 0,
  };
}

async function completeDeferredVisionBranch(input: {
  ctx: ProfileContext;
  promise: Promise<ResumeVisionBranchResult>;
  bundle: ResumeDocumentBundle;
  run: ResumeImportRun;
  runId: string;
  now: string;
  textCandidates: readonly ResumeImportFieldCandidate[];
  baselineProfile: CandidateProfile;
  baselineSearchPreferences: JobSearchPreferences;
  textStageEdits: ImportEditComparison | null;
  priorSourceCandidates?: readonly ResumeImportFieldCandidate[];
  visionTimeoutMs: number | null;
  /** A stopped import writes nothing more, even from this late branch. */
  signal?: AbortSignal;
}): Promise<void> {
  const { ctx, promise, bundle, runId, now, textCandidates, visionTimeoutMs } =
    input;
  // The text stage already finalized this run as applied/review-ready. Keep
  // that persisted truth as the fallback if the visual refinements cannot be
  // applied; the run must never regress to "failed" because of a lost race.
  const appliedTextStageRun = input.run;
  let run = input.run;
  const settleSupersededVision = async (
    candidates: readonly ResumeImportFieldCandidate[],
  ) => {
    const supersededRun = ResumeImportRunSchema.parse({
      ...appliedTextStageRun,
      warnings: uniqueStrings([
        ...removeVisionDeferredWarnings(appliedTextStageRun.warnings),
        RESUME_IMPORT_VISION_SUPERSEDED_MESSAGE,
      ]),
      errorMessage: null,
      modelRoles: {
        ...modelRolesFor(run),
        vision: {
          ...modelRolesFor(run).vision,
          status: "skipped",
          completedAt: new Date().toISOString(),
          warning: RESUME_IMPORT_VISION_SUPERSEDED_MESSAGE,
          errorMessage: null,
          candidateCount: 0,
        },
        adjudication: modelRolesFor(appliedTextStageRun).adjudication,
      },
    });
    const fieldCandidates = await preserveLatestCandidateDecisions(
      ctx,
      runId,
      candidates,
    );
    if (input.signal?.aborted) return;
    await ctx.repository.replaceResumeImportRunArtifacts({
      run: supersededRun,
      documentBundles: [bundle],
      fieldCandidates,
    });
  };

  try {
    const visionBranch = await waitForImport(promise, input.signal);
    const currentCandidates =
      await ctx.repository.listResumeImportFieldCandidates({ runId });
    // Read the profile together with its current revision: the text stage
    // finalized against an older epoch, and any ordinary profile write since
    // then (setup save, review confirmation, copilot apply) advanced it. The
    // visual scan merges onto this latest profile, so its compare-and-swap
    // must target this revision, not the one the text stage produced.
    const latestProfileState = await ctx.repository.getProfileWithRevision();
    let latestProfile = CandidateProfileSchema.parse(
      latestProfileState.profile,
    );
    if (
      !isSameStoredResumeDocument(
        latestProfile.baseResume,
        input.baselineProfile.baseResume,
      )
    ) {
      await settleSupersededVision(currentCandidates);
      return;
    }
    let latestProfileRevision = latestProfileState.revision;
    let latestSearchPreferences = await ctx.repository.getSearchPreferences();
    const currentTextCandidates = currentCandidates.filter(
      (candidate) =>
        candidate.sourceKind !== "vision_omni" &&
        candidate.sourceKind !== "adjudicator" &&
        (readsWithoutModel(ctx) ||
          candidate.resolutionReason !== "grounded_completeness_suggestion"),
    );
    const preservedTextCandidates =
      currentTextCandidates.length > 0
        ? currentTextCandidates
        : [...textCandidates];
    const visionCandidates = visionBranch.ok
      ? visionBranch.result.candidates.map((candidate, index) =>
          toCandidate(
            bundle,
            runId,
            "vision_omni",
            now,
            candidate,
            10_000 + index,
          ),
        )
      : [];
    const provisionalCandidates = promoteEducationScalarCandidates(
      normalizeSharedMemoryCandidates(
        withRuleReaderMarkers(ctx, bundle, [
          ...preservedTextCandidates,
          ...visionCandidates,
        ]),
      ),
    );
    const persistedRunBeforeVision = await readPersistedRunById(
      ctx,
      runId,
      bundle.sourceResumeId,
    );
    if (persistedRunBeforeVision?.timing) {
      run = ResumeImportRunSchema.parse({
        ...run,
        timing: {
          ...persistedRunBeforeVision.timing,
          textStages: mergeTextStageTimings(
            run.timing?.textStages,
            persistedRunBeforeVision.timing.textStages,
          ),
        },
      });
    }

    // The text stage already settled this run. The visual scan's progress
    // lives on `modelRoles.vision`; the run keeps its settled status so a
    // snapshot read meanwhile never mistakes it for a text import that was
    // cut off.
    run = ResumeImportRunSchema.parse({
      ...run,
      status: appliedTextStageRun.status,
      visionProviderKind: visionBranch.ok
        ? visionBranch.result.analysisProviderKind
        : (run.visionProviderKind ?? null),
      visionProviderLabel: visionBranch.ok
        ? visionBranch.result.analysisProviderLabel
        : (run.visionProviderLabel ?? null),
      modelRoles: {
        ...modelRolesFor(run),
        vision: branchStateFromVisionResolution({
          current: modelRolesFor(run).vision,
          visionBranch,
          visionTimeoutMs,
        }),
      },
    });

    const fieldCandidates = await preserveLatestCandidateDecisions(
      ctx,
      runId,
      provisionalCandidates,
    );
    if (input.signal?.aborted) return;
    await ctx.repository.replaceResumeImportRunArtifacts({
      run,
      documentBundles: [bundle],
      fieldCandidates,
    });

    let reconciledCandidates = preserveCurrentCandidateDecisions(
      promoteGroundedSharedMemoryCandidates(
        reconcileCandidates(
          latestProfile,
          latestSearchPreferences,
          provisionalCandidates,
          bundle,
          { readByModel: !readsWithoutModel(ctx) },
        ),
      ),
      currentCandidates,
    );
    const adjudicationStartedAt = new Date().toISOString();
    run = ResumeImportRunSchema.parse({
      ...run,
      status: appliedTextStageRun.status,
      modelRoles: {
        ...modelRolesFor(run),
        adjudication: {
          ...modelRolesFor(run).adjudication,
          status: hasReviewableTextVisionConflict(reconciledCandidates)
            ? "running"
            : "skipped",
          startedAt: hasReviewableTextVisionConflict(reconciledCandidates)
            ? adjudicationStartedAt
            : modelRolesFor(run).adjudication.startedAt,
        },
      },
    });
    reconciledCandidates = await preserveLatestCandidateDecisions(
      ctx,
      runId,
      reconciledCandidates,
    );
    if (input.signal?.aborted) return;
    await ctx.repository.replaceResumeImportRunArtifacts({
      run,
      documentBundles: [bundle],
      fieldCandidates: reconciledCandidates,
    });

    const adjudicationResult = await maybeAdjudicateResumeImportCandidates(
      ctx,
      {
        profile: latestProfile,
        searchPreferences: latestSearchPreferences,
        bundle,
        runId,
        now,
        candidates: reconciledCandidates,
        signal: input.signal,
      },
    );
    reconciledCandidates = preserveCurrentCandidateDecisions(
      promoteGroundedSharedMemoryCandidates(
        reconcileCandidates(
          latestProfile,
          latestSearchPreferences,
          adjudicationResult.candidates,
          bundle,
          { readByModel: !readsWithoutModel(ctx) },
        ),
      ),
      currentCandidates,
    );

    reconciledCandidates = await preserveLatestCandidateDecisions(
      ctx,
      runId,
      reconciledCandidates,
    );

    const analysisWarnings = uniqueStrings([
      ...removeVisionDeferredWarnings(run.warnings),
      ...(!visionBranch.ok && !("skipped" in visionBranch)
        ? [visionBranch.message]
        : []),
      ...summarizeCandidateWarnings(reconciledCandidates),
    ]);
    const hasBlockingReviewCandidates =
      hasBlockingResumeImportCandidates(reconciledCandidates);

    run = ResumeImportRunSchema.parse({
      ...run,
      status: hasBlockingReviewCandidates ? "review_ready" : "applied",
      completedAt: new Date().toISOString(),
      warnings: analysisWarnings,
      candidateCounts: countResumeImportCandidates(reconciledCandidates),
      modelRoles: {
        ...modelRolesFor(run),
        adjudication: {
          ...modelRolesFor(run).adjudication,
          status: adjudicationResult.status,
          completedAt: new Date().toISOString(),
          providerKind: adjudicationResult.providerKind,
          providerLabel: adjudicationResult.providerLabel,
          warning: null,
          errorMessage: adjudicationResult.errorMessage,
          candidateCount: reconciledCandidates.filter(
            (candidate) => candidate.sourceKind === "adjudicator",
          ).length,
        },
      },
    });

    const finalizeVisionStage = (candidates: ResumeImportFieldCandidate[]) => {
      const current = {
        profile: latestProfile,
        searchPreferences: latestSearchPreferences,
      };
      const edits: ImportEditComparison[] = [
        {
          before: {
            profile: input.baselineProfile,
            searchPreferences: input.baselineSearchPreferences,
          },
          after: current,
        },
      ];
      if (input.textStageEdits) edits.push(input.textStageEdits);
      const heldCandidates = preserveUserCorrectionsForUnchangedSource({
        candidates: holdConcurrentImportCandidates(
          refreshSuggestions(run.trigger, candidates, input.baselineProfile),
          edits,
        ),
        priorSourceCandidates: input.priorSourceCandidates ?? [],
        profile: latestProfile,
        now,
      });
      reconciledCandidates = heldCandidates;
      run = ResumeImportRunSchema.parse({
        ...run,
        status: hasBlockingResumeImportCandidates(heldCandidates)
          ? "review_ready"
          : "applied",
        candidateCounts: countResumeImportCandidates(heldCandidates),
      });
      const imported = applyResolvedResumeImportCandidatesToWorkspace({
        ...current,
        candidates: heldCandidates.filter(
          (candidate) => !hasExplicitUserDecision(candidate),
        ),
        analysisProviderKind: run.analysisProviderKind,
        analysisProviderLabel: run.analysisProviderLabel,
        analysisWarnings,
      });
      const merged = keepConcurrentImportEdits(imported, current, edits);
      return finalizeResumeImportRunAtRevision({
        ctx,
        signal: input.signal,
        expectedProfileRevision: latestProfileRevision,
        profile: merged.profile,
        searchPreferences: merged.searchPreferences,
        run,
        documentBundles: [bundle],
        fieldCandidates: heldCandidates,
        staleMode: "report_only",
      });
    };

    let finalization = await finalizeVisionStage(reconciledCandidates);

    if (finalization.status === "stale") {
      // One bounded retry: a profile write landed during reconciliation.
      // Re-read the current profile, re-reconcile the already adjudicated
      // candidates against it (no further model calls), and try once more.
      const retryProfileState = await ctx.repository.getProfileWithRevision();
      latestProfile = CandidateProfileSchema.parse(retryProfileState.profile);
      if (
        !isSameStoredResumeDocument(
          latestProfile.baseResume,
          input.baselineProfile.baseResume,
        )
      ) {
        await settleSupersededVision(currentCandidates);
        return;
      }
      latestProfileRevision = retryProfileState.revision;
      latestSearchPreferences = await ctx.repository.getSearchPreferences();
      reconciledCandidates = await preserveLatestCandidateDecisions(
        ctx,
        runId,
        preserveCurrentCandidateDecisions(
          promoteGroundedSharedMemoryCandidates(
            reconcileCandidates(
              latestProfile,
              latestSearchPreferences,
              adjudicationResult.candidates,
              bundle,
              { readByModel: !readsWithoutModel(ctx) },
            ),
          ),
          currentCandidates,
        ),
      );
      finalization = await finalizeVisionStage(reconciledCandidates);
    }

    if (finalization.status === "stale")
      await settleSupersededVision(currentCandidates);
  } catch (error) {
    if (input.signal?.aborted) return;
    const message = messageFromUnknownError(
      error,
      "Deferred resume vision branch failed.",
    );
    const failedRun = ResumeImportRunSchema.parse({
      ...run,
      // A failed visual scan never takes back what the text stage applied.
      status: appliedTextStageRun.status,
      completedAt: appliedTextStageRun.completedAt,
      modelRoles: {
        ...modelRolesFor(run),
        vision: {
          ...modelRolesFor(run).vision,
          status: branchStatusForFailure(message),
          completedAt: new Date().toISOString(),
          timeoutMs: visionTimeoutMs,
          errorMessage: message,
          warning: message,
        },
      },
      warnings: uniqueStrings([...run.warnings, message]),
    });
    const currentCandidates =
      await ctx.repository.listResumeImportFieldCandidates({ runId });
    if (input.signal?.aborted) return;
    await ctx.repository.replaceResumeImportRunArtifacts({
      run: failedRun,
      documentBundles: [bundle],
      fieldCandidates: currentCandidates,
    });
  }
}

function scheduleDeferredVisionBranchCompletion(
  input: Parameters<typeof completeDeferredVisionBranch>[0],
): Promise<void> {
  input.ctx.activeResumeVisionRunIds.add(input.runId);
  const work = completeDeferredVisionBranch(input)
    .catch((error: unknown) => {
      console.error("Deferred resume vision branch completion failed.", error);
    })
    .finally(() => {
      input.ctx.activeResumeVisionRunIds.delete(input.runId);
      input.ctx.backgroundWork.delete(work);
    });
  input.ctx.backgroundWork.add(work);
  return work;
}

function withSharedMemoryTiming(
  targetRun: ResumeImportRun,
  stageTiming: ResumeImportTextStageTiming,
  extraWarnings: readonly string[],
): ResumeImportRun {
  const existingTiming = targetRun.timing;
  return ResumeImportRunSchema.parse({
    ...targetRun,
    warnings: uniqueStrings([...targetRun.warnings, ...extraWarnings]),
    ...(existingTiming
      ? {
          timing: {
            ...existingTiming,
            textStages: mergeTextStageTimings(existingTiming.textStages, [
              stageTiming,
            ]),
          },
        }
      : {}),
  });
}

async function completeDeferredSharedMemoryStage(input: {
  ctx: ProfileContext;
  promise: Promise<ResumeImportMeasuredStageOutcome>;
  bundle: ResumeDocumentBundle;
  run: ResumeImportRun;
  runId: string;
  now: string;
  baselineProfile: CandidateProfile;
  baselineSearchPreferences: JobSearchPreferences;
  priorSourceCandidates?: readonly ResumeImportFieldCandidate[];
  signal?: AbortSignal;
}): Promise<void> {
  const { ctx, promise, bundle, runId, now } = input;

  try {
    if (input.signal?.aborted) return;
    const measured = await waitForImport(promise, input.signal);
    if (input.signal?.aborted) return;

    const stageTiming = toTextStageTiming(measured);
    const persistedRun =
      (await readPersistedRunById(ctx, runId, bundle.sourceResumeId)) ??
      input.run;
    if (input.signal?.aborted) return;

    if (!measured.outcome.ok) {
      await ctx.repository.upsertResumeImportRun(
        withSharedMemoryTiming(persistedRun, stageTiming, [
          measured.outcome.diagnostic,
        ]),
      );
      return;
    }

    const { result } = measured.outcome;
    const stageFallbackWarnings = result.fallback
      ? [
          describeResumeImportStageFallback({
            stage: "shared_memory",
            kind: result.fallback.kind,
            reason: result.fallback.reason,
          }),
        ]
      : [];
    const rawSharedMemoryCandidates = result.candidates.map(
      (candidate, index) =>
        toCandidate(
          bundle,
          runId,
          "model_shared_memory",
          now,
          candidate,
          index,
        ),
    );

    if (rawSharedMemoryCandidates.length === 0) {
      await ctx.repository.upsertResumeImportRun(
        withSharedMemoryTiming(
          persistedRun,
          stageTiming,
          stageFallbackWarnings,
        ),
      );
      return;
    }

    const attemptMerge = async (): Promise<"applied" | "stale" | "skipped"> => {
      if (input.signal?.aborted) return "skipped";
      const latestProfileState = await ctx.repository.getProfileWithRevision();
      const latestProfile = CandidateProfileSchema.parse(
        latestProfileState.profile,
      );
      const latestSearchPreferences =
        await ctx.repository.getSearchPreferences();
      const currentCandidates =
        await ctx.repository.listResumeImportFieldCandidates({ runId });
      const latestRun =
        (await readPersistedRunById(ctx, runId, bundle.sourceResumeId)) ??
        persistedRun;
      if (input.signal?.aborted) return "skipped";

      if (
        !isSameStoredResumeDocument(
          latestProfile.baseResume,
          input.baselineProfile.baseResume,
        )
      ) {
        await ctx.repository.upsertResumeImportRun(
          withSharedMemoryTiming(latestRun, stageTiming, stageFallbackWarnings),
        );
        return "skipped";
      }

      const normalizedSharedMemory = normalizeSharedMemoryCandidates(
        rawSharedMemoryCandidates,
      );
      const reconciledSharedMemory = reconcileCandidates(
        latestProfile,
        latestSearchPreferences,
        normalizedSharedMemory,
        bundle,
        { readByModel: !readsWithoutModel(ctx) },
      );
      const sharedMemoryIds = new Set(
        reconciledSharedMemory.map((candidate) => candidate.id),
      );
      const nonSharedMemoryCurrent = currentCandidates.filter(
        (candidate) => candidate.sourceKind !== "model_shared_memory",
      );
      const promotedSharedMemory = promoteGroundedSharedMemoryCandidates([
        ...nonSharedMemoryCurrent,
        ...reconciledSharedMemory,
      ]).filter((candidate) => sharedMemoryIds.has(candidate.id));
      const finalSharedMemory = preserveUserCorrectionsForUnchangedSource({
        candidates: refreshSuggestions(
          latestRun.trigger,
          holdChangedImportPreferences(
            promotedSharedMemory,
            input.baselineProfile,
            input.baselineSearchPreferences,
            latestProfile,
            latestSearchPreferences,
          ),
          input.baselineProfile,
        ),
        // Basics may have saved contact details, and the person may
        // already have corrected them, before this reading completed.
        priorSourceCandidates: [
          ...nonSharedMemoryCurrent.filter(
            ({ target }) => target.section === "contact",
          ),
          ...(input.priorSourceCandidates ?? []),
        ],
        profile: latestProfile,
        now,
      });
      const mergedCandidates = [
        ...nonSharedMemoryCurrent,
        ...finalSharedMemory,
      ];
      const extraWarnings = uniqueStrings([
        ...stageFallbackWarnings,
        ...summarizeCandidateWarnings(finalSharedMemory),
      ]);
      const updatedRun = ResumeImportRunSchema.parse({
        ...withSharedMemoryTiming(latestRun, stageTiming, extraWarnings),
        status: hasBlockingResumeImportCandidates(mergedCandidates)
          ? "review_ready"
          : latestRun.status,
        candidateCounts: countResumeImportCandidates(mergedCandidates),
      });
      const profileWarnings = uniqueStrings([
        ...latestProfile.baseResume.analysisWarnings,
        ...extraWarnings,
      ]);
      const mergedWorkspace = applyResolvedResumeImportCandidatesToWorkspace({
        profile: latestProfile,
        proofSource: input.baselineProfile,
        searchPreferences: latestSearchPreferences,
        candidates: finalSharedMemory,
        analysisProviderKind: updatedRun.analysisProviderKind,
        analysisProviderLabel: updatedRun.analysisProviderLabel,
        analysisWarnings: profileWarnings,
      });

      const finalization = await finalizeResumeImportRunAtRevision({
        ctx,
        signal: input.signal,
        expectedProfileRevision: latestProfileState.revision,
        profile: mergedWorkspace.profile,
        searchPreferences: mergedWorkspace.searchPreferences,
        run: updatedRun,
        documentBundles: [bundle],
        fieldCandidates: mergedCandidates,
        staleMode: "report_only",
      });
      return finalization.status;
    };

    let mergeStatus = await attemptMerge();
    if (mergeStatus === "stale") {
      mergeStatus = await attemptMerge();
    }
    if (mergeStatus === "stale" && !input.signal?.aborted) {
      const latestRun =
        (await readPersistedRunById(ctx, runId, bundle.sourceResumeId)) ??
        persistedRun;
      if (input.signal?.aborted) return;
      await ctx.repository.upsertResumeImportRun(
        withSharedMemoryTiming(latestRun, stageTiming, stageFallbackWarnings),
      );
    }
  } catch (error) {
    if (input.signal?.aborted) return;
    console.error("Deferred resume shared_memory stage failed.", error);
  }
}

function scheduleDeferredSharedMemoryCompletion(
  input: Parameters<typeof completeDeferredSharedMemoryStage>[0],
): Promise<void> {
  const work = completeDeferredSharedMemoryStage(input)
    .catch((error: unknown) => {
      console.error(
        "Deferred resume shared_memory stage completion failed.",
        error,
      );
    })
    .finally(() => {
      input.ctx.backgroundWork.delete(work);
    });
  input.ctx.backgroundWork.add(work);
  return work;
}

function modelRolesFor(run: ResumeImportRun): ResumeImportModelRoleState {
  return (
    run.modelRoles ?? {
      text: {
        status: "not_started",
        startedAt: null,
        completedAt: null,
        providerKind: null,
        providerLabel: null,
        warning: null,
        errorMessage: null,
        timeoutMs: null,
        candidateCount: 0,
      },
      vision: {
        status: "not_started",
        startedAt: null,
        completedAt: null,
        providerKind: null,
        providerLabel: null,
        warning: null,
        errorMessage: null,
        timeoutMs: null,
        candidateCount: 0,
      },
      adjudication: {
        status: "not_started",
        startedAt: null,
        completedAt: null,
        providerKind: null,
        providerLabel: null,
        warning: null,
        errorMessage: null,
        timeoutMs: null,
        candidateCount: 0,
      },
    }
  );
}

function hasReviewableTextVisionConflict(
  candidates: readonly ResumeImportFieldCandidate[],
): boolean {
  return candidates.some(
    (candidate) =>
      candidate.resolution === "needs_review" &&
      (candidate.conflictChoices ?? []).some(
        (choice) => choice.sourceLabel === "Document text",
      ) &&
      (candidate.conflictChoices ?? []).some(
        (choice) => choice.sourceLabel === "Visual scan",
      ),
  );
}

async function maybeAdjudicateResumeImportCandidates(
  ctx: ProfileContext,
  input: {
    signal: AbortSignal | undefined;
    profile: CandidateProfile;
    searchPreferences: JobSearchPreferences;
    bundle: ResumeDocumentBundle;
    runId: string;
    now: string;
    candidates: readonly ResumeImportFieldCandidate[];
  },
): Promise<{
  candidates: ResumeImportFieldCandidate[];
  status: ResumeImportBranchStatus;
  providerKind: AiProviderKind | null;
  providerLabel: string | null;
  errorMessage: string | null;
}> {
  throwIfImportStopped(input.signal);
  if (!hasReviewableTextVisionConflict(input.candidates)) {
    return {
      candidates: [...input.candidates],
      status: "skipped",
      providerKind: null,
      providerLabel: null,
      errorMessage: null,
    };
  }

  if (!ctx.aiClient.adjudicateResumeImportCandidates) {
    return {
      candidates: [...input.candidates],
      status: "skipped",
      providerKind: null,
      providerLabel: null,
      errorMessage: null,
    };
  }

  try {
    const result = await waitForImport(
      ctx.aiClient.adjudicateResumeImportCandidates({
        existingProfile: input.profile,
        existingSearchPreferences: input.searchPreferences,
        documentBundle: input.bundle,
        candidates: input.candidates,
        ...(input.signal ? { signal: input.signal } : {}),
      }),
      input.signal,
    );
    const adjudicatedCandidates = result.candidates.map((candidate, index) =>
      toCandidate(
        input.bundle,
        input.runId,
        "adjudicator",
        input.now,
        candidate,
        20_000 + index,
      ),
    );

    return {
      candidates: [...input.candidates, ...adjudicatedCandidates],
      status: "completed",
      providerKind: ctx.aiClient.getStatus("writing").kind,
      providerLabel: ctx.aiClient.getStatus("writing").label,
      errorMessage: null,
    };
  } catch (error) {
    throwIfImportStopped(input.signal);
    const message =
      error instanceof Error
        ? error.message
        : "Resume import adjudication failed.";
    return {
      candidates: [...input.candidates],
      status: branchStatusForFailure(message),
      providerKind: ctx.aiClient.getStatus("writing").kind,
      providerLabel: ctx.aiClient.getStatus("writing").label,
      errorMessage: message,
    };
  }
}

type ResumeImportWorkflowInput = {
  signal?: AbortSignal;
  profile: CandidateProfile;
  searchPreferences: JobSearchPreferences;
  documentBundle: ResumeDocumentBundle;
  trigger: ResumeImportTrigger;
  expectedProfileRevision: number;
  importWarnings?: readonly string[];
  visionArtifact?: ResumeImportVisionArtifact | null;
};

type ResumeImportWorkflowResult = {
  profile: CandidateProfile;
  searchPreferences: JobSearchPreferences;
  run: ResumeImportRun;
  candidates: ResumeImportFieldCandidate[];
};

/**
 * Imports running in this process, per workspace repository. A run that is
 * still marked in progress while none is running here was cut off by the app
 * closing; recovery can then say so instead of reporting "importing" forever.
 */
const activeResumeImportCounts = new WeakMap<object, number>();

export function isResumeImportActiveInProcess(
  ctx: Pick<ProfileContext, "repository">,
): boolean {
  return (activeResumeImportCounts.get(ctx.repository) ?? 0) > 0;
}

const CLEAN_TEXT_VISION_MIN_CHARS = 400;
const CLEAN_TEXT_VISION_MIN_TOKENS = 60;
const CLEAN_TEXT_VISION_MIN_QUALITY_SCORE = 0.75;
const CLEAN_TEXT_VISION_MIN_NATIVE_COVERAGE = 0.7;
const CLEAN_TEXT_VISION_MIN_READING_ORDER = 0.75;
const CLEAN_TEXT_VISION_MAX_INVALID_UNICODE = 0.05;
const CLEAN_TEXT_VISION_MAX_IMAGE_COVERAGE = 0.4;

const VISION_IMAGE_GENERATION_WARNING_PATTERN =
  /@napi-rs\/canvas|local resume image generation failed|pdf page image|vision branch could start/i;

/**
 * Visual resume analysis recovers text and layout from scanned, sparse, OCR'd,
 * or reading-order-uncertain documents. Skip it when local text extraction
 * already produced complete, high-confidence text across every page.
 */
export function shouldRunResumeVisionAnalysis(
  bundle: ResumeDocumentBundle,
): boolean {
  const fullText = bundle.fullText?.trim() ?? "";
  if (fullText.length < CLEAN_TEXT_VISION_MIN_CHARS) {
    return true;
  }

  const tokenCount = fullText.split(/\s+/u).filter(Boolean).length;
  if (tokenCount < CLEAN_TEXT_VISION_MIN_TOKENS) {
    return true;
  }

  if (
    bundle.primaryParserKind === "macos_vision_ocr" ||
    bundle.primaryParserKind === "local_sidecar_fallback" ||
    bundle.parserKinds.includes("macos_vision_ocr")
  ) {
    return true;
  }

  if (
    bundle.route &&
    bundle.route.routeKind !== "native_first" &&
    bundle.route.routeKind !== "docx_native" &&
    bundle.route.routeKind !== "plain_text_native"
  ) {
    return true;
  }

  if ((bundle.qualityWarnings?.length ?? 0) > 0) {
    return true;
  }

  const quality = bundle.quality;
  if (
    !quality ||
    quality.score < CLEAN_TEXT_VISION_MIN_QUALITY_SCORE ||
    (quality.nativeTextCoverage ?? 1) < CLEAN_TEXT_VISION_MIN_NATIVE_COVERAGE ||
    (quality.readingOrderConfidence ?? 1) <
      CLEAN_TEXT_VISION_MIN_READING_ORDER ||
    (quality.invalidUnicodeRatio ?? 0) >
      CLEAN_TEXT_VISION_MAX_INVALID_UNICODE ||
    (quality.imageCoverageRatio ?? 0) > CLEAN_TEXT_VISION_MAX_IMAGE_COVERAGE
  ) {
    return true;
  }

  if (bundle.pages.length === 0) {
    return true;
  }

  for (const page of bundle.pages) {
    const pageChars = page.text?.trim().length ?? page.charCount;
    if (
      page.usedOcr ||
      pageChars === 0 ||
      (page.qualityWarnings?.length ?? 0) > 0 ||
      (page.quality?.nativeTextCoverage ?? 1) <
        CLEAN_TEXT_VISION_MIN_NATIVE_COVERAGE ||
      (page.quality?.readingOrderConfidence ?? 1) <
        CLEAN_TEXT_VISION_MIN_READING_ORDER ||
      (page.quality?.invalidUnicodeRatio ?? 0) >
        CLEAN_TEXT_VISION_MAX_INVALID_UNICODE ||
      (page.quality?.imageCoverageRatio ?? 0) >
        CLEAN_TEXT_VISION_MAX_IMAGE_COVERAGE
    ) {
      return true;
    }
  }

  return false;
}

export async function runResumeImportWorkflow(
  ctx: ProfileContext,
  input: ResumeImportWorkflowInput,
): Promise<ResumeImportWorkflowResult> {
  const key = ctx.repository;
  activeResumeImportCounts.set(
    key,
    (activeResumeImportCounts.get(key) ?? 0) + 1,
  );
  try {
    return await runResumeImportWorkflowInProcess(ctx, input);
  } finally {
    const remaining = (activeResumeImportCounts.get(key) ?? 1) - 1;
    if (remaining > 0) {
      activeResumeImportCounts.set(key, remaining);
    } else {
      activeResumeImportCounts.delete(key);
    }
  }
}

async function runResumeImportWorkflowInProcess(
  ctx: ProfileContext,
  input: ResumeImportWorkflowInput,
): Promise<ResumeImportWorkflowResult> {
  const expectedProfileRevision = input.expectedProfileRevision;
  const workflowStartedAtMs = performance.now();
  const supersededBaseResume = await readSupersededBaseResume(
    ctx,
    expectedProfileRevision,
  );
  const literalExtractionMs = 0;
  let textBranchMs = 0;
  let textStageTimings: ResumeImportTextStageTiming[] = [];
  const now = new Date().toISOString();
  const runId = createUniqueId("resume_import_run");
  const bundle = ResumeDocumentBundleSchema.parse({
    ...input.documentBundle,
    id: createUniqueId("resume_bundle"),
    runId,
    sourceResumeId: input.profile.baseResume.id,
  });
  const visionNeeded = shouldRunResumeVisionAnalysis(bundle);
  const relevantImportWarnings = visionNeeded
    ? (input.importWarnings ?? [])
    : (input.importWarnings ?? []).filter(
        (warning) => !VISION_IMAGE_GENERATION_WARNING_PATTERN.test(warning),
      );
  // Import paths hash the newly copied app-owned bytes before entering this
  // workflow. Refresh paths do not reread the file, so they deliberately bypass
  // the cache rather than trusting a possibly stale persisted digest.
  const analysisCacheIdentity =
    input.trigger === "import"
      ? buildResumeAnalysisCacheIdentity({
          profile: input.profile,
          searchPreferences: input.searchPreferences,
          documentBundle: bundle,
          visionArtifact: visionNeeded ? input.visionArtifact : null,
          textProviderStatus: ctx.aiClient.getStatus("writing"),
          visionProviderStatus:
            visionNeeded && input.visionArtifact && ctx.visionProvider
              ? ctx.visionProvider.getStatus()
              : null,
        })
      : null;
  // A reset to the blank workspace can replay the original analysis. With
  // a populated profile keep its edits and carry forward only open reviews.
  const preserveEdits = !isUntouchedFreshStartProfile(input.profile);
  // A requested refresh still reads the source from scratch. Its null cache
  // identity disables reuse, while previous decisions remain relevant.
  const { cachedAnalysis, priorSourceCandidates } =
    preserveEdits
      ? await readResumeSourceHistory(ctx, {
          identity: analysisCacheIdentity,
          sourceSha256: input.profile.baseResume.sha256,
          currentSourceResumeId:
            input.trigger === "refresh"
              ? input.profile.baseResume.id
              : (supersededBaseResume?.id ?? null),
          expectedFullText: bundle.fullText ?? null,
          supersededWarning: RESUME_IMPORT_SUPERSEDED_MESSAGE,
        })
      : {
          cachedAnalysis: await findCompatibleResumeAnalysisCacheEntry(
            ctx,
            analysisCacheIdentity,
          ),
          priorSourceCandidates: [],
        };

  if (cachedAnalysis) {
    const cachedArtifacts = cloneCachedResumeAnalysisArtifacts({
      entry: cachedAnalysis,
      runId,
      sourceResumeId: input.profile.baseResume.id,
      now,
    });
    const latestPreferences = await ctx.repository.getSearchPreferences();
    let analysisWarnings: string[];
    let merged: {
      profile: CandidateProfile;
      searchPreferences: JobSearchPreferences;
    };
    if (preserveEdits) {
      cachedArtifacts.candidates = preserveUserCorrectionsForUnchangedSource({
        candidates: markUnchangedSourceCandidatesSettled(
          cachedArtifacts.candidates,
          now,
        ),
        priorSourceCandidates,
        profile: input.profile,
        now,
      });
      analysisWarnings = uniqueStrings([
        ...relevantImportWarnings,
        ...summarizeCandidateWarnings(cachedArtifacts.candidates),
      ]);
      const sourceIdentity = deriveBaseResumeSourceIdentity(
        cachedArtifacts.candidates,
      );
      merged = {
        profile: CandidateProfileSchema.parse({
          ...input.profile,
          baseResume: {
            ...input.profile.baseResume,
            ...(sourceIdentity ? { sourceIdentity } : {}),
            extractionStatus: "ready",
            lastAnalyzedAt: now,
            analysisProviderKind: cachedAnalysis.run.analysisProviderKind,
            analysisProviderLabel: cachedAnalysis.run.analysisProviderLabel,
            analysisWarnings,
          },
        }),
        searchPreferences: latestPreferences,
      };
    } else {
      analysisWarnings = uniqueStrings([
        ...relevantImportWarnings,
        ...cachedAnalysis.run.warnings.filter(
          (warning) =>
            !warning.includes(
              "the resume did not provide enough evidence to suggest",
            ),
        ),
      ]);
      const latestProfile = await ctx.repository.getProfile();
      cachedArtifacts.candidates = holdChangedImportPreferences(
        cachedArtifacts.candidates,
        input.profile,
        input.searchPreferences,
        latestProfile,
        latestPreferences,
      );
      cachedArtifacts.candidates = refreshSuggestions(
        input.trigger,
        cachedArtifacts.candidates,
        input.profile,
      );
      if (readsWithoutModel(ctx)) {
        const completeness = completeResumeImport({
          profile: input.profile,
          preferences: latestPreferences,
          bundle: cachedArtifacts.bundle,
          candidates: cachedArtifacts.candidates,
        });
        cachedArtifacts.candidates = completeness.candidates;
        analysisWarnings.push(...completeness.warnings);
      } else {
        cachedArtifacts.candidates = cachedArtifacts.candidates.filter(
          (candidate) =>
            candidate.resolutionReason !== "grounded_completeness_suggestion",
        );
      }
      merged = applyResolvedResumeImportCandidatesToWorkspace({
        profile: input.profile,
        searchPreferences: latestPreferences,
        candidates: cachedArtifacts.candidates,
        analysisProviderKind: cachedAnalysis.run.analysisProviderKind,
        analysisProviderLabel: cachedAnalysis.run.analysisProviderLabel,
        analysisWarnings,
      });
    }
    const candidateCounts = countResumeImportCandidates(
      cachedArtifacts.candidates,
    );
    let cachedRun = ResumeImportRunSchema.parse({
      id: runId,
      sourceResumeId: input.profile.baseResume.id,
      sourceResumeFileName: input.profile.baseResume.fileName,
      trigger: input.trigger,
      status: hasBlockingResumeImportCandidates(cachedArtifacts.candidates)
        ? "review_ready"
        : "applied",
      startedAt: now,
      completedAt: new Date().toISOString(),
      primaryParserKind: cachedArtifacts.bundle.primaryParserKind,
      parserKinds: cachedArtifacts.bundle.parserKinds,
      routeKind: cachedArtifacts.bundle.route?.routeKind ?? null,
      parserManifestVersion:
        cachedArtifacts.bundle.parserManifest?.manifestVersion ?? null,
      qualityScore: cachedArtifacts.bundle.quality?.score ?? null,
      analysisProviderKind: cachedAnalysis.run.analysisProviderKind,
      analysisProviderLabel: cachedAnalysis.run.analysisProviderLabel,
      visionProviderKind: cachedAnalysis.run.visionProviderKind ?? null,
      visionProviderLabel: cachedAnalysis.run.visionProviderLabel ?? null,
      modelRoles: cachedAnalysis.run.modelRoles,
      timing: {
        totalMs: Math.max(
          0,
          Math.round(performance.now() - workflowStartedAtMs),
        ),
        textBranchMs: 0,
        literalExtractionMs: 0,
        reconciliationMs: 0,
        finalizationMs: 0,
        textStages: [],
      },
      analysisCacheIdentity,
      analysisCacheHit: true,
      analysisCacheSourceRunId:
        cachedAnalysis.run.analysisCacheSourceRunId ?? cachedAnalysis.run.id,
      warnings: analysisWarnings,
      errorMessage: null,
      candidateCounts,
    });
    const finalization = await finalizeResumeImportRunAtRevision({
      ctx,
      signal: input.signal,
      expectedProfileRevision,
      profile: merged.profile,
      searchPreferences: merged.searchPreferences,
      run: cachedRun,
      documentBundles: [cachedArtifacts.bundle],
      fieldCandidates: cachedArtifacts.candidates,
      supersededBaseResume,
    });
    cachedRun = finalization.run;
    cachedRun = ResumeImportRunSchema.parse({
      ...cachedRun,
      timing: {
        ...cachedRun.timing,
        totalMs: Math.max(
          0,
          Math.round(performance.now() - workflowStartedAtMs),
        ),
      },
    });
    try {
      if (!input.signal?.aborted)
        await ctx.repository.upsertResumeImportRun(cachedRun);
    } catch (telemetryError) {
      console.warn(
        "Resume import cache timing could not be persisted after finalization.",
        telemetryError instanceof Error
          ? telemetryError.message
          : "Unknown error",
      );
    }

    return {
      profile: finalization.profile,
      searchPreferences: finalization.searchPreferences,
      run: cachedRun,
      candidates: finalization.candidates,
    };
  }

  let run = ResumeImportRunSchema.parse({
    id: runId,
    sourceResumeId: input.profile.baseResume.id,
    sourceResumeFileName: input.profile.baseResume.fileName,
    trigger: input.trigger,
    status: "parsing",
    startedAt: now,
    completedAt: null,
    primaryParserKind: bundle.primaryParserKind,
    parserKinds: bundle.parserKinds,
    analysisProviderKind: null,
    analysisProviderLabel: null,
    visionProviderKind: null,
    visionProviderLabel: null,
    modelRoles: {
      text: { status: "not_started" },
      vision: {
        status:
          visionNeeded && input.visionArtifact ? "not_started" : "skipped",
      },
      adjudication: { status: "not_started" },
    },
    warnings: uniqueStrings([...relevantImportWarnings, ...bundle.warnings]),
    errorMessage: null,
    analysisCacheIdentity,
    analysisCacheHit: false,
    analysisCacheSourceRunId: null,
    candidateCounts: {
      total: 0,
      autoApplied: 0,
      needsReview: 0,
      rejected: 0,
      abstained: 0,
    },
  });

  throwIfImportStopped(input.signal);
  await ctx.repository.replaceResumeImportRunArtifacts({
    run,
    documentBundles: [bundle],
    fieldCandidates: [],
  });

  try {
    throwIfImportStopped(input.signal);
    const textStartedAt = new Date().toISOString();
    const textBranchStartedAtMs = performance.now();
    const visionArtifact = visionNeeded ? input.visionArtifact : null;
    const visionProvider = ctx.visionProvider;
    const visionSkipMessage = !visionNeeded
      ? "Skipped visual scan because local text extraction already produced complete, high-confidence text."
      : !visionArtifact || visionArtifact.pages.length === 0
        ? "No local resume page images were available for the vision branch."
        : "Resume vision provider is not configured; text import continued.";
    const canRunVision = Boolean(
      visionNeeded &&
      visionArtifact &&
      visionArtifact.pages.length > 0 &&
      visionProvider,
    );
    const visionStartedAt = canRunVision ? textStartedAt : null;
    const visionTimeoutMs = canRunVision
      ? (ctx.visionProvider?.getStatus().requestTimeoutMs ?? null)
      : null;
    const modelRoles = modelRolesFor(run);
    run = ResumeImportRunSchema.parse({
      ...run,
      status: "extracting",
      modelRoles: {
        ...modelRoles,
        text: {
          ...modelRoles.text,
          status: "running",
          startedAt: textStartedAt,
        },
        vision: canRunVision
          ? {
              ...modelRoles.vision,
              status: "running",
              startedAt: visionStartedAt,
              timeoutMs: visionTimeoutMs,
              providerKind: visionProvider?.getStatus().kind ?? null,
              providerLabel: visionProvider?.getStatus().label ?? null,
            }
          : {
              ...modelRoles.vision,
              status: "skipped",
              warning: visionSkipMessage,
            },
      },
    });
    await ctx.repository.replaceResumeImportRunArtifacts({
      run,
      documentBundles: [bundle],
      fieldCandidates: [],
    });

    throwIfImportStopped(input.signal);
    const textBranchPromise: Promise<ResumeImportBranchResult> =
      (async (): Promise<ResumeImportBranchResult> => {
        const literalCandidates = readsWithoutModel(ctx)
          ? extractLiteralCandidates(runId, bundle, now)
          : [];
        // Start all four readers in parallel on the same immutable bundle, but
        // unblock the import as soon as the three core profile stages finish.
        // Optional `shared_memory` enrichment continues in the background when
        // it outlasts the core stages (and merges immediately if already done).
        const stagePromises = new Map(
          RESUME_IMPORT_STAGES.map((stage) => [
            stage,
            runResumeImportStage(ctx, input, bundle, stage),
          ]),
        );
        const observedSharedMemory = observePromise(
          stagePromises.get("shared_memory")!,
        );
        const coreMeasured = await Promise.all(
          CORE_RESUME_IMPORT_STAGES.map((stage) => stagePromises.get(stage)!),
        );
        const sharedMemorySnapshot =
          await getSharedMemoryWithoutBlockingCoreCompletion(
            observedSharedMemory,
          );
        const settledMeasured = sharedMemorySnapshot.settled
          ? [...coreMeasured, sharedMemorySnapshot.value]
          : coreMeasured;
        const stageOutcomes = settledMeasured.map((entry) => entry.outcome);
        textStageTimings = settledMeasured.map(toTextStageTiming);
        const successfulStages = stageOutcomes.filter(
          (
            outcome,
          ): outcome is Extract<
            ResumeImportStageExtractionOutcome,
            { ok: true }
          > => outcome.ok,
        );
        const failedStages = stageOutcomes.filter(
          (
            outcome,
          ): outcome is Extract<
            ResumeImportStageExtractionOutcome,
            { ok: false }
          > => !outcome.ok,
        );

        if (
          successfulStages.length === 0 ||
          (!readsWithoutModel(ctx) &&
            !successfulStages.some(({ stage }) => stage !== "shared_memory"))
        ) {
          return {
            ok: false,
            message: RESUME_IMPORT_AI_UNAVAILABLE_MESSAGE,
          };
        }

        const stageCandidates = successfulStages.flatMap(
          ({ stage, result }) => {
            const sourceKind = (() => {
              switch (stage) {
                case "identity_summary":
                  return "model_identity_summary" as const;
                case "experience":
                  return "model_experience" as const;
                case "background":
                  return "model_background" as const;
                case "shared_memory":
                  return "model_shared_memory" as const;
                default:
                  return "reconciler" as const;
              }
            })();

            return result.candidates.map((candidate, index) =>
              toCandidate(bundle, runId, sourceKind, now, candidate, index),
            );
          },
        );

        return {
          ok: true as const,
          literalCandidates,
          stageCandidates,
          deferredSharedMemoryPromise: sharedMemorySnapshot.settled
            ? null
            : observedSharedMemory.promise,
          providerKind:
            successfulStages.find(
              (entry) => entry.result.analysisProviderKind !== null,
            )?.result.analysisProviderKind ?? null,
          providerLabel:
            successfulStages.find((entry) => entry.result.analysisProviderLabel)
              ?.result.analysisProviderLabel ?? null,
          warnings: uniqueStrings([
            // A stage that fell back is not a failed stage, so it never
            // reaches `failedStages`. Reporting it here is the only thing that
            // stops a silent degradation from looking like a clean model run.
            ...(() => {
              const fellBack = successfulStages.filter(
                ({ result }) => result.fallback,
              );
              const modelStageCount = CORE_RESUME_IMPORT_STAGES.length;
              const first = fellBack[0]?.result.fallback;
              if (first && fellBack.length >= modelStageCount) {
                return [
                  describeWholeResumeImportFallback({
                    kind: first.kind,
                    reason: first.reason,
                  }),
                ];
              }
              return fellBack.flatMap(({ stage, result }) =>
                result.fallback
                  ? [
                      describeResumeImportStageFallback({
                        stage,
                        kind: result.fallback.kind,
                        reason: result.fallback.reason,
                      }),
                    ]
                  : [],
              );
            })(),
            ...failedStages.map((entry) => entry.diagnostic),
          ]),
        };
      })().catch(
        (error: unknown): ResumeImportBranchResult => ({
          ok: false,
          message: messageFromUnknownError(
            error,
            "Text resume import branch failed.",
          ),
        }),
      );

    const visionBranchPromise: Promise<ResumeVisionBranchResult> =
      canRunVision && visionArtifact && visionProvider
        ? visionProvider
            .extractResumeVision({
              ...(input.signal ? { signal: input.signal } : {}),
              existingProfile: input.profile,
              existingSearchPreferences: input.searchPreferences,
              documentBundle: bundle,
              visionArtifact,
            })
            .then((result) => ({ ok: true as const, result }))
            .catch((error: unknown) => ({
              ok: false as const,
              message: messageFromUnknownError(
                error,
                "Vision resume import branch failed.",
              ),
            }))
        : Promise.resolve({
            ok: false as const,
            skipped: true as const,
            message: visionSkipMessage,
          });
    const observedVisionBranch = observePromise(visionBranchPromise);

    const textBranch = await waitForImport(textBranchPromise, input.signal);
    textBranchMs = Math.max(
      0,
      Math.round(performance.now() - textBranchStartedAtMs),
    );
    let visionBranch: ResumeVisionBranchResolution;

    if (textBranch.ok && canRunVision) {
      const visionSnapshot = observedVisionBranch.getSnapshot();
      visionBranch = visionSnapshot.settled
        ? visionSnapshot.value
        : await waitForImport(
            getVisionBranchWithoutBlockingTextCompletion(observedVisionBranch),
            input.signal,
          );
    } else {
      visionBranch = canRunVision
        ? await waitForImport(observedVisionBranch.promise, input.signal)
        : await observedVisionBranch.promise;
    }
    const reconciliationStartedAtMs = performance.now();

    run = ResumeImportRunSchema.parse({
      ...run,
      status: "extracting",
      analysisProviderKind: textBranch.ok ? textBranch.providerKind : null,
      analysisProviderLabel: textBranch.ok ? textBranch.providerLabel : null,
      visionProviderKind: visionBranch.ok
        ? visionBranch.result.analysisProviderKind
        : null,
      visionProviderLabel: visionBranch.ok
        ? visionBranch.result.analysisProviderLabel
        : null,
      modelRoles: {
        ...modelRolesFor(run),
        text: {
          ...modelRolesFor(run).text,
          status: textBranch.ok
            ? "completed"
            : branchStatusForFailure(textBranch.message),
          completedAt: new Date().toISOString(),
          providerKind: textBranch.ok ? textBranch.providerKind : null,
          providerLabel: textBranch.ok ? textBranch.providerLabel : null,
          warning: textBranch.ok ? (textBranch.warnings[0] ?? null) : null,
          errorMessage: textBranch.ok ? null : textBranch.message,
          candidateCount: textBranch.ok
            ? textBranch.literalCandidates.length +
              textBranch.stageCandidates.length
            : 0,
        },
        vision: branchStateFromVisionResolution({
          current: modelRolesFor(run).vision,
          visionBranch,
          visionTimeoutMs,
        }),
      },
    });

    const visionBranchHasUsableCandidates =
      visionBranch.ok && visionBranch.result.candidates.length > 0;

    if (!textBranch.ok && !visionBranchHasUsableCandidates) {
      throw new Error(RESUME_IMPORT_AI_UNAVAILABLE_MESSAGE);
    }

    const visionCandidates = visionBranch.ok
      ? visionBranch.result.candidates.map((candidate, index) =>
          toCandidate(
            bundle,
            runId,
            "vision_omni",
            now,
            candidate,
            10_000 + index,
          ),
        )
      : [];

    const provisionalCandidates = promoteEducationScalarCandidates(
      normalizeSharedMemoryCandidates(
        withRuleReaderMarkers(ctx, bundle, [
          ...(textBranch.ok ? textBranch.literalCandidates : []),
          ...(textBranch.ok ? textBranch.stageCandidates : []),
          ...visionCandidates,
        ]),
      ),
    );
    throwIfImportStopped(input.signal);
    await ctx.repository.replaceResumeImportRunArtifacts({
      run,
      documentBundles: [bundle],
      fieldCandidates: provisionalCandidates,
    });

    let reconciledCandidates = promoteGroundedSharedMemoryCandidates(
      reconcileCandidates(
        input.profile,
        input.searchPreferences,
        provisionalCandidates,
        bundle,
        { readByModel: !readsWithoutModel(ctx) },
      ),
    );
    // Whether this file is a resume is the model's call (ADR 0079): it is
    // told to return no candidates for a document that is not one, and any
    // fact it does return stands, in any language and however sparse. Only
    // the offline rule reader, which cannot tell a resume from a shopping
    // list, needs its readings grounded in the text first.
    const usableResumeDetails = readsWithoutModel(ctx)
      ? ruleReaderFoundResumeDetails(
          [
            ...reconciledCandidates,
            ...extractLiteralCandidates(runId, bundle, now),
          ],
          bundle,
        )
      : reconciledCandidates.some(modelReturnedValue);
    throwIfImportStopped(input.signal);
    if (!usableResumeDetails) {
      throw new Error(
        textStageTimings.some((stage) => stage.status !== "completed")
          ? RESUME_IMPORT_AI_UNAVAILABLE_MESSAGE
          : NO_USABLE_RESUME_MESSAGE,
      );
    }
    const adjudicationStartedAt = new Date().toISOString();
    run = ResumeImportRunSchema.parse({
      ...run,
      status: "reconciling",
      modelRoles: {
        ...modelRolesFor(run),
        adjudication: {
          ...modelRolesFor(run).adjudication,
          status: hasReviewableTextVisionConflict(reconciledCandidates)
            ? "running"
            : "skipped",
          startedAt: hasReviewableTextVisionConflict(reconciledCandidates)
            ? adjudicationStartedAt
            : null,
        },
      },
    });
    await ctx.repository.replaceResumeImportRunArtifacts({
      run,
      documentBundles: [bundle],
      fieldCandidates: reconciledCandidates,
    });

    const adjudicationResult = await maybeAdjudicateResumeImportCandidates(
      ctx,
      {
        profile: input.profile,
        searchPreferences: input.searchPreferences,
        bundle,
        runId,
        now,
        candidates: reconciledCandidates,
        signal: input.signal,
      },
    );
    reconciledCandidates = promoteGroundedSharedMemoryCandidates(
      reconcileCandidates(
        input.profile,
        input.searchPreferences,
        adjudicationResult.candidates,
        bundle,
        { readByModel: !readsWithoutModel(ctx) },
      ),
    );
    run = ResumeImportRunSchema.parse({
      ...run,
      modelRoles: {
        ...modelRolesFor(run),
        adjudication: {
          ...modelRolesFor(run).adjudication,
          status: adjudicationResult.status,
          completedAt: new Date().toISOString(),
          providerKind: adjudicationResult.providerKind,
          providerLabel: adjudicationResult.providerLabel,
          warning: null,
          errorMessage: adjudicationResult.errorMessage,
          candidateCount: reconciledCandidates.filter(
            (candidate) => candidate.sourceKind === "adjudicator",
          ).length,
        },
      },
    });
    const analysisWarnings = uniqueStrings([
      ...run.warnings,
      ...(textBranch.ok ? textBranch.warnings : [textBranch.message]),
      ...(!visionBranch.ok && !("skipped" in visionBranch)
        ? [visionBranch.message]
        : []),
      ...summarizeCandidateWarnings(reconciledCandidates),
    ]);
    const reconciliationMs = Math.max(
      0,
      Math.round(performance.now() - reconciliationStartedAtMs),
    );
    const finalizationStartedAtMs = performance.now();

    const latestPreferences = await ctx.repository.getSearchPreferences();
    const latestProfile = await ctx.repository.getProfile();
    reconciledCandidates = holdChangedImportPreferences(
      reconciledCandidates,
      input.profile,
      input.searchPreferences,
      latestProfile,
      latestPreferences,
    );
    reconciledCandidates = refreshSuggestions(
      input.trigger,
      reconciledCandidates,
      input.profile,
    );
    if (readsWithoutModel(ctx)) {
      const completeness = completeResumeImport({
        profile: input.profile,
        preferences: latestPreferences,
        bundle,
        candidates: reconciledCandidates,
      });
      reconciledCandidates = completeness.candidates;
      analysisWarnings.push(...completeness.warnings);
    }
    if (priorSourceCandidates.length > 0) {
      reconciledCandidates = preserveUserCorrectionsForUnchangedSource({
        candidates: reconciledCandidates,
        priorSourceCandidates,
        profile: input.profile,
        now,
      });
    }
    const merged = applyResolvedResumeImportCandidatesToWorkspace({
      profile: input.profile,
      searchPreferences: latestPreferences,
      candidates: reconciledCandidates,
      analysisProviderKind: run.analysisProviderKind,
      analysisProviderLabel: run.analysisProviderLabel,
      analysisWarnings,
    });
    const candidateCounts = countResumeImportCandidates(reconciledCandidates);
    const hasBlockingReviewCandidates =
      hasBlockingResumeImportCandidates(reconciledCandidates);
    const timelineRepairProposals = deriveResumeTimelineRepairProposals({
      runId: run.id,
      candidates: reconciledCandidates,
      createdAt: new Date().toISOString(),
    });

    run = ResumeImportRunSchema.parse({
      ...run,
      status: hasBlockingReviewCandidates ? "review_ready" : "applied",
      analysisCacheIdentity,
      completedAt: new Date().toISOString(),
      warnings: analysisWarnings,
      candidateCounts,
      timelineRepairProposals,
      timing: {
        totalMs: null,
        textBranchMs,
        literalExtractionMs,
        reconciliationMs,
        finalizationMs: null,
        textStages: textStageTimings,
      },
    });
    const timingBeforeFinalization = run.timing;
    if (!timingBeforeFinalization) {
      throw new Error(
        "Resume import timing summary was not retained before finalization.",
      );
    }

    const atomicallyFinalizedRun = run;
    let finalization = await finalizeResumeImportRunAtRevision({
      ctx,
      signal: input.signal,
      expectedProfileRevision,
      profile: merged.profile,
      searchPreferences: merged.searchPreferences,
      run: atomicallyFinalizedRun,
      documentBundles: [bundle],
      fieldCandidates: reconciledCandidates,
      supersededBaseResume,
    });
    const retryState =
      finalization.status === "stale"
        ? await ctx.repository.getProfileWithRevision()
        : null;
    let textStageEdits: ImportEditComparison | null = null;
    if (
      finalization.status === "stale" &&
      retryState &&
      (isSameStoredResumeDocument(
        retryState.profile.baseResume,
        input.profile.baseResume,
      ) ||
        (supersededBaseResume !== null &&
          isSameStoredResumeDocument(
            retryState.profile.baseResume,
            supersededBaseResume,
          ))) &&
      // Never retry a resume that names a different person than the profile
      // now shows; that import stays in review, as the hold path decided.
      resolveResumeIdentity(
        CandidateProfileSchema.parse({
          ...retryState.profile,
          baseResume: input.profile.baseResume,
        }),
        reconciledCandidates,
      ).mismatchReasons.length === 0
    ) {
      // A profile write landed while the model was reading the resume (the
      // setup screen saving, a copilot patch, a warning being cleared). Every
      // extracted detail used to be downgraded to review for that alone, so
      // the person confirmed their whole resume by hand. When the stored
      // resume is still the one this import replaces, re-read the profile,
      // re-reconcile the same candidates against it, and try once more. A
      // newer resume import or a manual resume change keeps the old path.
      const retryProfile = CandidateProfileSchema.parse({
        ...retryState.profile,
        baseResume: input.profile.baseResume,
      });
      const retrySearchPreferences =
        await ctx.repository.getSearchPreferences();
      reconciledCandidates = await preserveLatestCandidateDecisions(
        ctx,
        run.id,
        reconcileCandidates(
          retryProfile,
          retrySearchPreferences,
          reconciledCandidates,
          bundle,
          { readByModel: !readsWithoutModel(ctx) },
        ),
      );
      const current = {
        profile: retryProfile,
        searchPreferences: retrySearchPreferences,
      };
      textStageEdits = { before: input, after: current };
      reconciledCandidates = holdConcurrentImportCandidates(
        reconciledCandidates,
        [textStageEdits],
      );
      reconciledCandidates = refreshSuggestions(
        input.trigger,
        reconciledCandidates,
        input.profile,
      );
      if (priorSourceCandidates.length > 0) {
        reconciledCandidates = preserveUserCorrectionsForUnchangedSource({
          candidates: reconciledCandidates,
          priorSourceCandidates,
          profile: retryProfile,
          now,
        });
      }
      const retryImported = applyResolvedResumeImportCandidatesToWorkspace({
        ...current,
        candidates: reconciledCandidates.filter(
          (candidate) => !hasExplicitUserDecision(candidate),
        ),
        analysisProviderKind: run.analysisProviderKind,
        analysisProviderLabel: run.analysisProviderLabel,
        analysisWarnings,
      });
      const retryMerged = keepConcurrentImportEdits(retryImported, current, [
        textStageEdits,
      ]);
      run = ResumeImportRunSchema.parse({
        ...run,
        status: hasBlockingResumeImportCandidates(reconciledCandidates)
          ? "review_ready"
          : "applied",
        candidateCounts: countResumeImportCandidates(reconciledCandidates),
      });
      finalization = await finalizeResumeImportRunAtRevision({
        ctx,
        signal: input.signal,
        expectedProfileRevision: retryState.revision,
        profile: retryMerged.profile,
        searchPreferences: retryMerged.searchPreferences,
        run,
        documentBundles: [bundle],
        fieldCandidates: reconciledCandidates,
        supersededBaseResume: await readSupersededBaseResume(
          ctx,
          retryState.revision,
        ),
      });
    }
    if (finalization.status === "stale") {
      // No retry was possible, or it lost again: the run is already persisted
      // as review-ready with every would-be-applied candidate held.
      return {
        profile: finalization.profile,
        searchPreferences: finalization.searchPreferences,
        run: finalization.run,
        candidates: finalization.candidates,
      };
    }
    const finalizationMs = Math.max(
      0,
      Math.round(performance.now() - finalizationStartedAtMs),
    );
    const measuredRun = ResumeImportRunSchema.parse({
      ...run,
      timing: {
        ...timingBeforeFinalization,
        totalMs: Math.max(
          0,
          Math.round(performance.now() - workflowStartedAtMs),
        ),
        finalizationMs,
      },
    });
    try {
      if (!input.signal?.aborted)
        await ctx.repository.upsertResumeImportRun(measuredRun);
      run = measuredRun;
    } catch (telemetryError) {
      console.warn(
        "Resume import timing telemetry could not be persisted after finalization.",
        telemetryError instanceof Error
          ? telemetryError.message
          : "Unknown error",
      );
      run = atomicallyFinalizedRun;
    }

    if (textBranch.ok && textBranch.deferredSharedMemoryPromise) {
      void scheduleDeferredSharedMemoryCompletion({
        ctx,
        promise: textBranch.deferredSharedMemoryPromise,
        bundle,
        run,
        runId,
        now,
        baselineProfile: finalization.profile,
        baselineSearchPreferences: finalization.searchPreferences,
        priorSourceCandidates,
        ...(input.signal ? { signal: input.signal } : {}),
      });
    }

    if (isDeferredVisionBranch(visionBranch) && canRunVision) {
      void scheduleDeferredVisionBranchCompletion({
        ctx,
        promise: observedVisionBranch.promise,
        bundle,
        run,
        runId,
        now,
        baselineProfile: finalization.profile,
        baselineSearchPreferences: finalization.searchPreferences,
        textCandidates: provisionalCandidates.filter(
          (candidate) => candidate.sourceKind !== "vision_omni",
        ),
        textStageEdits,
        priorSourceCandidates,
        visionTimeoutMs,
        ...(input.signal ? { signal: input.signal } : {}),
      });
    }

    return {
      profile: finalization.profile,
      searchPreferences: finalization.searchPreferences,
      run,
      candidates: reconciledCandidates,
    };
  } catch (error) {
    const stoppedRoles = modelRolesFor(run);
    if (input.signal?.aborted) {
      for (const role of ["text", "vision", "adjudication"] as const) {
        if (stoppedRoles[role].status === "running") {
          stoppedRoles[role] = {
            ...stoppedRoles[role],
            status: "failed",
            completedAt: new Date().toISOString(),
            errorMessage: RESUME_IMPORT_CANCELLED_MESSAGE,
          };
        }
      }
    }
    run = ResumeImportRunSchema.parse({
      ...run,
      modelRoles: stoppedRoles,
      status: "failed",
      failureKind: input.signal?.aborted
        ? "cancelled"
        : error instanceof Error && error.message === NO_USABLE_RESUME_MESSAGE
          ? "invalid_document"
          : error instanceof Error &&
              error.message === RESUME_IMPORT_AI_UNAVAILABLE_MESSAGE
            ? "ai_unavailable"
            : null,
      completedAt: new Date().toISOString(),
      errorMessage:
        error instanceof Error
          ? error.message
          : "Resume import failed before candidate extraction could finish.",
    });

    await ctx.repository.replaceResumeImportRunArtifacts({
      run,
      documentBundles: [bundle],
      fieldCandidates: [],
    });

    if (run.errorMessage === NO_USABLE_RESUME_MESSAGE) throw error;
    await ctx.repository.commitProfileUpdate(
      (current) =>
        CandidateProfileSchema.parse({
          ...current,
          baseResume: {
            ...current.baseResume,
            ...input.profile.baseResume,
            extractionStatus: bundle.fullText ? "failed" : "needs_text",
            lastAnalyzedAt: null,
            analysisWarnings: uniqueStrings([
              ...relevantImportWarnings,
              ...bundle.warnings,
              run.errorMessage ?? "Resume import failed.",
            ]),
          },
        }),
      { expectedRevision: expectedProfileRevision },
    );

    throw error;
  }
}
