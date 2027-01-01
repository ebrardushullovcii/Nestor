import {
  normalizeProfileSetupStep,
  getProfileSetupReadinessBlockers,
} from "@nestor/contracts";
import type {
  ProfileSetupReadinessBlockerId,
  ProfileSetupReadiness,
  ProfileSetupState,
  ProfileSetupStep,
} from "@nestor/contracts";
import { profileSetupStepDefinitions } from "./profile-setup-steps";
import type { ProfileSetupFinishGateReviewItem } from "./review/profile-setup-review-status";
import { isFinishBlockingReviewItem } from "./review/profile-setup-review-status";

type ProfileSetupReadinessPresentation = {
  blockers: ReturnType<typeof getProfileSetupReadinessBlockers>;
  blockingPendingReviewItemCount: number;
  remainingBlockerCount: number;
};

const PROFILE_SETUP_READINESS_BLOCKER_LABELS: Record<
  ProfileSetupReadinessBlockerId,
  string
> = {
  background: "Add work history",
  discovery_source: "Add a job site",
  // Any one work or location answer satisfies this gate, so the label must
  // not promise that a location was saved.
  eligibility_preferences: "Answer one work or location detail",
  identity_contact: "Add your name and an email or phone",
  work_mode_preference:
    "Pick where you want to work (remote, hybrid, onsite, or flexible)",
  work_eligibility_answers:
    "Say where you can work and whether you need visa sponsorship",
};

export function getProfileSetupReadinessBlockerLabel(
  blockerId: ProfileSetupReadinessBlockerId,
): string {
  return PROFILE_SETUP_READINESS_BLOCKER_LABELS[blockerId];
}

/** The step whose editor fills each blocker, so the footer can say where to go. */
const PROFILE_SETUP_READINESS_BLOCKER_STEPS: Record<
  ProfileSetupReadinessBlockerId,
  ProfileSetupStep
> = {
  background: "background",
  discovery_source: "targeting",
  eligibility_preferences: "targeting",
  identity_contact: "essentials",
  work_mode_preference: "targeting",
  work_eligibility_answers: "targeting",
};

export function getProfileSetupReadinessBlockerStep(
  blockerId: ProfileSetupReadinessBlockerId,
): ProfileSetupStep {
  return PROFILE_SETUP_READINESS_BLOCKER_STEPS[blockerId];
}

/**
 * Shared presentation model for every visible setup readiness count. The
 * canonical blocker list covers path readiness; only pending blocking review
 * items add review work. Edited or optional review items must not inflate the
 * count shown in the summary or sticky finish action.
 */
export function isReadinessCoveredSetupReviewItem(
  item: ProfileSetupFinishGateReviewItem,
): boolean {
  if (
    item.target?.recordId !== null ||
    item.proposedValue !== null ||
    item.sourceCandidateId !== null ||
    item.sourceRunId !== null ||
    item.sourceSnippet !== null
  ) {
    return false;
  }
  const { domain, key } = item.target;
  return (
    (domain === "identity" &&
      ["firstName", "lastName", "contactPath"].includes(key)) ||
    (domain === "work_eligibility" &&
      ["authorizedWorkCountries", "requiresVisaSponsorship"].includes(key))
  );
}

export function buildProfileSetupReadinessPresentation(input: {
  readiness: Pick<
    ProfileSetupReadiness,
    | "hasCoreIdentity"
    | "hasContactPath"
    | "hasMeaningfulBackground"
    | "hasEligibilityPreferences"
    | "hasWorkModePreference"
    | "hasDiscoverySource"
    | "hasWorkEligibilityAnswers"
  >;
  reviewItems: readonly ProfileSetupFinishGateReviewItem[];
}): ProfileSetupReadinessPresentation {
  const blockers = getProfileSetupReadinessBlockers(input.readiness);
  // Only finish-gating items count toward the remaining total; recommended
  // imported suggestions are reported separately so they can never disable
  // the Finish action.
  const blockingPendingReviewItemCount = input.reviewItems.filter((item) => {
    // Saved screener answers also satisfy ADR 0029, even if an older
    // missing-field review item still points at the structured country list.
    if (
      input.readiness.hasWorkEligibilityAnswers &&
      item.severity !== "critical" &&
      item.target?.domain === "work_eligibility" &&
      item.sourceCandidateId === null
    ) {
      return false;
    }
    // Missing basics are already listed once as readiness blockers.
    return (
      isFinishBlockingReviewItem(item) &&
      !isReadinessCoveredSetupReviewItem(item)
    );
  }).length;

  return {
    blockers,
    blockingPendingReviewItemCount,
    remainingBlockerCount: blockers.length + blockingPendingReviewItemCount,
  };
}

