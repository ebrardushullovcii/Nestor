import type { ResumeImportFieldCandidateSummary } from "@nestor/contracts";
import { Badge } from "@renderer/components/ui/badge";
import { Button } from "@renderer/components/ui/button";
import {
  canConfirmReviewItem,
  formatProfileSetupReviewValue,
} from "./profile-setup-screen-helpers";
import type { ProfileSetupReviewItemDisplay } from "./profile-setup-screen-helpers";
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
    <div className="mt-3 rounded-(--radius-field) border border-(--surface-panel-border) p-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-(length:--text-tiny) text-(--warning-text)">
          Import comparison
        </p>
        {conflictLabel ? <Badge variant="status">Needs choice</Badge> : null}
      </div>
      {conflictLabel ? (
        <p className="mt-2 text-sm leading-6 text-foreground-soft">
          {conflictLabel}
        </p>
      ) : null}
      <div className="mt-3 grid gap-2">
        {(candidate?.conflictChoices ?? []).map((choice) => (
          <div
            className="rounded-(--radius-field) border border-border/30 bg-background/70 p-3"
            key={choice.id}
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={choice.recommended ? "default" : "outline"}>
                  {choice.recommended ? "Recommended" : "Alternative"}
                </Badge>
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
                  variant={choice.recommended ? "primary" : "secondary"}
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
