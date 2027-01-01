import { AlertCircle } from "lucide-react";
import type { ResumeImportFieldCandidateSummary } from "@nestor/contracts";
import { ProfileStatusText } from "../../workspace/profile-status-text";
import {
  formatReviewSeverity,
  formatReviewStatus,
  formatProfileSetupReviewValue,
  getProfileSetupReviewItemCopy,
  isFinishBlockingReviewItem,
  isProfileSetupMissingFieldReviewItem,
} from "../profile-setup-screen-helpers";
import type { ProfileSetupReviewItemDisplay } from "../profile-setup-screen-helpers";
import { ProfileSetupReviewConflict } from "./profile-setup-review-conflict";
import { ProfileSetupReviewRowActions } from "./profile-setup-review-row-actions";
import type {
  SetupReviewQueueActions,
  SetupReviewRowCopy,
} from "./profile-setup-review-queue-types";

export function ProfileSetupReviewRow({
  item,
  queue,
  candidateById,
  requiredCount,
}: {
  item: ProfileSetupReviewItemDisplay;
  queue: SetupReviewQueueActions;
  candidateById: ReadonlyMap<string, ResumeImportFieldCandidateSummary>;
  requiredCount: number;
}) {
  const { props } = queue;
  const itemCopy = getProfileSetupReviewItemCopy(item);
  const savedValue = props.getSavedValue?.(item);
  const linkedCandidate = item.sourceCandidateId
    ? (candidateById.get(item.sourceCandidateId) ?? null)
    : null;
  return (
    <div
      key={item.id}
      id={
        item.sourceCandidateId
          ? `profile-import-review-${item.sourceCandidateId}`
          : undefined
      }
      tabIndex={-1}
      className="min-w-0 border-t border-(--border-subtle) pt-3 pb-2"
    >
      <ProfileSetupReviewRowSummary item={item} copy={itemCopy} />
      <ProfileSetupReviewComparison
        item={item}
        savedValue={savedValue}
        sideBySide={Boolean(props.compact && requiredCount <= 1)}
      />
      <ProfileSetupReviewConflict
        item={item}
        candidate={linkedCandidate}
        queue={queue}
      />
      {item.sourceSnippet && !props.compact ? (
        <div className="mt-3 flex gap-2 rounded-(--radius-field) bg-(--surface-well) p-3 text-sm text-foreground-soft">
          <AlertCircle className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <p>{item.sourceSnippet}</p>
        </div>
      ) : null}
      <ProfileSetupReviewRowActions
        item={item}
        copy={itemCopy}
        linkedCandidate={linkedCandidate}
        savedValue={savedValue}
        queue={queue}
      />
      {item.status === "pending" && props.actionsDisabledReason ? (
        <p className="mt-2 text-(length:--text-tiny) text-muted-foreground">
          {props.actionsDisabledReason}
        </p>
      ) : null}
    </div>
  );
}

function ProfileSetupReviewRowSummary({
  item,
  copy: itemCopy,
}: {
  item: ProfileSetupReviewItemDisplay;
  copy: SetupReviewRowCopy;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm font-semibold text-foreground">
            {itemCopy.label}
          </p>
          {/* One status badge per item: severity only while
                              the item is still pending; a resolved item
                              shows its outcome and whether it is saved. */}
          {item.status === "pending" ? (
            <ProfileStatusText
              tone={
                item.severity === "critical"
                  ? "critical"
                  : item.severity === "recommended"
                    ? "warning"
                    : "neutral"
              }
            >
              {isFinishBlockingReviewItem(item) &&
              isProfileSetupMissingFieldReviewItem(item)
                ? "Required"
                : formatReviewSeverity(item.severity)}
            </ProfileStatusText>
          ) : (
            <ProfileStatusText
              tone={item.statusSource === "draft" ? "warning" : "neutral"}
            >
              {formatReviewStatus(item.status)}
              {item.statusSource === "draft" ? " · unsaved" : ""}
            </ProfileStatusText>
          )}
        </div>
        {item.status === "pending" ? (
          <p className="mt-2 text-sm leading-6 text-foreground-soft">
            {itemCopy.reason}
          </p>
        ) : null}
      </div>
    </div>
  );
}

function ProfileSetupReviewComparison({
  item,
  savedValue,
  sideBySide,
}: {
  item: ProfileSetupReviewItemDisplay;
  savedValue: string | null | undefined;
  sideBySide: boolean;
}) {
  return item.status === "pending" && (savedValue || item.proposedValue) ? (
    <div
      className={
        sideBySide && savedValue && item.proposedValue
          ? "mt-3 grid gap-2.5 sm:grid-cols-2"
          : "mt-3 grid gap-2.5"
      }
    >
      {savedValue ? (
        <div className="min-w-0 rounded-(--radius-field) bg-(--surface-well) p-3">
          <p className="text-(length:--text-tiny) text-muted-foreground">
            Currently saved
          </p>
          <p className="mt-1.5 text-sm text-foreground">{savedValue}</p>
        </div>
      ) : null}
      {item.proposedValue ? (
        <div className="min-w-0 rounded-(--radius-field) bg-(--surface-well) p-3">
          <p className="text-(length:--text-tiny) text-muted-foreground">
            Suggested value
          </p>
          <p className="mt-1.5 text-sm text-foreground">
            {formatProfileSetupReviewValue(item.proposedValue)}
          </p>
        </div>
      ) : null}
    </div>
  ) : null;
}
