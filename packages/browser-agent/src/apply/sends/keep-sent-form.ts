import { trackedFrameOrigin } from "../employer-auxiliary-send";
import type { ApplyFormObservation } from "../types";
import type { ApplyRun } from "../run/apply-run";
import { fieldKeyFor } from "../form-state/field-keys";
import type { TrackedAttemptedAttachment } from "../attachments/tracked-attachment";
import type { ReviewFieldOwner } from "../tabs/review-form";
import type { AuxiliaryTabFormState } from "../tabs/tab-form";
import { isSameAuxiliaryApplicationRoute } from "../tabs/tab-upload-state";

/** Drop the answers and files that belong to another form than the one being sent. */
export function keepOnlySentForm(
  run: ApplyRun,
  input: {
    activeAuxiliaryTab:
      | {
          id: string;
          url: string;
          title: string;
          active: boolean;
          primary: boolean;
        }
      | undefined;
    includeInSendForm: (key: string) => boolean;
    trackedAuxTabState: AuxiliaryTabFormState | null;
    prePress: ApplyFormObservation;
    activeFieldOwners: Map<string, ReviewFieldOwner>;
    sendEffectiveOrigin: string | undefined;
    isPostVerificationSubmit: boolean;
    matchesExcludedSiblingControl: (key: string) => boolean;
    inSendingForm: (key: string) => boolean;
  },
) {
  const {
    activeAuxiliaryTab,
    includeInSendForm,
    trackedAuxTabState,
    prePress,
    activeFieldOwners,
    sendEffectiveOrigin,
    isPostVerificationSubmit,
    matchesExcludedSiblingControl,
    inSendingForm,
  } = input;
  if (!activeAuxiliaryTab) {
    for (const key of run.reviewFilled.keys())
      if (!includeInSendForm(key)) run.reviewFilled.delete(key);
  } else if (trackedAuxTabState) {
    for (const key of trackedAuxTabState.reviewFilled.keys())
      if (!includeInSendForm(key)) trackedAuxTabState.reviewFilled.delete(key);
  }
  // Earlier steps can accept a file without rendering its input on Review.
  const currentFileFields = new Set(
    prePress.controls
      .filter((control) => control.kind === "file")
      .map((control) => fieldKeyFor(run, prePress, control)),
  );
  const includeActiveAuxAttachment = (
    key: string,
    tracked: TrackedAttemptedAttachment,
  ): boolean => {
    const nativeKey = tracked.nativeFieldKey ?? key;
    const attachmentOrigin =
      activeFieldOwners.get(nativeKey)?.frameOrigin ??
      trackedFrameOrigin(tracked.frame) ??
      tracked.origin;
    if (
      sendEffectiveOrigin &&
      attachmentOrigin &&
      attachmentOrigin !== sendEffectiveOrigin
    ) {
      return false;
    }
    const retainedOffScreen =
      Boolean(sendEffectiveOrigin) &&
      attachmentOrigin === sendEffectiveOrigin &&
      (isPostVerificationSubmit ||
        (!currentFileFields.has(nativeKey) &&
          !matchesExcludedSiblingControl(nativeKey)));
    return retainedOffScreen || inSendingForm(nativeKey);
  };
  for (const key of run.reviewAttachments.keys()) {
    const tracked = run.attemptedAttachments.get(key);
    if (activeAuxiliaryTab) {
      if (tracked?.auxiliaryTabId !== activeAuxiliaryTab.id) {
        run.reviewAttachments.delete(key);
        continue;
      }
      if (!trackedAuxTabState) {
        if (
          (trackedFrameOrigin(tracked.frame) ?? tracked.origin) !==
          prePress.origin
        ) {
          run.reviewAttachments.delete(key);
        }
        continue;
      }
      if (!includeActiveAuxAttachment(key, tracked)) {
        run.reviewAttachments.delete(key);
      }
      continue;
    }
    if (tracked?.auxiliaryTabId !== undefined) {
      run.reviewAttachments.delete(key);
      continue;
    }
    const attachmentOrigin =
      run.fieldOwners.get(key)?.frameOrigin ??
      trackedFrameOrigin(tracked?.frame) ??
      tracked?.origin;
    if (
      sendEffectiveOrigin &&
      attachmentOrigin &&
      attachmentOrigin !== sendEffectiveOrigin
    ) {
      run.reviewAttachments.delete(key);
      continue;
    }
    const samePrimaryRoute =
      !tracked?.routeUrl && !tracked?.pageUrl
        ? true
        : !prePress.url
          ? true
          : isSameAuxiliaryApplicationRoute(
              tracked.routeUrl ?? tracked.pageUrl,
              prePress.url,
            );
    const retainedOffScreen =
      Boolean(sendEffectiveOrigin) &&
      attachmentOrigin === sendEffectiveOrigin &&
      samePrimaryRoute &&
      (isPostVerificationSubmit ||
        (!currentFileFields.has(key) && !matchesExcludedSiblingControl(key)));
    if (!retainedOffScreen && !inSendingForm(key))
      run.reviewAttachments.delete(key);
  }
  if (!activeAuxiliaryTab) {
    for (const key of run.observedFields)
      if (!includeInSendForm(key)) run.observedFields.delete(key);
  } else if (trackedAuxTabState) {
    for (const key of trackedAuxTabState.observedFields)
      if (!includeInSendForm(key))
        trackedAuxTabState.observedFields.delete(key);
  }
  return includeActiveAuxAttachment;
}
