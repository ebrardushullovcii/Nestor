import type { Tab, useShortlistTab } from "./use-shortlist-tab";
import type { ShortlistStatus, ShortlistedRow } from "@nestor/contracts";
import type {
  ShortlistBusyAction,
  ShortlistApplyScope,
  ShortlistApplyOptions,
} from "./shortlist-screen-model";
import { useId } from "react";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { modShortcut } from "../lists";

interface ShortlistHeaderActionInput {
  tab: Tab;
  list: ReturnType<typeof useShortlistTab>["list"];
  selectedCount: number;
  showsOnlyReadyJob: boolean;
  shortlistStatus: ShortlistStatus | undefined;
  bulkReadyTotal: number;
  allApplying: boolean;
  needsApprovalTotal: number;
  sendsAutomatically: boolean;
  applyHint: string;
  applyLabel: string;
  busy: ShortlistBusyAction;
  counting: boolean;
  apply: (
    scope?: ShortlistApplyScope,
    options?: ShortlistApplyOptions,
  ) => Promise<void>;
  singleReadyJob: ShortlistedRow | undefined;
  hasUnblockedSubset: boolean;
}

export function useShortlistHeaderAction({
  tab,
  list,
  selectedCount,
  showsOnlyReadyJob,
  shortlistStatus,
  bulkReadyTotal,
  allApplying,
  needsApprovalTotal,
  sendsAutomatically,
  applyHint,
  applyLabel,
  busy,
  counting,
  apply,
  singleReadyJob,
  hasUnblockedSubset,
}: ShortlistHeaderActionInput) {
  const pageDescriptionId = useId();
  const pageDescription =
    tab === "shortlisted"
      ? "Apply directly or review your resume first. Aggressive resumes require your approval before applying."
      : "Approved resumes. Apply takes them from here.";
  const pageActions =
    list.total > 0 &&
    selectedCount === 0 &&
    !showsOnlyReadyJob &&
    (!shortlistStatus || bulkReadyTotal > 0 || allApplying) ? (
      <>
        {/* One bulk Apply in the header: Shortlisted has no pages, so the
            old "Apply to this page (N)" named a page the person never saw
            (it meant the rows loaded so far). */}
        {bulkReadyTotal === 0 && !allApplying ? (
          // Nothing to press: a status, never a disabled button (K, C4).
          <HintTip
            content={
              needsApprovalTotal > 0
                ? `Review each draft and press A to approve, or ${modShortcut("Enter")} to approve and ${sendsAutomatically ? "apply" : "fill"}`
                : applyHint
            }
          >
            <span
              className="inline-flex h-8 max-w-64 items-center text-(length:--text-small) text-foreground-soft"
              data-shortlisted-apply-status
              tabIndex={0}
            >
              <span className="truncate">{applyLabel}</span>
            </span>
          </HintTip>
        ) : (
          <HintTip content={applyHint}>
            <Button
              disabled={
                busy !== null ||
                list.loading ||
                counting ||
                allApplying ||
                bulkReadyTotal === 0
              }
              onClick={() =>
                void apply(
                  "all",
                  singleReadyJob
                    ? { namedJobId: singleReadyJob.id }
                    : hasUnblockedSubset
                      ? { skipEmployersWithOpenNeedsYou: true }
                      : {},
                )
              }
              pending={busy === "apply"}
              size="toolbar"
              // In To review, the open job's own Approve & apply is the pane's
              // one filled action (C4); applying to every ready job stays an
              // outline choice there, never the loudest button on the screen.
              variant={
                bulkReadyTotal === 0 || allApplying || tab === "shortlisted"
                  ? "outline"
                  : "primary"
              }
            >
              <span className="max-w-64 truncate">{applyLabel}</span>
            </Button>
          </HintTip>
        )}
      </>
    ) : null;

  return { pageDescriptionId, pageDescription, pageActions };
}
