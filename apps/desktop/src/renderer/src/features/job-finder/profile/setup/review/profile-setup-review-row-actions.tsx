import type { ResumeImportFieldCandidateSummary } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { getReviewItemRecordCardId } from "./profile-setup-review-scroll-targets";
import {
  canClearReviewItem,
  canConfirmReviewItem,
  getReviewItemEditActionLabel,
  isFinishBlockingReviewItem,
  isProfileSetupMissingFieldReviewItem,
  isUnsavedRecordSuggestion,
} from "../profile-setup-screen-helpers";
import type { ProfileSetupReviewItemDisplay } from "../profile-setup-screen-helpers";
import type {
  SetupReviewQueueActions,
  SetupReviewRowCopy,
} from "./profile-setup-review-queue-types";

export function ProfileSetupReviewRowActions({
  item,
  copy,
  linkedCandidate,
  savedValue,
  queue,
}: {
  item: ProfileSetupReviewItemDisplay;
  copy: SetupReviewRowCopy;
  linkedCandidate: ResumeImportFieldCandidateSummary | null;
  savedValue: string | null | undefined;
  queue: SetupReviewQueueActions;
}) {
  const { props, applyReviewAction, isReviewActionPending } = queue;
  const isRowReviewActionPending = isReviewActionPending(item.id);
  const editActionLabel = getReviewItemEditActionLabel(item, props.profile);
  return item.status === "pending" ? (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <Button
        aria-controls={
          isUnsavedRecordSuggestion(item, props.profile)
            ? undefined
            : (getReviewItemRecordCardId(item) ?? undefined)
        }
        aria-label={`${editActionLabel} ${copy.label}`}
        disabled={Boolean(props.actionsDisabledReason)}
        onClick={() => props.onEditReviewItem(item)}
        size="sm"
        type="button"
        variant="soft"
      >
        {editActionLabel}
      </Button>
      {canConfirmReviewItem(item) ? (
        <Button
          disabled={
            Boolean(props.actionsDisabledReason) ||
            props.isReviewItemPending(item.id) ||
            (linkedCandidate?.conflictChoices?.length ?? 0) >= 2
          }
          pending={isRowReviewActionPending}
          onClick={() => applyReviewAction(item.id, "confirm")}
          size="sm"
          type="button"
          variant="soft"
        >
          Confirm
        </Button>
      ) : null}
      {/* A field that was never set has nothing to clear;
                            offering "Clear current value" there reads as a
                            third mystery button. */}
      {savedValue &&
      canClearReviewItem(item, props.profile) &&
      !isProfileSetupMissingFieldReviewItem(item) ? (
        <Button
          disabled={
            Boolean(props.actionsDisabledReason) ||
            props.isReviewItemPending(item.id)
          }
          pending={isRowReviewActionPending}
          onClick={() => applyReviewAction(item.id, "clear_value")}
          size="sm"
          type="button"
          variant="ghost"
        >
          Clear current value
        </Button>
      ) : null}
      {!(
        isFinishBlockingReviewItem(item) &&
        isProfileSetupMissingFieldReviewItem(item)
      ) ? (
        <Button
          disabled={
            Boolean(props.actionsDisabledReason) ||
            props.isReviewItemPending(item.id)
          }
          pending={isRowReviewActionPending}
          // The quiet way out sits at the row's far end,
          // on the same line or wrapped, never as a stray
          // button under the first one.
          className="ml-auto"
          onClick={() => applyReviewAction(item.id, "dismiss")}
          size="sm"
          type="button"
          variant="ghost"
        >
          Dismiss for now
        </Button>
      ) : null}
    </div>
  ) : null;
}
