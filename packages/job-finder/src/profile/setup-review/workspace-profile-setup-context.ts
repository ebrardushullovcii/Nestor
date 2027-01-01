import {
  CandidateProfileSchema,
  ProfileSetupStateSchema,
  ResumeDocumentBundleSchema,
  type CandidateProfile,
  type ProfileSetupState,
  type ResumeDocumentBundle,
} from "@nestor/contracts";

import {
  deriveAndPersistProfileSetupState,
  readCurrentResumeImportRun,
  summarizeReviewCandidates,
} from "../settings/profile-workspace-state";
import { hasBlockingResumeImportCandidates } from "../../resume-import/adjudication/resume-import-candidate-utils";
import {
  countResumeImportCandidates,
  isResumeImportActiveInProcess,
} from "../../resume-import/resume-import-workflow";
import {
  clearSettledVisionDeferredWarnings,
  recoverInterruptedDeferredVisionRun,
  recoverInterruptedTextImportRun,
} from "../../resume-import/workflow/resume-import-recovery";
import { createUniqueId } from "../../shared/job-finder-text-and-ids";
import { normalizeSearchPreferences } from "../../shared/search-preferences";
import type { ProfileContext } from "../../shared/profile-context";

function buildBundleFromStoredResume(
  profile: CandidateProfile,
): ResumeDocumentBundle {
  const createdAt =
    profile.baseResume.textUpdatedAt ?? new Date().toISOString();
  const runId = createUniqueId("resume_import_refresh");
  const text = profile.baseResume.textContent?.trim() ?? null;
  const blocks = text
    ? text
        .split(/\r?\n/)
        .map((entry) => entry.trim())
        .filter(Boolean)
        .map((entry, index) => ({
          id: `resume_block_${index + 1}`,
          pageNumber: 1,
          readingOrder: index,
          text: entry,
          kind: index === 0 ? "heading" : "paragraph",
          sectionHint: index === 0 ? "identity" : "other",
          bbox: null,
          sourceParserKinds: ["plain_text"],
          sourceConfidence: 1,
        }))
    : [];

  return ResumeDocumentBundleSchema.parse({
    id: createUniqueId("resume_bundle"),
    runId,
    sourceResumeId: profile.baseResume.id,
    sourceFileKind: "plain_text",
    primaryParserKind: "plain_text",
    parserKinds: ["plain_text"],
    createdAt,
    warnings: [],
    pages: [
      {
        pageNumber: 1,
        text,
        charCount: text?.length ?? 0,
        parserKinds: ["plain_text"],
        usedOcr: false,
      },
    ],
    blocks,
    fullText: text,
  });
}

function getCandidateResolutionForReviewStatus(
  status: ProfileSetupState["reviewItems"][number]["status"],
) {
  switch (status) {
    case "confirmed":
      return {
        resolution: "auto_applied" as const,
        resolutionReason: "review_confirmed",
      };
    case "edited":
      return {
        resolution: "rejected" as const,
        resolutionReason: "review_edited",
      };
    case "dismissed":
      return {
        resolution: "rejected" as const,
        resolutionReason: "review_dismissed",
      };
    default:
      return null;
  }
}

