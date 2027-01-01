import {
  ProfileSetupStateSchema,
  deriveProfileSetupState,
  evaluateProfileSetupReadiness,
  getProfileSetupLandingStep,
  isRejectedReplacementResumeImport,
  type CandidateProfile,
  type JobSearchPreferences,
  type ProfileSetupState,
  type ResumeImportFieldCandidate,
  type ResumeImportRunStatus,
  type ResumeImportFieldCandidateSummary,
} from "@nestor/contracts";

import { buildProfileSetupReviewItems } from "../setup-review/profile-setup-review-items";
import type { ProfileContext } from "../../shared/profile-context";

function mergeReviewItems(
  storedItems: ProfileSetupState["reviewItems"],
  incomingItems: ProfileSetupState["reviewItems"],
): ProfileSetupState["reviewItems"] {
  const incomingById = new Map(incomingItems.map((item) => [item.id, item]));
  const merged: ProfileSetupState["reviewItems"] = [];

  for (const storedItem of storedItems) {
    const incomingItem = incomingById.get(storedItem.id);

    if (!incomingItem) {
      merged.push(storedItem);
      continue;
    }

    incomingById.delete(storedItem.id);

    if (storedItem.status !== "pending" && incomingItem.status === "pending") {
      merged.push(storedItem);
      continue;
    }

    if (incomingItem.status !== "pending" && storedItem.status === "pending") {
      merged.push(incomingItem);
      continue;
    }

    if (storedItem.status !== "pending" && incomingItem.status !== "pending") {
      const storedResolvedAt = storedItem.resolvedAt ?? "";
      const incomingResolvedAt = incomingItem.resolvedAt ?? "";
      merged.push(
        incomingResolvedAt >= storedResolvedAt ? incomingItem : storedItem,
      );
      continue;
    }

    merged.push(incomingItem);
  }

  merged.push(...incomingById.values());
  return merged;
}

/**
 * The import guided setup and the profile build on: the newest one, unless
 * that was a file the model said is not a resume, tried while another resume
 * stays the working one. That file never replaced it, so the working
 * resume's own import, and the suggestions it still holds open, stay
 * current. A rejected first file is still the newest import.
 */
export async function readCurrentResumeImportRun(
  repository: Pick<ProfileContext["repository"], "getLatestResumeImportRun">,
  profile: Pick<CandidateProfile, "baseResume">,
): Promise<
  Awaited<ReturnType<ProfileContext["repository"]["getLatestResumeImportRun"]>>
> {
  const newest = await repository.getLatestResumeImportRun();
  return isRejectedReplacementResumeImport(newest, profile.baseResume)
    ? repository.getLatestResumeImportRun(profile.baseResume.id)
    : newest;
}

/** An import that has finished reading: its open suggestions are current. */
export function isFinishedResumeImportRunStatus(
  status: ResumeImportRunStatus | null | undefined,
): boolean {
  return status === "review_ready" || status === "applied";
}

export function summarizeReviewCandidates(
  candidates: readonly ResumeImportFieldCandidate[],
): ResumeImportFieldCandidateSummary[] {
  // No cap: the resume panel counts this list for its "N optional imported
  // suggestions" banner, and a cap of 8 made the banner read 8 until fewer
  // than 8 were left. Display surfaces slice for themselves.
  return candidates
    .filter((candidate) => candidate.target.section !== "answer_bank")
    .map((candidate) => ({
      id: candidate.id,
      target: candidate.target,
      label: candidate.label,
      value: candidate.value,
      valuePreview: candidate.valuePreview,
      evidenceText: candidate.evidenceText,
      confidence: candidate.confidence,
      resolution: candidate.resolution,
      resolutionReason: candidate.resolutionReason ?? null,
      notes: candidate.notes,
      conflictChoices: candidate.conflictChoices ?? [],
      visualEvidence: candidate.visualEvidence ?? [],
    }));
}

