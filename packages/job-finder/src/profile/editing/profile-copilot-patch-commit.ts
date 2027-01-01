import type {
  ProfileCopilotPatchGroup,
  ProfileCopilotMessage,
  ResumeApplicationMode,
  TailoringMode,
  CandidateProfile,
  JobSearchPreferences,
} from "@nestor/contracts";
import type { ProfileCopilotDependencies } from "./profile-copilot-dependencies";
import {
  commitProfileCopilotStateWithStaleRetry,
  type CommitProfileCopilotStateInput,
} from "./profile-commit-stale-conflict";
import { applyPatchGroupOperationsToWorkspace } from "./profile-copilot-patch-operations";
import { resolvePendingReviewItemsAfterExplicitSave } from "../setup-review/profile-setup-review-items";
import { deriveAndPersistProfileSetupState } from "../settings/profile-workspace-state";
import {
  buildProfileRevision,
  nextProfileRevisionSequence,
} from "./profile-revisions";

function hasValidPatchValues(patchGroup: ProfileCopilotPatchGroup): boolean {
  return patchGroup.operations.every((operation) => {
    if (operation.operation !== "replace_search_preferences_fields") {
      if (operation.operation !== "replace_compensation_preferences_fields") {
        return true;
      }

      return [operation.value.minimum, operation.value.maximum]
        .filter(
          (entry): entry is number => entry !== undefined && entry !== null,
        )
        .every((entry) => Number.isInteger(entry) && entry >= 0);
    }

    const currencyIsValid =
      operation.value.salaryCurrency === undefined ||
      operation.value.salaryCurrency === null ||
      /^[A-Z]{3}$/.test(operation.value.salaryCurrency.trim().toUpperCase());
    const salaryValuesAreValid = [
      operation.value.minimumSalaryUsd,
      operation.value.targetSalaryUsd,
    ]
      .filter((entry): entry is number => entry !== undefined && entry !== null)
      .every((entry) => Number.isInteger(entry) && entry >= 0);

    return currencyIsValid && salaryValuesAreValid;
  });
}

export function findUniqueProfileCopilotPatchGroup(
  messages: readonly ProfileCopilotMessage[],
  patchGroupId: string,
): {
  message: ProfileCopilotMessage;
  patchGroup: ProfileCopilotPatchGroup;
} | null {
  let match: {
    message: ProfileCopilotMessage;
    patchGroup: ProfileCopilotPatchGroup;
  } | null = null;

  for (const message of messages) {
    for (const patchGroup of message.patchGroups) {
      if (patchGroup.id !== patchGroupId) {
        continue;
      }

      if (match) {
        // Legacy provider IDs may have been persisted more than once. A
        // caller that has only the group ID must never silently apply the
        // oldest matching proposal.
        return null;
      }

      match = { message, patchGroup };
    }
  }

  return match;
}

/**
 * The Settings half of the resume level a patch group leaves behind, or null
 * when it leaves `settings.resumeApplicationMode` alone. A tailoring strength
 * chosen while the person is on Original moves them off it: asking for Light
 * means a written resume, and changing only the strength left Settings on
 * Original while the Assistant said the change was made. The saved strength
 * repeated beside another edit is not a choice and keeps Original; new
 * replies drop it before they are stored, and this covers cards saved
 * earlier.
 */
function resolveResumeApplicationModeAfterPatchGroup(
  patchGroup: Pick<ProfileCopilotPatchGroup, "operations">,
  current: ResumeApplicationMode,
  savedTailoringMode: TailoringMode,
): ResumeApplicationMode | null {
  let next: ResumeApplicationMode = current;
  for (const operation of patchGroup.operations) {
    if (operation.operation === "set_resume_approach") {
      next =
        operation.value === "original_resume"
          ? "original_resume"
          : "tailored_per_job";
    } else if (
      operation.operation === "replace_search_preferences_fields" &&
      operation.value.tailoringMode !== undefined &&
      operation.value.tailoringMode !== savedTailoringMode &&
      next === "original_resume"
    ) {
      next = "tailored_per_job";
    }
  }
  return next === current ? null : next;
}

