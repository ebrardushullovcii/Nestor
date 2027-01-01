import { useLayoutEffect, useRef, useState } from "react";
import type { ProfileSetupStep } from "@nestor/contracts";

import { getJobFinderScrollBehavior } from "../../shared/navigation/job-finder-scroll-behavior";
import {
  focusProfileRecord,
  openProfileDisclosures,
} from "../../profile/background/records/profile-record-focus";
import {
  getReviewItemRecordCardId,
  getReviewItemScrollTargetId,
} from "../../profile/setup/review/profile-setup-review-scroll-targets";
import { type ProfileSetupReviewItemDisplay } from "../../profile/setup/profile-setup-screen-helpers";

export function useSetupReviewFocus(
  currentStep: ProfileSetupStep,
  goToStep: (step: ProfileSetupStep) => void,
) {
  const [focusedReviewItemId, setFocusedReviewItemId] = useState<string | null>(
    null,
  );
  const [focusedReviewRequestKey, setFocusedReviewRequestKey] = useState(0);

  // Each click owns one reveal. Editing a field rebuilds the review queue,
  // which must never pull focus back from the next field the person chose.
  const pendingEdit = useRef<ProfileSetupReviewItemDisplay | null>(null);
  useLayoutEffect(() => {
    const item = pendingEdit.current;
    if (!item || item.step !== currentStep) return;
    pendingEdit.current = null;

    const fieldId = getReviewItemScrollTargetId(item);
    const cardId = getReviewItemRecordCardId(item);
    const card = cardId && document.getElementById(cardId);
    if (card instanceof HTMLDetailsElement) {
      // A long animated jump from the queue leaves keyboard focus offscreen
      // while the editor is already accepting input.
      return focusProfileRecord(card, fieldId, "instant");
    }

    const target =
      (fieldId ? document.getElementById(fieldId) : null) ??
      (item.target.domain === "experience"
        ? document.getElementById("profile-setup-experience")
        : null);
    if (!target) return;
    openProfileDisclosures(target);
    const control = target.matches("input, textarea, select, button")
      ? target
      : target.querySelector<HTMLElement>(
          'input, textarea, select, button, [tabindex]:not([tabindex="-1"])',
        );
    control?.focus({ preventScroll: true });
    (control ?? target).scrollIntoView?.({
      behavior: getJobFinderScrollBehavior(),
      block: "center",
    });
  }, [focusedReviewRequestKey, currentStep]);

  function handleEditReviewItem(item: ProfileSetupReviewItemDisplay) {
    pendingEdit.current = item;
    setFocusedReviewItemId(item.id);
    setFocusedReviewRequestKey((current) => current + 1);

    if (item.step !== currentStep) {
      goToStep(item.step);
    }
  }

  return { focusedReviewItemId, focusedReviewRequestKey, handleEditReviewItem };
}
