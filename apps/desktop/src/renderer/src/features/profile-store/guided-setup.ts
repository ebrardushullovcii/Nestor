import type { NavigateFunction } from "react-router-dom";
import {
  evaluateProfileSetupReadiness,
  type CandidateProfile,
  type JobSearchPreferences,
  type ProfileEditBatch,
  type ProfileSetupState,
  type ProfileSetupStep,
} from "@nestor/contracts";
import { buildProfileSetupReadinessPresentation } from "@renderer/features/job-finder/components/profile/setup/profile-setup-screen-helpers";
import { JOB_FINDER_ROUTE_PATHS } from "@renderer/features/job-finder/lib/job-finder-route-hrefs";
import type { ProfileWorkflow } from "./use-profile-workflow";

const SETUP_PATH = "/job-finder/profile/setup";

const NOT_STARTED: ProfileSetupState = {
  status: "not_started",
  currentStep: "import",
  completedAt: null,
  reviewItems: [],
  lastResumedAt: null,
};

export interface ResumeGuidedSetupOptions {
  importPending?: boolean;
}

/** Opens guided setup at `step`, or where the person left it. */
export async function resumeGuidedSetup(
  workflow: Pick<ProfileWorkflow, "state" | "saveSetupState">,
  navigate: NavigateFunction,
  pathname: string,
  step?: ProfileSetupStep,
  options?: ResumeGuidedSetupOptions,
): Promise<void> {
  const current = workflow.state?.profileSetupState ?? NOT_STARTED;
  const importActive =
    options?.importPending === true ||
    workflow.state?.resumeImportActive === true;
  const targetStep = step ?? current.currentStep;
  // Pure navigation once setup is already underway (or while a resume import
  // is running) must not write `save_setup_state`: persisting navigation bumps
  // `profile_revision`, mutating setup before a refused upload or racing a
  // replacement import's finalization.
  if (importActive || current.status !== "not_started") {
    if (pathname !== SETUP_PATH) {
      void navigate(
        SETUP_PATH,
        step ? { state: { initialStep: targetStep } } : undefined,
      );
    }
    return;
  }
  const saved = await workflow.saveSetupState({
    ...current,
    status: "in_progress",
    currentStep: targetStep,
    lastResumedAt: new Date().toISOString(),
  });
  // Navigating to the setup URL it is already on would remount the editor
  // and drop fields the setup forms keep between steps.
  if (saved && pathname !== SETUP_PATH) void navigate(SETUP_PATH);
}

/** Whether a batch changes anything; an empty commit is not sent. */
export function hasProfileEdits(batch: ProfileEditBatch): boolean {
  const changed = (value: object | undefined) =>
    value !== undefined && Object.keys(value).length > 0;
  return (
    changed(batch.profile?.fields) ||
    changed(batch.profile?.lists) ||
    changed(batch.goals?.fields) ||
    changed(batch.goals?.lists) ||
    batch.upsert.length > 0 ||
    batch.remove.length > 0 ||
    batch.workPermissions !== undefined ||
    batch.resumeIdentityChoice !== undefined
  );
}

export interface SetupStepOptions {
  finishSetup?: boolean;
  message?: string;
  openProfile?: boolean;
  /**
   * Pending review items the saved draft already edited or confirmed. They
   * are saved as resolved with the step, so an edited field never keeps its
   * own suggestion pending.
   */
  resolvedReviewItems?: readonly {
    id: string;
    status: "confirmed" | "edited";
  }[];
  stayOnCurrentStep?: boolean;
  /**
   * Saved from the leave dialog: the person is going elsewhere, so the
   * step's own destination and toast are skipped.
   */
  leaving?: boolean;
}

/**
 * The setup state after a step saved: review items the draft resolved, the
 * step reached, and completion only when nothing required still blocks it.
 */
export function nextSetupState(input: {
  current: ProfileSetupState;
  profile: CandidateProfile;
  goals: JobSearchPreferences;
  enabledSites: number;
  nextStep: ProfileSetupStep;
  options: SetupStepOptions;
  now: string;
}): ProfileSetupState {
  const { current, options, now } = input;
  const readiness = evaluateProfileSetupReadiness(
    input.profile,
    input.goals,
    input.enabledSites,
  );
  const resolvedById = new Map(
    (options.resolvedReviewItems ?? []).map((entry) => [
      entry.id,
      entry.status,
    ]),
  );
  const reviewItems = current.reviewItems.map((item) => {
    const status = resolvedById.get(item.id);
    return item.status === "pending" && status
      ? { ...item, status, resolvedAt: now }
      : item;
  });
  // Only required setup items and critical review items gate completion;
  // recommended suggestions stay optional. The same blockers the footer
  // reads, so Finish is never offered and then refused.
  const completed =
    options.finishSetup === true &&
    readiness.materiallyComplete &&
    buildProfileSetupReadinessPresentation({ readiness, reviewItems })
      .remainingBlockerCount === 0;
  return {
    ...current,
    reviewItems,
    reviewedSteps: [
      ...new Set([...(current.reviewedSteps ?? []), current.currentStep]),
    ],
    status: completed ? "completed" : "in_progress",
    currentStep: completed
      ? "targeting"
      : options.stayOnCurrentStep
        ? current.currentStep
        : input.nextStep,
    completedAt: completed ? (current.completedAt ?? now) : null,
    lastResumedAt: now,
  };
}

/**
 * After the step's state saved, Find jobs owns the first search. Other
 * steps stay in setup unless the person chose to open Profile.
 */
export function setupStepDestination(input: {
  state: ProfileSetupState;
  options: SetupStepOptions;
  startedOnSetup: boolean;
}): string | null {
  if (input.state.status === "completed")
    return JOB_FINDER_ROUTE_PATHS.discovery;
  if (input.options.openProfile && input.options.finishSetup !== true)
    return JOB_FINDER_ROUTE_PATHS.profile;
  return input.startedOnSetup ? null : SETUP_PATH;
}
