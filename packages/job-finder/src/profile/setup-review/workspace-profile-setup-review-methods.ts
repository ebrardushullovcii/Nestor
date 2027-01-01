import {
  ProfileSetupReviewActionOptionsSchema,
  ProfileSetupReviewActionSchema,
  ProfileSetupStateSchema,
  type CandidateProfile,
  type JobSearchPreferences,
  type ProfileSetupReviewAction,
  type ProfileSetupReviewActionOptions,
  type ProfileSetupState,
  type ResumeImportFieldCandidate,
} from "@nestor/contracts";

import {
  isSearchLocationCandidateTarget,
  sanitizeSearchLocationCandidateValue,
} from "./profile-setup-location-suggestions";
import { deriveAndPersistProfileSetupState } from "../settings/profile-workspace-state";
import { hasBlockingResumeImportCandidates } from "../../resume-import/adjudication/resume-import-candidate-utils";
import {
  applyResolvedResumeImportCandidatesToWorkspace,
  countResumeImportCandidates,
} from "../../resume-import/resume-import-workflow";

import type { ProfileContext } from "../../shared/profile-context";

// Clearing an identity fact leaves it empty (null). Instructional placeholder
// strings must never be re-persisted as candidate facts; UI surfaces render
// their own placeholders for missing values.
import { clearReviewTarget } from "./profile-setup-clear-value";

function applySelectedConflictChoice(
  candidate: ResumeImportFieldCandidate,
  selectedConflictChoiceId: string | undefined,
): ResumeImportFieldCandidate {
  if (!selectedConflictChoiceId) {
    return candidate;
  }

  const selectedChoice = (candidate.conflictChoices ?? []).find(
    (choice) => choice.id === selectedConflictChoiceId,
  );

  if (!selectedChoice) {
    throw new Error(
      `Unknown import conflict choice '${selectedConflictChoiceId}' for '${candidate.label}'.`,
    );
  }

  return {
    ...candidate,
    value: selectedChoice.value,
    normalizedValue: null,
    valuePreview: selectedChoice.valuePreview,
    evidenceText: selectedChoice.evidenceText,
    confidence: selectedChoice.confidence,
    notes: [
      ...candidate.notes,
      `setup_selected_conflict_choice:${selectedChoice.sourceLabel}`,
    ],
    visualEvidence: selectedChoice.visualEvidence,
    conflictChoices: (candidate.conflictChoices ?? []).map((choice) => ({
      ...choice,
      recommended: choice.id === selectedChoice.id,
    })),
  };
}

type SetupReviewInput = {
  ctx: ProfileContext;
  getCurrentSetupStateContext: () => Promise<{
    profile: CandidateProfile;
    searchPreferences: JobSearchPreferences;
    profileSetupState: ProfileSetupState;
    latestResumeImportRun: Awaited<
      ReturnType<ProfileContext["repository"]["getLatestResumeImportRun"]>
    >;
    latestResumeImportAllCandidates: Awaited<
      ReturnType<
        ProfileContext["repository"]["listResumeImportFieldCandidates"]
      >
    >;
    latestResumeImportBundles: readonly Awaited<
      ReturnType<
        ProfileContext["repository"]["listResumeImportDocumentBundles"]
      >
    >[number][];
  }>;
};