export async function deriveAndPersistProfileSetupState(
  ctx: ProfileContext,
  input: {
    profile: CandidateProfile;
    searchPreferences: JobSearchPreferences;
    persistedState: ProfileSetupState;
    latestResumeImportRunId?: string | null;
    /** Its status: a finished import's suggestions replace earlier ones. */
    latestResumeImportRunStatus?: ResumeImportRunStatus | null;
    latestResumeImportReviewCandidates?: readonly ResumeImportFieldCandidate[];
    persist?: boolean;
  },
): Promise<ProfileSetupState> {
  const now = new Date().toISOString();
  const storedState = await ctx.repository.getProfileSetupState();
  const basePersistedState = ProfileSetupStateSchema.parse({
    ...storedState,
    ...input.persistedState,
    reviewItems: mergeReviewItems(
      storedState.reviewItems,
      input.persistedState.reviewItems,
    ),
  });
  const reviewCandidates =
    input.latestResumeImportReviewCandidates ??
    (input.latestResumeImportRunId
      ? await ctx.repository.listResumeImportFieldCandidates({
          runId: input.latestResumeImportRunId,
          resolutions: ["needs_review", "abstained"],
        })
      : []);
  const latestBundle = input.latestResumeImportRunId
    ? ((
        await ctx.repository.listResumeImportDocumentBundles({
          runId: input.latestResumeImportRunId,
        })
      )[0] ?? null)
    : null;
  const nextState = ProfileSetupStateSchema.parse({
    ...basePersistedState,
    reviewItems: buildProfileSetupReviewItems({
      currentState: basePersistedState,
      documentBundle: latestBundle,
      now,
      profile: input.profile,
      candidates: reviewCandidates,
      searchPreferences: input.searchPreferences,
      currentRunId: isFinishedResumeImportRunStatus(
        input.latestResumeImportRunStatus,
      )
        ? (input.latestResumeImportRunId ?? null)
        : null,
    }),
  });
  // Search history can complete only an in-progress, otherwise ready setup.
  // Completed or incomplete setups derive the same result without that read.
  const hasRunSearch =
    nextState.status === "in_progress" &&
    evaluateProfileSetupReadiness(
      input.profile,
      input.searchPreferences,
      ctx.jobSites?.counts().enabled,
    ).materiallyComplete &&
    (ctx.hasRunJobSearch?.() ?? false);
  const derivedState = deriveProfileSetupState(
    input.profile,
    input.searchPreferences,
    {
      ...(ctx.jobSites
        ? { enabledSiteCount: ctx.jobSites.counts().enabled }
        : {}),
      currentState: nextState,
      hasRunSearch,
      now,
    },
  );

  if (
    input.persist !== false &&
    JSON.stringify(derivedState) !== JSON.stringify(storedState)
  ) {
    await ctx.repository.saveProfileSetupState(derivedState);
  }

  return derivedState;
}

/**
 * After a resume import, guided setup opens on the first step that still
 * needs the person. It used to open wherever an optional suggestion sat
 * (a proof point on Extras, a summary to confirm on Basics), so the first
 * press after every import was a stepper chip. A person who moved to another
 * step while the import ran keeps the step they chose, and a finished setup
 * is left alone.
 */
export async function landProfileSetupAfterImport(
  ctx: ProfileContext,
  input: { importStartedAt: string },
): Promise<void> {
  const [profile, rawSearchPreferences, storedState] = await Promise.all([
    ctx.repository.getProfile(),
    ctx.repository.getSearchPreferences(),
    ctx.repository.getProfileSetupState(),
  ]);
  const latestRun = await readCurrentResumeImportRun(ctx.repository, profile);
  if (storedState.status === "completed") {
    return;
  }
  if (
    storedState.lastResumedAt !== null &&
    storedState.lastResumedAt > input.importStartedAt
  ) {
    return;
  }
  const readiness = evaluateProfileSetupReadiness(
    profile,
    rawSearchPreferences,
    ctx.jobSites?.counts().enabled,
  );
  if (!readiness.hasResumeText) {
    return;
  }
  const latestResumeImportRunId = latestRun?.id ?? null;
  // Derive first so the landing step sees the review items this import just
  // raised, not only the ones stored before it ran.
  const derived = await deriveAndPersistProfileSetupState(ctx, {
    persistedState: ProfileSetupStateSchema.parse({
      ...storedState,
      status: "in_progress",
    }),
    profile,
    searchPreferences: rawSearchPreferences,
    latestResumeImportRunId,
    latestResumeImportRunStatus: latestRun?.status ?? null,
    persist: false,
  });
  const landingStep =
    derived.status === "completed"
      ? derived.currentStep
      : getProfileSetupLandingStep(
          readiness,
          derived.reviewItems,
          derived.reviewedSteps ?? [],
        );
  await deriveAndPersistProfileSetupState(ctx, {
    persistedState: ProfileSetupStateSchema.parse({
      ...derived,
      currentStep: landingStep,
    }),
    profile,
    searchPreferences: rawSearchPreferences,
    latestResumeImportRunId,
    latestResumeImportRunStatus: latestRun?.status ?? null,
  });
}
