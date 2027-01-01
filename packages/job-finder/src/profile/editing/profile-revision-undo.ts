import type {
  CandidateProfile,
  JobSearchPreferences,
  ProfileRevision,
} from "@nestor/contracts";
import type { ProfileCopilotDependencies } from "./profile-copilot-dependencies";
import {
  buildProfileRevision,
  nextProfileRevisionSequence,
} from "./profile-revisions";
import { commitProfileCopilotStateWithStaleRetry } from "./profile-commit-stale-conflict";
import { normalizeSearchPreferences } from "../../shared/search-preferences";

/**
 * Plain-language names of the top-level fields that differ.
 *
 * Used to tell a person which of their own edits an undo would have thrown
 * away, by name, instead of refusing without saying why.
 */
function collectChangedFieldLabels(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): string[] {
  const labels: string[] = [];
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of keys) {
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) {
      labels.push(
        key
          .replace(/([a-z0-9])([A-Z])/gu, "$1 $2")
          .replace(/_/gu, " ")
          .toLowerCase(),
      );
    }
  }

  return labels.sort();
}

/**
 * Fields a person changed by hand after the assistant last wrote.
 *
 * The log stores what each assistant change left behind, so anything that
 * differs between that and the state the next change found was written by
 * somebody other than the assistant.
 */
function collectManualEditsAfterRevision(input: {
  currentProfile: CandidateProfile;
  currentSearchPreferences: JobSearchPreferences;
  /** Newest first, exactly as the repository returns them. */
  revisionsNewestFirst: readonly ProfileRevision[];
  fromSequence: number;
}): string[] {
  const labels = new Set<string>();
  const ordered = [...input.revisionsNewestFirst]
    .filter((revision) => revision.sequence >= input.fromSequence)
    .sort((left, right) => left.sequence - right.sequence);

  for (const [index, revision] of ordered.entries()) {
    if (!revision.snapshotProfileAfter) {
      // Recorded before the after-state existed: nothing can be compared, so
      // this gap is left uncounted rather than reported as a manual edit.
      continue;
    }

    const next = ordered[index + 1];
    const nextProfile = next?.snapshotProfile ?? input.currentProfile;
    const nextSearchPreferences =
      next?.snapshotSearchPreferences ?? input.currentSearchPreferences;

    for (const label of collectChangedFieldLabels(
      revision.snapshotProfileAfter,
      nextProfile,
    )) {
      labels.add(label);
    }

    if (revision.snapshotSearchPreferencesAfter) {
      for (const label of collectChangedFieldLabels(
        revision.snapshotSearchPreferencesAfter,
        nextSearchPreferences,
      )) {
        labels.add(label);
      }
    }
  }

  return [...labels].sort();
}

export async function undoProfileRevision(
  {
    ctx,
    getCurrentSetupStateContext,
    commitResumeApplicationMode,
  }: ProfileCopilotDependencies,
  revisionId: string,
) {
  const currentSetupContext = await getCurrentSetupStateContext();
  const revisions = await ctx.repository.listProfileRevisions();
  const targetRevision = revisions.find(
    (revision) => revision.id === revisionId,
  );

  if (!targetRevision) {
    throw new Error(`Unknown profile revision '${revisionId}'.`);
  }

  // Undo reaches back to the state this revision found, which also reverses
  // every assistant change recorded after it. That is the point — an undo
  // list you can only use from the top is not an undo list — but it must
  // never take a person's own later edit with it.
  const laterAssistantRevisionCount = revisions.filter(
    (revision) =>
      revision.sequence > targetRevision.sequence &&
      revision.trigger === "assistant_patch",
  ).length;
  const fieldsThisUndoWouldChange = new Set([
    ...collectChangedFieldLabels(
      currentSetupContext.profile,
      targetRevision.snapshotProfile,
    ),
    ...collectChangedFieldLabels(
      currentSetupContext.searchPreferences,
      targetRevision.snapshotSearchPreferences,
    ),
  ]);
  const conflictingManualEdits = collectManualEditsAfterRevision({
    currentProfile: currentSetupContext.profile,
    currentSearchPreferences: currentSetupContext.searchPreferences,
    revisionsNewestFirst: revisions,
    fromSequence: targetRevision.sequence,
  }).filter((label) => fieldsThisUndoWouldChange.has(label));

  if (conflictingManualEdits.length > 0) {
    throw new Error(
      `This change cannot be undone: you edited ${conflictingManualEdits.join(", ")} yourself afterwards, and undoing would overwrite your own edit. Change ${conflictingManualEdits.length === 1 ? "that field" : "those fields"} by hand instead.`,
    );
  }

  // Original lives in Settings, so the profile snapshot cannot put it back.
  // The assistant changes being undone recorded the Settings half; undo
  // restores the first one's "before" unless the person has chosen a level
  // in Settings since, which is theirs to keep.
  const resumeLevelChanges = revisions
    .filter(
      (revision) =>
        revision.sequence >= targetRevision.sequence &&
        revision.trigger === "assistant_patch" &&
        revision.snapshotResumeApplicationMode !== null &&
        revision.snapshotResumeApplicationModeAfter !== null,
    )
    .sort((left, right) => left.sequence - right.sequence);
  const currentResumeApplicationMode =
    (await ctx.repository.getSettings()).resumeApplicationMode ??
    "tailored_per_job";
  const firstResumeLevelChange = resumeLevelChanges[0] ?? null;
  const lastResumeLevelChange = resumeLevelChanges.at(-1) ?? null;
  const restoredResumeApplicationMode =
    firstResumeLevelChange?.snapshotResumeApplicationMode &&
    lastResumeLevelChange?.snapshotResumeApplicationModeAfter ===
      currentResumeApplicationMode &&
    firstResumeLevelChange.snapshotResumeApplicationMode !==
      currentResumeApplicationMode
      ? firstResumeLevelChange.snapshotResumeApplicationMode
      : null;

  const undoReason = targetRevision.reason
    ? `Undo: ${targetRevision.reason}`
    : "Undo profile revision";
  const undoRevision = buildProfileRevision({
    trigger: "undo",
    profile: currentSetupContext.profile,
    searchPreferences: currentSetupContext.searchPreferences,
    profileSetupState: currentSetupContext.profileSetupState,
    profileAfter: targetRevision.snapshotProfile,
    searchPreferencesAfter: targetRevision.snapshotSearchPreferences,
    ...(restoredResumeApplicationMode
      ? {
          resumeApplicationMode: currentResumeApplicationMode,
          resumeApplicationModeAfter: restoredResumeApplicationMode,
        }
      : {}),
    sequence: nextProfileRevisionSequence(revisions),
    reason:
      laterAssistantRevisionCount > 0
        ? `${undoReason} (and ${laterAssistantRevisionCount} later assistant change${laterAssistantRevisionCount === 1 ? "" : "s"})`
        : undoReason,
    restoredFromRevisionId: targetRevision.id,
  });

  await commitProfileCopilotStateWithStaleRetry(ctx.repository, async () => {
    const captured = await ctx.repository.getProfileWithRevision();
    return {
      profile: targetRevision.snapshotProfile,
      searchPreferences: normalizeSearchPreferences(
        targetRevision.snapshotSearchPreferences,
      ),
      profileSetupState: targetRevision.snapshotProfileSetupState,
      revisions: [undoRevision],
      expectedProfileRevision: captured.revision,
    };
  });
  if (restoredResumeApplicationMode) {
    await commitResumeApplicationMode(restoredResumeApplicationMode);
  }
}
