import type { ResumeImportFieldCandidateSummary } from "@nestor/contracts";
import { ProfileStatusText } from "../../workspace/profile-status-text";
import { Button } from "@renderer/components/ui/button";
import {
  canConfirmReviewItem,
  formatProfileSetupReviewValue,
} from "../profile-setup-screen-helpers";
import type { ProfileSetupReviewItemDisplay } from "../profile-setup-screen-helpers";
import type { SetupReviewQueueActions } from "./profile-setup-review-queue-types";

function formatConfidence(confidence: number): string {
  return `${Math.round(confidence * 100)}% confidence`;
}

function getCandidateConflictLabel(
  candidate: ResumeImportFieldCandidateSummary | null,
): string | null {
  if (!candidate || (candidate.conflictChoices?.length ?? 0) < 2) {
    return null;
  }

  const sourceLabels = Array.from(
    new Set(
      (candidate.conflictChoices ?? []).map((choice) => choice.sourceLabel),
    ),
  );
  return sourceLabels.length > 0
    ? `Different values found in ${sourceLabels.join(" and ")}.`
    : "Different imported values need review.";
}

export function ProfileSetupReviewConflict({
  item,
  candidate,
  queue,
}: {
  item: ProfileSetupReviewItemDisplay;
  candidate: ResumeImportFieldCandidateSummary | null;
  queue: SetupReviewQueueActions;
}) {
  const { props, applyReviewAction, isReviewActionPending } = queue;
  const conflictLabel = getCandidateConflictLabel(candidate);
  return (candidate?.conflictChoices?.length ?? 0) >= 2 ? (
    <div className="mt-3 border-t border-(--border-subtle) pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-(length:--text-field-label) font-medium text-foreground">
          Import comparison
        </p>
        {conflictLabel ? (
          <ProfileStatusText tone="warning">Needs choice</ProfileStatusText>
        ) : null}
      </div>
      {conflictLabel ? (
        <p className="mt-2 text-sm leading-6 text-foreground-soft">
          {conflictLabel}
        </p>
      ) : null}
      <div className="mt-3 grid gap-2">
        {(candidate?.conflictChoices ?? []).map((choice) => (
          <div
            className="min-w-0 rounded-(--radius-field) bg-(--surface-well) p-3"
            key={choice.id}
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <ProfileStatusText
                  tone={choice.recommended ? "positive" : "neutral"}
                >
                  {choice.recommended ? "Recommended" : "Alternative"}
                </ProfileStatusText>
                <span className="text-xs font-medium text-muted-foreground">
                  {choice.sourceLabel}
                </span>
                <span className="text-xs text-muted-foreground">
                  {formatConfidence(choice.confidence)}
                </span>
              </div>
              {item.status === "pending" ? (
                <Button
                  disabled={
                    Boolean(props.actionsDisabledReason) ||
                    props.isReviewItemPending(item.id) ||
                    !canConfirmReviewItem(item)
                  }
                  pending={isReviewActionPending(item.id, "confirm", choice.id)}
                  onClick={() =>
                    applyReviewAction(item.id, "confirm", {
                      selectedConflictChoiceId: choice.id,
                    })
                  }
                  size="sm"
                  type="button"
                  variant={choice.recommended ? "soft" : "ghost"}
                >
                  Use {choice.sourceLabel}
                </Button>
              ) : null}
            </div>
            <p className="mt-2 text-sm text-foreground">
              {formatProfileSetupReviewValue(
                choice.valuePreview ?? choice.value,
              ) ?? "Review this imported value."}
            </p>
            {choice.evidenceText ? (
              <p className="mt-1 text-xs leading-5 text-foreground-soft">
                {choice.evidenceText}
              </p>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  ) : null;
}