/**
 * Narrow slice of the canonical setup readiness evaluation that the setup
 * path rows use as per-step completion evidence. The full
 * `evaluateProfileSetupReadiness` output satisfies it structurally, so
 * callers can pass that result without reshaping anything.
 */
export type ProfileSetupPathStepReadiness = Pick<
  ProfileSetupReadiness,
  | "hasContactPath"
  | "hasCoreIdentity"
  | "hasDiscoverySource"
  | "hasEligibilityPreferences"
  | "hasMeaningfulBackground"
  | "hasNarrative"
  | "hasWorkEligibilityAnswers"
  | "hasWorkModePreference"
>;

/**
 * Per-step domain evidence for the setup path rows, mapped to the same
 * canonical signals the ready check and derived setup state already use.
 * Import keeps its dedicated imported-asset guard and the ready check row is
 * complete only when setup itself finished.
 */
function hasProfileSetupPathStepEvidence(input: {
  hasImportedResume: boolean;
  readiness: ProfileSetupPathStepReadiness | null;
  setupCompleted: boolean;
  stepId: ProfileSetupStep;
}): boolean {
  if (input.stepId === "import") {
    return input.hasImportedResume;
  }

  // Callers without draft evidence keep the legacy chronology-only rule
  // instead of guessing at domain completeness.
  if (input.readiness === null) {
    return true;
  }

  switch (input.stepId) {
    case "essentials":
      return input.readiness.hasCoreIdentity && input.readiness.hasContactPath;
    case "background":
      return input.readiness.hasMeaningfulBackground;
    case "targeting":
      return (
        input.readiness.hasWorkEligibilityAnswers &&
        input.readiness.hasDiscoverySource
      );
    // Extras stays optional by product semantics: real content earns a
    // Complete claim, while an empty optional step simply earns no claim
    // instead of becoming a new obligation.
    case "extras":
      return input.readiness.hasNarrative;
    default:
      return input.setupCompleted;
  }
}

/**
 * Shared completion rule for the setup path rows so no row can present
 * chronology alone as completion. Reaching a step (or finishing setup) only
 * makes it eligible; each row must additionally prove its own domain content
 * through the shared canonical readiness evaluation, so blitz-clicking
 * through untouched steps can never mint false Complete badges. Blocking
 * review items always hold their row open regardless of evidence.
 */
export function isProfileSetupPathStepComplete(input: {
  currentStep: ProfileSetupStep;
  hasImportedResume: boolean;
  pendingBlockingReviewCount: number;
  readiness: ProfileSetupPathStepReadiness | null;
  setupStatus: ProfileSetupState["status"];
  stepId: ProfileSetupStep;
}): boolean {
  if (input.pendingBlockingReviewCount > 0) {
    return false;
  }

  const setupCompleted = input.setupStatus === "completed";
  // A stored step id can still be a retired one; compare visible steps only.
  const currentStep = normalizeProfileSetupStep(input.currentStep);
  const stepId = normalizeProfileSetupStep(input.stepId);
  const chronologicallyReached =
    setupCompleted ||
    profileSetupStepDefinitions.findIndex((entry) => entry.id === currentStep) >
      profileSetupStepDefinitions.findIndex((entry) => entry.id === stepId);

  return (
    chronologicallyReached &&
    hasProfileSetupPathStepEvidence({
      hasImportedResume: input.hasImportedResume,
      readiness: input.readiness,
      setupCompleted,
      stepId,
    })
  );
}

/**
 * True while the footer still names something this step must hold before
 * setup can finish (a job site, where you can work). Saving the step once
 * does not settle it: the stepper used to tick Job targets the moment it
 * was saved while the footer still listed both as needed there.
 */
export function hasProfileSetupStepReadinessBlocker(
  readiness: ProfileSetupPathStepReadiness | null | undefined,
  stepId: ProfileSetupStep,
): boolean {
  if (!readiness) return false;
  const step = normalizeProfileSetupStep(stepId);
  return getProfileSetupReadinessBlockers(readiness).some(
    (blocker) => blocker.step === step,
  );
}
