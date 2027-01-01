import type { ProfileSetupScreenProps } from "../profile-setup-props";
import type {
  CandidateProfile,
  JobSearchPreferences,
  ProfileSetupStep,
  ResumeApplicationMode,
} from "@nestor/contracts";
import type { useToast } from "@renderer/components/ui/toast";
import { describeFailure } from "../../shared/notices/describe-failure";

import { requestFirstSearch } from "../../shared/navigation/first-search";

import { profileEdits } from "../../profile/editing/drafts/profile-edits";
import {
  hasProfileEdits,
  nextSetupState,
  setupStepDestination,
  type SetupStepOptions,
} from "../../profile/setup/guided-setup";

import type { useStoredProfile } from "../../profile/workspace/use-stored-profile";
import type { useStoredSettings } from "../../shared/use-stored-settings";
import type { useProfileWorkflow } from "../../profile/workspace/use-profile-workflow";

import type { ProfileSetupState } from "@nestor/contracts";

type StoredSetupSaveContext = {
  store: ReturnType<typeof useStoredProfile>;
  settings: ReturnType<typeof useStoredSettings>;
  workflow: ReturnType<typeof useProfileWorkflow>;
  profile: CandidateProfile;
  records: NonNullable<ReturnType<typeof useStoredProfile>["records"]>;
  overview: NonNullable<ReturnType<typeof useStoredProfile>["overview"]>;
  goals: JobSearchPreferences;
  effectiveSetupState: ProfileSetupState;
  pathname: string;
  setSaving: (saving: boolean) => void;
  setRefused: (refused: "profile" | "settings" | "setup" | null) => void;
  setSiteReadError: (error: string | null) => void;
  setLocalStep: (step: ProfileSetupStep | null) => void;
  setDestination: (destination: string | null) => void;
  showToast: ReturnType<typeof useToast>["showToast"];
};

async function saveStoredSetupStep(
  context: StoredSetupSaveContext,
  {
    nextProfile,
    nextGoals,
    nextStep,
    options = {},
  }: {
    nextProfile: CandidateProfile;
    nextGoals: JobSearchPreferences;
    nextStep: ProfileSetupStep;
    options?: SetupStepOptions & {
      resumeApplicationMode?: ResumeApplicationMode;
      baseline?: { profile: CandidateProfile; goals: JobSearchPreferences };
    };
  },
): Promise<boolean> {
  const {
    store,
    settings,
    workflow,
    profile,
    records,
    overview,
    goals,
    effectiveSetupState,
    pathname,
    setSaving,
    setRefused,
    setSiteReadError,
    setLocalStep,
    setDestination,
    showToast,
  } = context;
  const startedOnSetup = pathname === "/job-finder/profile/setup";
  // Check the edits against what the draft was built on. After a held-back
  // background change that is older than the store's newest values, and
  // saving against those would overwrite the change.
  const baseline = options.baseline ?? { profile: profile, goals };
  setSaving(true);
  setRefused(null);
  setSiteReadError(null);
  try {
    const edits = profileEdits({
      overview,
      records: records,
      goals,
      beforeProfile: baseline.profile,
      beforeGoals: baseline.goals,
      nextProfile,
      nextGoals,
    });
    if (hasProfileEdits(edits) && !(await store.save(edits))) {
      setRefused("profile");
      return false;
    }
    if (
      options.resumeApplicationMode &&
      options.resumeApplicationMode !==
        settings.settings?.resumeApplicationMode &&
      !(await settings.updateApplicationDefaults({
        resumeApplicationMode: options.resumeApplicationMode,
      }))
    ) {
      setRefused("settings");
      return false;
    }
    let enabledSites = 0;
    if (options.finishSetup) {
      try {
        const sites = await window.nestor.jobs.run("list_sites", {
          limit: 1,
        });
        enabledSites = sites.enabledTotal;
      } catch (error) {
        setSiteReadError(
          describeFailure(error, {
            action: "check your job sites",
            unknownSentence: "Try finishing setup again.",
          }).userMessage,
        );
        return false;
      }
    }
    const state = nextSetupState({
      current: effectiveSetupState,
      profile: nextProfile,
      goals: nextGoals,
      enabledSites,
      nextStep,
      options,
      now: new Date().toISOString(),
    });
    const saved = await workflow.saveSetupState(state);
    if (!saved) {
      setRefused("setup");
      return false;
    }
    setLocalStep(null);
    const savedState = saved.state.profileSetupState;
    // The footer's save state is the one answer to "is this saved": a
    // plain "Saved." toast used to outlive it and sit beside "Unsaved
    // setup changes." on the next step. A toast stays only where it says
    // something the footer cannot (a message, or leaving for Profile).
    if (
      !options.leaving &&
      savedState.status !== "completed" &&
      (options.message || options.openProfile)
    )
      showToast({
        title: options.message ?? "Saved. Opening the full Profile editor.",
        tone: "success",
      });
    if (savedState.status === "completed") requestFirstSearch();
    // From the leave dialog the person is already going elsewhere.
    if (!options.leaving)
      setDestination(
        setupStepDestination({ state: savedState, options, startedOnSetup }),
      );
    return true;
  } finally {
    setSaving(false);
  }
}

export function bindStoredSetupStepSave(
  context: StoredSetupSaveContext,
): ProfileSetupScreenProps["onSaveSetupStep"] {
  return (nextProfile, nextGoals, nextStep, options) =>
    saveStoredSetupStep(context, {
      nextProfile,
      nextGoals,
      nextStep,
      ...(options ? { options } : {}),
    });
}
