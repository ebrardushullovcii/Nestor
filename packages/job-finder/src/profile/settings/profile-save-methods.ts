import {
  CandidateProfileSchema,
  JobSearchPreferencesSchema,
  ProfileSetupStateSchema,
  type CandidateProfile,
  type JobSearchPreferences,
  type ProfileSetupState,
} from "@nestor/contracts";

import type { ProfileContext } from "../../shared/profile-context";
import { normalizeProfileBeforeSave } from "../../resume-import/profile-merge";
import { resolvePendingReviewItemsAfterExplicitSave } from "../setup-review/profile-setup-review-items";
import {
  deriveAndPersistProfileSetupState,
  readCurrentResumeImportRun,
} from "./profile-workspace-state";

import { normalizeSearchPreferences } from "../../shared/search-preferences";

export function createProfileSaveMethods(ctx: ProfileContext) {
  const { repository } = ctx;
  async function landSetupState(
    profile: CandidateProfile,
    searchPreferences: JobSearchPreferences,
    persistedState: ProfileSetupState,
  ) {
    const currentRun = await readCurrentResumeImportRun(repository, profile);
    await deriveAndPersistProfileSetupState(ctx, {
      persistedState,
      profile,
      searchPreferences,
      latestResumeImportRunId: currentRun?.id ?? null,
      latestResumeImportRunStatus: currentRun?.status ?? null,
    });
  }

  async function persistSearchPreferences(
    searchPreferences: JobSearchPreferences,
    ownsAiBehaviorFields: boolean,
  ): Promise<void> {
    const [profile, setupState, current] = await Promise.all([
      repository.getProfile(),
      repository.getProfileSetupState(),
      repository.getSearchPreferences().then(normalizeSearchPreferences),
    ]);
    const parsed = normalizeSearchPreferences(
      JobSearchPreferencesSchema.parse(searchPreferences),
    );
    // The resume level and the saved search selectivity are written by their
    // own commands (the resume-level picker in Profile › Preferences, and
    // `updateAiBehavior`), not by the preferences form. A form save keeps the
    // stored values, so an older form copy never writes them over a newer one.
    const next = ownsAiBehaviorFields
      ? parsed
      : {
          ...parsed,
          tailoringMode: current.tailoringMode,
          searchSelectivity: current.searchSelectivity,
        };
    await repository.saveSearchPreferences(next);
    await landSetupState(profile, next, setupState);
  }

  async function saveProfileAndPreferences(
    profile: CandidateProfile,
    searchPreferences: JobSearchPreferences | null,
  ): Promise<void> {
    const [currentProfile, currentPreferences, setupState] = await Promise.all([
      repository.getProfile(),
      repository.getSearchPreferences().then(normalizeSearchPreferences),
      repository.getProfileSetupState(),
    ]);
    const nextProfile = normalizeProfileBeforeSave(
      currentProfile,
      CandidateProfileSchema.parse(profile),
    );
    const nextPreferences = searchPreferences
      ? {
          ...normalizeSearchPreferences(
            JobSearchPreferencesSchema.parse(searchPreferences),
          ),
          tailoringMode: currentPreferences.tailoringMode,
          searchSelectivity: currentPreferences.searchSelectivity,
        }
      : currentPreferences;
    const nextSetupState = resolvePendingReviewItemsAfterExplicitSave({
      currentProfile,
      currentSearchPreferences: currentPreferences,
      nextProfile,
      nextSearchPreferences: nextPreferences,
      profileSetupState: setupState,
      now: new Date().toISOString(),
    });
    if (searchPreferences)
      await repository.saveProfileAndSearchPreferences(
        nextProfile,
        nextPreferences,
      );
    else await repository.saveProfile(nextProfile);
    await landSetupState(nextProfile, nextPreferences, nextSetupState);
  }

  const methods = {
    async saveProfileSetupState(
      this: void,
      state: ProfileSetupState,
    ): Promise<void> {
      const [profile, searchPreferences] = await Promise.all([
        repository.getProfile(),
        repository.getSearchPreferences(),
      ]);
      await landSetupState(
        profile,
        normalizeSearchPreferences(searchPreferences),
        ProfileSetupStateSchema.parse(state),
      );
    },

    saveProfile: (profile: CandidateProfile) =>
      saveProfileAndPreferences(profile, null),
    saveProfileAndSearchPreferences: (
      profile: CandidateProfile,
      searchPreferences: JobSearchPreferences,
    ) => saveProfileAndPreferences(profile, searchPreferences),
    saveSearchPreferences: (searchPreferences: JobSearchPreferences) =>
      persistSearchPreferences(searchPreferences, false),
  };
  return { methods, persistSearchPreferences };
}
