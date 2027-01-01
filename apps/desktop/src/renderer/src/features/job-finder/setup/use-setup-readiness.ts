import { useSitePage } from "../job-sites/details/use-site-page";

import { useMemo } from "react";

import {
  evaluateProfileSetupReadiness,
  type ProfileSetupStep,
} from "@nestor/contracts";

import {
  buildProfileSetupReadinessPresentation,
  getProfileSetupReadinessBlockerLabel,
  getProfileSetupReadinessBlockerStep,
  getProfileSetupReviewItemCopy,
  isFinishBlockingReviewItem,
  isReadinessCoveredSetupReviewItem,
  isProfileSetupMissingFieldReviewItem,
} from "../profile/setup/profile-setup-screen-helpers";

import { formatProfileSetupStepLabel } from "../profile/setup/profile-setup-steps";

import type { useSetupStepActions } from "./drafts/use-setup-step-actions";
export function useSetupReadiness(
  {
    draftProfile,
    draftSearchPreferences,
    draftAwareReviewItems,
  }: ReturnType<typeof useSetupStepActions>["draft"],
  currentStep: ProfileSetupStep,
) {
  // Canonical readiness derivation: every visible setup count reads this one
  // presentation model, so the summary card and sticky footer cannot diverge
  // when a canonical blocker and a pending review item coexist.
  const sites = useSitePage({ limit: 1 });
  const { enabledTotal: enabledSites, loaded: sitesLoaded } = sites;
  const pathReadiness = useMemo(
    () =>
      evaluateProfileSetupReadiness(
        draftProfile,
        draftSearchPreferences,
        enabledSites,
      ),
    [draftProfile, draftSearchPreferences, enabledSites],
  );
  const readinessPresentation = useMemo(
    () =>
      buildProfileSetupReadinessPresentation({
        readiness: pathReadiness,
        reviewItems: draftAwareReviewItems,
      }),
    [draftAwareReviewItems, pathReadiness],
  );
  const canFinishSetup =
    sitesLoaded && readinessPresentation.remainingBlockerCount === 0;
  // Named, not counted: the stepper chips already carry the per-step review
  // counts, so the footer states what is missing in words, and says which
  // step to open when it is not the one on screen.
  const remainingBlockerLabels = useMemo(() => {
    const whereToGo = (step: ProfileSetupStep) =>
      step === currentStep
        ? ""
        : ` (${formatProfileSetupStepLabel(step)} step)`;
    return [
      ...readinessPresentation.blockers
        .filter((blocker) => sitesLoaded || blocker.id !== "discovery_source")
        .map(
          (blocker) =>
            `${getProfileSetupReadinessBlockerLabel(blocker.id)}${whereToGo(
              getProfileSetupReadinessBlockerStep(blocker.id),
            )}`,
        ),
      ...draftAwareReviewItems
        .filter(
          (item) =>
            isFinishBlockingReviewItem(item) &&
            !isReadinessCoveredSetupReviewItem(item),
        )
        .map((item) => {
          const label = getProfileSetupReviewItemCopy(item).label;
          const verb = isProfileSetupMissingFieldReviewItem(item)
            ? "Fill in"
            : "Confirm";
          return `${verb} ${label.charAt(0).toLowerCase()}${label.slice(1)}${whereToGo(item.step)}`;
        }),
    ];
  }, [draftAwareReviewItems, currentStep, readinessPresentation, sitesLoaded]);

  return {
    sites,
    sitesLoaded,
    pathReadiness,
    canFinishSetup,
    remainingBlockerLabels,
  };
}
