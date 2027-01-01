import { useState } from "react";
import {
  normalizeProfileSetupStep,
  profileSetupVisibleStepValues,
  type ProfileSetupState,
} from "@nestor/contracts";

import {
  buildProfileSetupReadinessPresentation,
  isFinishBlockingReviewItem,
  isReadinessCoveredSetupReviewItem,
} from "./profile-setup-screen-helpers";
import type { PageStatusItem } from "../../shared/layout/page-status-line";

const PROFILE_SETUP_REMINDER_DISMISSED_KEY =
  "nestor.profile-setup-reminder-dismissed-v1";

// Mirrors the friendly step language used on Home so the reminder never
// exposes raw setup step identifiers.
const PROFILE_SETUP_STEP_LABELS: Record<
  ProfileSetupState["currentStep"],
  string
> = {
  import: "resume import",
  essentials: "your basics",
  background: "your work history",
  targeting: "your job targets",
  extras: "the optional extras",
  // Retired step ids kept so a legacy stored value still reads as English.
  narrative: "the optional extras",
  answers: "the optional extras",
  ready_check: "your job targets",
};

function readReminderDismissed(): boolean {
  try {
    return (
      window.sessionStorage.getItem(PROFILE_SETUP_REMINDER_DISMISSED_KEY) ===
      "1"
    );
  } catch {
    return false;
  }
}

/**
 * Unfinished guided setup is a condition owned by another screen, so it is
 * an item on Profile's header status line with one Continue button, not a
 * card above the tabs (ADR 0044). Hiding it lasts for the rest of the
 * session, as "Not now" did.
 */
export function useProfileSetupStatusItem(
  props: {
    currentStep: ProfileSetupState["currentStep"];
    enabled: boolean;
    isResumePending: boolean;
    onResume: (step: ProfileSetupState["currentStep"]) => void;
  } & Parameters<typeof buildProfileSetupReadinessPresentation>[0],
): PageStatusItem | null {
  const [isDismissed, setIsDismissed] = useState(readReminderDismissed);

  if (!props.enabled || isDismissed) {
    return null;
  }

  const { blockers, remainingBlockerCount: count } =
    buildProfileSetupReadinessPresentation(props);
  const steps = new Set([
    ...blockers.map(({ step }) => normalizeProfileSetupStep(step)),
    ...props.reviewItems.flatMap((item) =>
      item.step &&
      isFinishBlockingReviewItem(item) &&
      !isReadinessCoveredSetupReviewItem(item)
        ? [normalizeProfileSetupStep(item.step)]
        : [],
    ),
  ]);
  const resumeStep =
    profileSetupVisibleStepValues.find((step) => steps.has(step)) ??
    normalizeProfileSetupStep(props.currentStep);
  const step = PROFILE_SETUP_STEP_LABELS[resumeStep];
  return {
    id: "profile-setup",
    tone: "info",
    text:
      count > 0
        ? `Guided setup has ${count} required item${count === 1 ? "" : "s"} left. Continue from ${step}.`
        : `Everything required is in. Resume at ${step} to finish setup.`,
    action: {
      kind: "button",
      label: "Resume guided setup",
      onClick: () => props.onResume(resumeStep),
      pending: props.isResumePending,
    },
    onHide: () => {
      setIsDismissed(true);
      try {
        window.sessionStorage.setItem(
          PROFILE_SETUP_REMINDER_DISMISSED_KEY,
          "1",
        );
      } catch {
        // The in-memory dismissal still applies when storage is unavailable.
      }
    },
  };
}