async function syncLatestResumeImportCandidatesWithSetupState(
  ctx: ProfileContext,
  input: {
    documentBundles: readonly ResumeDocumentBundle[];
    latestResumeImportRun: Awaited<
      ReturnType<ProfileContext["repository"]["getLatestResumeImportRun"]>
    >;
    profileSetupState: ProfileSetupState;
    candidates: readonly Awaited<
      ReturnType<
        ProfileContext["repository"]["listResumeImportFieldCandidates"]
      >
    >[number][];
  },
) {
  const { latestResumeImportRun } = input;

  if (!latestResumeImportRun || input.candidates.length === 0) {
    return {
      latestResumeImportRun,
      latestResumeImportAllCandidates: [...input.candidates],
      latestResumeImportReviewCandidates: input.candidates.filter(
        (candidate) =>
          candidate.resolution === "needs_review" ||
          candidate.resolution === "abstained",
      ),
    };
  }

  const resolutionByCandidateId = new Map(
    input.profileSetupState.reviewItems
      .filter(
        (item) => item.sourceCandidateId !== null && item.status !== "pending",
      )
      .map((item) => [item.sourceCandidateId!, item]),
  );
  let changed = false;
  const nextCandidates = input.candidates.map((candidate) => {
    const linkedReviewItem = resolutionByCandidateId.get(candidate.id);
    const nextResolution = linkedReviewItem
      ? getCandidateResolutionForReviewStatus(linkedReviewItem.status)
      : null;

    if (!linkedReviewItem || !nextResolution) {
      return candidate;
    }

    const nextResolvedAt =
      linkedReviewItem.resolvedAt ?? new Date().toISOString();

    if (
      candidate.resolution === nextResolution.resolution &&
      candidate.resolutionReason === nextResolution.resolutionReason &&
      candidate.resolvedAt === nextResolvedAt
    ) {
      return candidate;
    }

    changed = true;
    return {
      ...candidate,
      resolution: nextResolution.resolution,
      resolutionReason: nextResolution.resolutionReason,
      resolvedAt: nextResolvedAt,
    };
  });

  if (!changed) {
    return {
      latestResumeImportRun,
      latestResumeImportAllCandidates: [...input.candidates],
      latestResumeImportReviewCandidates: input.candidates.filter(
        (candidate) =>
          candidate.resolution === "needs_review" ||
          candidate.resolution === "abstained",
      ),
    };
  }

  const nextRun = {
    ...latestResumeImportRun,
    status: hasBlockingResumeImportCandidates(nextCandidates)
      ? ("review_ready" as const)
      : ("applied" as const),
    candidateCounts: countResumeImportCandidates(nextCandidates),
  };

  await ctx.repository.replaceResumeImportRunArtifacts({
    run: nextRun,
    documentBundles: input.documentBundles,
    fieldCandidates: nextCandidates,
  });

  return {
    latestResumeImportRun: nextRun,
    latestResumeImportAllCandidates: nextCandidates,
    latestResumeImportReviewCandidates: nextCandidates.filter(
      (candidate) =>
        candidate.resolution === "needs_review" ||
        candidate.resolution === "abstained",
    ),
  };
}

