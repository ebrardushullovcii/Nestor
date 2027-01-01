import {
  type ResumeImportFieldCandidate,
  type CandidateProfile,
  type JobSearchPreferences,
  ResumeImportFieldCandidateSchema,
  CandidateProfileSchema,
  type ResumeImportRun,
  type ResumeDocumentBundle,
  ResumeImportRunSchema,
  resumeImportAnswer,
  type UpsertSavedFormAnswerInput,
} from "@nestor/contracts";
import type { ProfileContext } from "../../shared/profile-context";
import { resolveResumeIdentity } from "../resume-identity";
import { throwIfImportStopped } from "./resume-import-branch-waits";

import {
  hasBlockingResumeImportCandidates,
  countResumeImportCandidates,
} from "../adjudication/resume-import-candidate-utils";
import { uniqueStrings } from "../../shared/job-finder-text-and-ids";

/**
 * A resume import that loses its optimistic-revision race is not a failed
 * import: extraction and reconciliation already succeeded. "failed" stays
 * reserved for extraction/parse failures. When a newer profile edit wins the
 * race, the current profile is kept and every candidate that would have been
 * applied automatically is instead held for the user's review.
 */
export const RESUME_IMPORT_SUPERSEDED_MESSAGE =
  "Your profile changed while this resume import was finishing. Your edits were kept, and the imported details are waiting for your review instead of being applied automatically.";

const RESUME_IMPORT_HELD_FOR_REVIEW_REASON = "profile_changed_before_apply";

export function holdChangedImportPreferences(
  candidates: ResumeImportFieldCandidate[],
  {
    originalProfile,
    originalPreferences,
    latestProfile,
    latestPreferences,
  }: {
    originalProfile: CandidateProfile;
    originalPreferences: JobSearchPreferences;
    latestProfile: CandidateProfile;
    latestPreferences: JobSearchPreferences;
  },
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

export function isSameStoredResumeDocument(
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
export async function readSupersededBaseResume(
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

export async function finalizeResumeImportRunAtRevision(input: {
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

export async function readPersistedRunById(
  ctx: ProfileContext,
  runId: string,
  sourceResumeId: string,
): Promise<ResumeImportRun | null> {
  const runs = await ctx.repository.listResumeImportRuns({ sourceResumeId });
  return runs.find((entry) => entry.id === runId) ?? null;
}

/** Reusable suggestions belong to Needs you, including text awaiting confirmation. */
function resumeImportSavedAnswers(
  candidates: readonly ResumeImportFieldCandidate[],
): UpsertSavedFormAnswerInput[] {
  return candidates.flatMap((candidate) => {
    if (
      !["auto_applied", "needs_review"].includes(candidate.resolution) ||
      candidate.target.section !== "answer_bank"
    )
      return [];
    const saved = resumeImportAnswer(candidate.target.key);
    const answer = candidate.normalizedValue ?? candidate.value;
    if (!saved || typeof answer !== "string" || !answer.trim()) return [];
    const { key, kind } = saved;
    return [
      {
        key,
        kind,
        label: candidate.label,
        prompt: candidate.label,
        answer: answer.trim(),
        input: "text",
        needsConfirmation:
          candidate.resolution !== "auto_applied" ||
          kind === "work_authorization" ||
          kind === "visa_sponsorship",
      },
    ];
  });
}