/** What an applied patch group found and left behind. */
export interface AppliedProfilePatchGroup {
  profileBefore: CandidateProfile;
  searchPreferencesBefore: JobSearchPreferences;
  profileAfter: CandidateProfile;
  searchPreferencesAfter: JobSearchPreferences;
  resumeApplicationMode: {
    before: ResumeApplicationMode | null;
    after: ResumeApplicationMode;
  } | null;
}

type ApplyPatchOptions = {
  messageId?: string | null;
  patchGroup?: ProfileCopilotPatchGroup;
  /** Overrides the revision reason (assistant sidebar edits). */
  reason?: string;
};

type PatchAttempt = {
  pendingResumeApplicationMode: ResumeApplicationMode | null;
  committedResumeApplicationModeBefore: ResumeApplicationMode | null;
  committedValues: Omit<
    AppliedProfilePatchGroup,
    "resumeApplicationMode"
  > | null;
};

export async function commitProfileCopilotPatchGroup(
  input: ProfileCopilotDependencies,
  patchGroupId: string,
  options?: ApplyPatchOptions,
): Promise<AppliedProfilePatchGroup> {
  const { ctx, commitResumeApplicationMode } = input;
  // The Settings half of a resume-level change, from the attempt that
  // committed. Written once the profile commit has landed.
  const attempt: PatchAttempt = {
    pendingResumeApplicationMode: null,
    committedResumeApplicationModeBefore: null,
    // What the committing attempt found and left, for per-change undo.
    committedValues: null,
  };
  const prepareAttempt = () =>
    preparePatchAttempt(input, patchGroupId, attempt, options);

  await commitProfileCopilotStateWithStaleRetry(ctx.repository, prepareAttempt);
  if (attempt.pendingResumeApplicationMode) {
    await commitResumeApplicationMode(attempt.pendingResumeApplicationMode);
  }
  if (!attempt.committedValues) {
    throw new Error("The profile change was not committed.");
  }
  return {
    ...attempt.committedValues,
    resumeApplicationMode: attempt.pendingResumeApplicationMode
      ? {
          before: attempt.committedResumeApplicationModeBefore,
          after: attempt.pendingResumeApplicationMode,
        }
      : null,
  };
}