export function createWorkspaceProfileSetupContextHelpers(ctx: ProfileContext) {
  function freezeDisplayValue(value: unknown): void {
    if (value === null || typeof value !== "object" || Object.isFrozen(value))
      return;
    for (const child of Object.values(value)) freezeDisplayValue(child);
    Object.freeze(value);
  }
  const normalizedPreferences = new WeakMap<
    object,
    ReturnType<typeof normalizeSearchPreferences>
  >();
  function readNormalizedPreferences(
    rawSearchPreferences: Awaited<
      ReturnType<ProfileContext["repository"]["getSearchPreferences"]>
    >,
  ) {
    let searchPreferences = Object.isFrozen(rawSearchPreferences)
      ? normalizedPreferences.get(rawSearchPreferences)
      : undefined;
    if (!searchPreferences) {
      searchPreferences = normalizeSearchPreferences(rawSearchPreferences);
      if (Object.isFrozen(rawSearchPreferences)) {
        freezeDisplayValue(searchPreferences);
        normalizedPreferences.set(rawSearchPreferences, searchPreferences);
      }
    }
    return searchPreferences;
  }
  async function getCurrentSetupStateContext(borrowValidated = false) {
    const [persistedProfile, rawSearchPreferences, persistedState] =
      await Promise.all([
        borrowValidated && ctx.repository.readProfileProjection
          ? ctx.repository.readProfileProjection()
          : ctx.repository.getProfile(),
        borrowValidated && ctx.repository.readSearchPreferencesProjection
          ? ctx.repository.readSearchPreferencesProjection()
          : ctx.repository.getSearchPreferences(),
        ctx.repository.getProfileSetupState(),
      ]);
    // A rejected replacement file leaves the working resume's import current.
    const persistedLatestResumeImportRun = await readCurrentResumeImportRun(
      ctx.repository,
      persistedProfile,
    );
    const searchPreferences = readNormalizedPreferences(rawSearchPreferences);
    const latestResumeImportRun = recoverCurrentImportRun(
      ctx,
      persistedLatestResumeImportRun,
    );
    const profile = clearSettledVisionDeferredWarnings({
      profile: persistedProfile,
      run: latestResumeImportRun,
    });
    if (profile !== persistedProfile) {
      await ctx.repository.saveProfile(profile);
    }
    const [latestResumeImportAllCandidates, latestResumeImportBundles] =
      latestResumeImportRun
        ? await Promise.all([
            ctx.repository.listResumeImportFieldCandidates({
              runId: latestResumeImportRun.id,
            }),
            ctx.repository.listResumeImportDocumentBundles({
              runId: latestResumeImportRun.id,
            }),
          ])
        : ([[], []] as const);
    if (
      latestResumeImportRun &&
      persistedLatestResumeImportRun &&
      (latestResumeImportRun.modelRoles?.vision.status !==
        persistedLatestResumeImportRun.modelRoles?.vision.status ||
        latestResumeImportRun.status !== persistedLatestResumeImportRun.status)
    ) {
      await ctx.repository.replaceResumeImportRunArtifacts({
        run: latestResumeImportRun,
        documentBundles: latestResumeImportBundles,
        fieldCandidates: latestResumeImportAllCandidates,
      });
    }
    const latestResumeImportReviewCandidates =
      latestResumeImportAllCandidates.filter(
        (candidate) =>
          candidate.resolution === "needs_review" ||
          candidate.resolution === "abstained",
      );
    const profileSetupState = await deriveAndPersistProfileSetupState(ctx, {
      persistedState,
      profile,
      searchPreferences,
      latestResumeImportRunId: latestResumeImportRun?.id ?? null,
      latestResumeImportRunStatus: latestResumeImportRun?.status ?? null,
      latestResumeImportReviewCandidates,
    });
    const syncedImportState =
      await syncLatestResumeImportCandidatesWithSetupState(ctx, {
        profileSetupState,
        latestResumeImportRun,
        candidates: latestResumeImportAllCandidates,
        documentBundles: latestResumeImportBundles,
      });

    return {
      profile: CandidateProfileSchema.parse(profile),
      // Already validated, and owned by this read, by the normalization above.
      searchPreferences,
      profileSetupState: ProfileSetupStateSchema.parse(profileSetupState),
      latestResumeImportRun: syncedImportState.latestResumeImportRun,
      latestResumeImportAllCandidates:
        syncedImportState.latestResumeImportAllCandidates,
      latestResumeImportReviewCandidates:
        syncedImportState.latestResumeImportReviewCandidates,
      latestResumeImportReviewCandidateSummaries: summarizeReviewCandidates(
        syncedImportState.latestResumeImportReviewCandidates,
      ),
      latestResumeImportBundles,
    };
  }

  return {
    buildBundleFromStoredResume,
    getCurrentSetupStateContext,
  };
}

function recoverCurrentImportRun(
  ctx: ProfileContext,
  persistedLatestResumeImportRun: Awaited<
    ReturnType<typeof readCurrentResumeImportRun>
  >,
) {
  // A visual scan is live while its import's foreground runs here, or
  // while its deferred branch does; only then is it not cut off.
  const importActive = isResumeImportActiveInProcess(ctx);
  const visionActive =
    importActive ||
    (persistedLatestResumeImportRun !== null &&
      ctx.activeResumeVisionRunIds.has(persistedLatestResumeImportRun.id));
  const latestResumeImportRun = persistedLatestResumeImportRun
    ? recoverInterruptedTextImportRun({
        run: recoverInterruptedDeferredVisionRun({
          run: persistedLatestResumeImportRun,
          isActiveInCurrentProcess: visionActive,
        }),
        isImportActiveInCurrentProcess: importActive,
        isVisionActiveInCurrentProcess: visionActive,
      })
    : null;
  return latestResumeImportRun;
}