export function createWorkspaceProfileSetupReviewMethods(
  input: SetupReviewInput,
) {
  const { ctx, getCurrentSetupStateContext } = input;

  async function applyProfileSetupReviewAction(
    reviewItemId: string,
    action: ProfileSetupReviewAction,
    options: ProfileSetupReviewActionOptions = {},
  ) {
    const parsedAction = ProfileSetupReviewActionSchema.parse(action);
    const parsedOptions = ProfileSetupReviewActionOptionsSchema.parse(options);
    const currentSetupContext = await getCurrentSetupStateContext();
    const targetItem = currentSetupContext.profileSetupState.reviewItems.find(
      (item) => item.id === reviewItemId,
    );

    if (!targetItem) {
      throw new Error(`Unknown profile setup review item '${reviewItemId}'.`);
    }

    let nextProfile = currentSetupContext.profile;
    let nextSearchPreferences = currentSetupContext.searchPreferences;
    let nextProfileSetupState = currentSetupContext.profileSetupState;
    let nextCandidates = currentSetupContext.latestResumeImportAllCandidates;
    const now = new Date().toISOString();
    let nextStatus: ProfileSetupState["reviewItems"][number]["status"] =
      parsedAction === "dismiss" ? "dismissed" : "confirmed";
    const linkedCandidate = targetItem.sourceCandidateId
      ? (nextCandidates.find(
          (candidate) => candidate.id === targetItem.sourceCandidateId,
        ) ?? null)
      : null;
    const resolvedRun = () =>
      currentSetupContext.latestResumeImportRun
        ? {
            ...currentSetupContext.latestResumeImportRun,
            status: hasBlockingResumeImportCandidates(nextCandidates)
              ? ("review_ready" as const)
              : ("applied" as const),
            candidateCounts: countResumeImportCandidates(nextCandidates),
          }
        : null;

    if (parsedAction === "confirm") {
      ({ nextCandidates, nextProfile, nextSearchPreferences } =
        confirmReviewCandidate({
          targetItem,
          linkedCandidate,
          parsedOptions,
          now,
          currentSetupContext,
          nextCandidates,
          nextProfile,
          nextSearchPreferences,
        }));
    }

    if (parsedAction === "dismiss" && linkedCandidate) {
      nextCandidates = nextCandidates.map((candidate) =>
        candidate.id === linkedCandidate.id
          ? {
              ...candidate,
              resolution: "rejected",
              resolutionReason: "setup_dismissed",
              resolvedAt: now,
            }
          : candidate,
      );
    }

    if (parsedAction === "clear_value") {
      nextStatus = "edited";

      if (linkedCandidate) {
        nextCandidates = nextCandidates.map((candidate) =>
          candidate.id === linkedCandidate.id
            ? {
                ...candidate,
                resolution: "rejected",
                resolutionReason: "setup_cleared_value",
                resolvedAt: now,
              }
            : candidate,
        );
      }

      ({ nextProfile, nextSearchPreferences } = clearReviewTarget(
        targetItem,
        nextProfile,
        nextSearchPreferences,
      ));
    }

    if (
      currentSetupContext.latestResumeImportRun &&
      nextCandidates !== currentSetupContext.latestResumeImportAllCandidates
    ) {
      await ctx.repository.replaceResumeImportRunArtifacts({
        run: resolvedRun()!,
        documentBundles: currentSetupContext.latestResumeImportBundles,
        fieldCandidates: nextCandidates,
      });
    }

    if (
      JSON.stringify(nextProfile) !==
        JSON.stringify(currentSetupContext.profile) ||
      JSON.stringify(nextSearchPreferences) !==
        JSON.stringify(currentSetupContext.searchPreferences)
    ) {
      await ctx.repository.saveProfileAndSearchPreferences(
        nextProfile,
        nextSearchPreferences,
      );
    }

    nextProfileSetupState = ProfileSetupStateSchema.parse({
      ...nextProfileSetupState,
      reviewItems: nextProfileSetupState.reviewItems.map((item) =>
        item.id === reviewItemId
          ? {
              ...item,
              status: nextStatus,
              resolvedAt: now,
            }
          : item,
      ),
    });
    await deriveAndPersistProfileSetupState(ctx, {
      persistedState: nextProfileSetupState,
      profile: nextProfile,
      searchPreferences: nextSearchPreferences,
      latestResumeImportRunId:
        currentSetupContext.latestResumeImportRun?.id ?? null,
      latestResumeImportRunStatus: resolvedRun()?.status ?? null,
      latestResumeImportReviewCandidates: nextCandidates.filter(
        (candidate) =>
          candidate.resolution === "needs_review" ||
          candidate.resolution === "abstained",
      ),
    });
  }

  return {
    applyProfileSetupReviewAction,
  };
}

type SetupReviewContext = Awaited<
  ReturnType<SetupReviewInput["getCurrentSetupStateContext"]>
>;
type ReviewItem = ProfileSetupState["reviewItems"][number];

function confirmReviewCandidate(input: {
  targetItem: ReviewItem;
  linkedCandidate:
    | SetupReviewContext["latestResumeImportAllCandidates"][number]
    | null;
  parsedOptions: ReturnType<typeof ProfileSetupReviewActionOptionsSchema.parse>;
  now: string;
  currentSetupContext: SetupReviewContext;
  nextCandidates: SetupReviewContext["latestResumeImportAllCandidates"];
  nextProfile: CandidateProfile;
  nextSearchPreferences: JobSearchPreferences;
}) {
  const {
    targetItem,
    linkedCandidate,
    parsedOptions,
    now,
    currentSetupContext,
  } = input;
  let { nextCandidates, nextProfile, nextSearchPreferences } = input;
  if (!linkedCandidate) {
    throw new Error(
      `Review item '${targetItem.label}' does not have a confirmable suggested value.`,
    );
  }

  nextCandidates = nextCandidates.map((candidate) => {
    if (candidate.id !== linkedCandidate.id) {
      return candidate;
    }

    const selected = applySelectedConflictChoice(
      candidate,
      parsedOptions.selectedConflictChoiceId,
    );

    return {
      ...selected,
      // A confirmed preferred-location suggestion must land as a job
      // location, not as the home address it was read from.
      value: isSearchLocationCandidateTarget(selected.target)
        ? sanitizeSearchLocationCandidateValue(selected.value)
        : selected.value,
      resolution: "auto_applied" as const,
      resolutionReason: "review_confirmed",
      resolvedAt: now,
    };
  });
  const mergedImportResult = applyResolvedResumeImportCandidatesToWorkspace({
    profile: nextProfile,
    searchPreferences: nextSearchPreferences,
    candidates: nextCandidates,
    analysisProviderKind:
      currentSetupContext.latestResumeImportRun?.analysisProviderKind ?? null,
    analysisProviderLabel:
      currentSetupContext.latestResumeImportRun?.analysisProviderLabel ?? null,
    analysisWarnings: nextProfile.baseResume.analysisWarnings,
    confirmedCandidateId: linkedCandidate.id,
    replaceExperienceAchievements:
      currentSetupContext.latestResumeImportRun?.trigger === "refresh",
  });

  // Confirm applies a saved suggestion. It did not read the source again
  // and must not advance its analysis date or change its provenance.
  nextProfile = {
    ...mergedImportResult.profile,
    baseResume: nextProfile.baseResume,
  };
  nextSearchPreferences = mergedImportResult.searchPreferences;

  return { nextCandidates, nextProfile, nextSearchPreferences };
}