async function preparePatchAttempt(
  { ctx, getCurrentSetupStateContext }: ProfileCopilotDependencies,
  patchGroupId: string,
  attempt: PatchAttempt,
  options?: ApplyPatchOptions,
): Promise<CommitProfileCopilotStateInput> {
  const [messages, currentSetupContext, existingRevisions, settings] =
    await Promise.all([
      ctx.repository.listProfileCopilotMessages(),
      getCurrentSetupStateContext(),
      ctx.repository.listProfileRevisions(),
      ctx.repository.getSettings(),
    ]);
  const captured = await ctx.repository.getProfileWithRevision();
  const now = new Date().toISOString();
  const persistedMatch = findUniqueProfileCopilotPatchGroup(
    messages,
    patchGroupId,
  );
  const patchGroup = options?.patchGroup ?? persistedMatch?.patchGroup;

  if (!patchGroup) {
    throw new Error(`Unknown profile copilot patch group '${patchGroupId}'.`);
  }

  if (!hasValidPatchValues(patchGroup)) {
    throw new Error(
      "Profile Copilot returned a malformed field value. Rewrite the request with the field and value stated directly.",
    );
  }

  const sourceMessage = findPatchSourceMessage(
    messages,
    patchGroupId,
    options,
    persistedMatch,
  );

  const patched = applyPatchGroupOperationsToWorkspace(
    {
      profile: captured.profile,
      searchPreferences: currentSetupContext.searchPreferences,
      profileSetupState: currentSetupContext.profileSetupState,
    },
    patchGroup,
    now,
  );
  const currentResumeApplicationMode =
    settings.resumeApplicationMode ?? "tailored_per_job";
  attempt.pendingResumeApplicationMode =
    resolveResumeApplicationModeAfterPatchGroup(
      patchGroup,
      currentResumeApplicationMode,
      currentSetupContext.searchPreferences.tailoringMode,
    );
  attempt.committedResumeApplicationModeBefore = currentResumeApplicationMode;
  attempt.committedValues = {
    profileBefore: captured.profile,
    searchPreferencesBefore: currentSetupContext.searchPreferences,
    profileAfter: patched.profile,
    searchPreferencesAfter: patched.searchPreferences,
  };

  const nextProfileSetupState = resolvePendingReviewItemsAfterExplicitSave({
    currentProfile: captured.profile,
    currentSearchPreferences: currentSetupContext.searchPreferences,
    nextProfile: patched.profile,
    nextSearchPreferences: patched.searchPreferences,
    profileSetupState: patched.profileSetupState,
    now,
  });

  const refreshedLatestResumeImportReviewCandidates =
    currentSetupContext.latestResumeImportAllCandidates.filter(
      (candidate) =>
        candidate.resolution === "needs_review" ||
        candidate.resolution === "abstained",
    );
  const derivedProfileSetupState = await deriveAndPersistProfileSetupState(
    ctx,
    {
      persistedState: nextProfileSetupState,
      profile: patched.profile,
      searchPreferences: patched.searchPreferences,
      latestResumeImportRunId:
        currentSetupContext.latestResumeImportRun?.id ?? null,
      latestResumeImportRunStatus:
        currentSetupContext.latestResumeImportRun?.status ?? null,
      latestResumeImportReviewCandidates:
        refreshedLatestResumeImportReviewCandidates,
      persist: false,
    },
  );

  return {
    profile: patched.profile,
    searchPreferences: patched.searchPreferences,
    profileSetupState: derivedProfileSetupState,
    // A flag delta instead of a whole-message snapshot: sibling groups
    // keep their transaction-current apply/reject status even if they
    // change between this capture and the commit.
    ...(sourceMessage
      ? {
          messagePatchFlags: [
            {
              messageId: sourceMessage.id,
              patchGroupId,
              applyMode: "applied",
            },
          ],
        }
      : {}),
    revisions: [
      buildProfileRevision({
        trigger: "assistant_patch",
        profile: captured.profile,
        searchPreferences: currentSetupContext.searchPreferences,
        profileSetupState: currentSetupContext.profileSetupState,
        // Recorded beside the "before" state so a later undo can tell
        // this change apart from the person's own edits.
        profileAfter: patched.profile,
        searchPreferencesAfter: patched.searchPreferences,
        ...(attempt.pendingResumeApplicationMode
          ? {
              resumeApplicationMode: currentResumeApplicationMode,
              resumeApplicationModeAfter: attempt.pendingResumeApplicationMode,
            }
          : {}),
        sequence: nextProfileRevisionSequence(existingRevisions),
        reason: options?.reason ?? `Assistant patch: ${patchGroup.summary}`,
        messageId: options?.messageId ?? sourceMessage?.id ?? null,
        patchGroupId,
      }),
    ],
    expectedProfileRevision: captured.revision,
  };
}

function findPatchSourceMessage(
  messages: readonly ProfileCopilotMessage[],
  patchGroupId: string,
  options: ApplyPatchOptions | undefined,
  persistedMatch: ReturnType<typeof findUniqueProfileCopilotPatchGroup>,
) {
  return (
    (options?.messageId
      ? (messages.find(
          (message) =>
            message.id === options.messageId &&
            message.patchGroups.some((group) => group.id === patchGroupId),
        ) ?? null)
      : null) ??
    persistedMatch?.message ??
    null
  );
}
