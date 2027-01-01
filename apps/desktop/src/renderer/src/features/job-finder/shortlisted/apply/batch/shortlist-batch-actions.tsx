import type {
  ShortlistApproveOptions,
  ShortlistApplyScope,
  ShortlistApplyOptions,
} from "../../shortlist-screen-model";
import type { Tab } from "../../list/use-shortlist-tab";
import type { ShortlistBusyAction } from "../../shortlist-screen-model";
import { Button } from "@renderer/components/ui/button";
import { plural } from "../../../lists";
import { selectedApplyTitle } from "../../../shared/resume/resume-format";
import { ShortlistedBulkConfirmActions } from "./shortlisted-bulk-actions";

interface ShortlistBatchActionsProps {
  tab: Tab;
  notReadyToApprove: number;
  aggressiveSelected: number;
  selectedActionLabel: string;
  readySelected: number;
  selectedText: string;
  busy: ShortlistBusyAction;
  counting: boolean;
  applySelected: number;
  approve: (options?: ShortlistApproveOptions) => Promise<void>;
  apply: (
    scope?: ShortlistApplyScope,
    options?: ShortlistApplyOptions,
  ) => Promise<void>;
  selectedCount: number;
  selectedAction: string;
  rewritableSelected: number;
  rewriteSelected: () => Promise<void>;
  moveBack: (selected?: boolean) => Promise<void>;
}

export function ShortlistBatchActions({
  tab,
  notReadyToApprove,
  aggressiveSelected,
  selectedActionLabel,
  readySelected,
  selectedText,
  busy,
  counting,
  applySelected,
  approve,
  apply,
  selectedCount,
  selectedAction,
  rewritableSelected,
  rewriteSelected,
  moveBack,
}: ShortlistBatchActionsProps) {
  return (
    <>
      {tab === "shortlisted" &&
      (notReadyToApprove > 0 || aggressiveSelected > 0) ? (
        // Why Approve counts fewer than are ticked, or is off.
        <span className="hidden truncate text-(length:--text-small) text-foreground-soft @2xl/listbar:inline">
          {[
            notReadyToApprove > 0
              ? `${plural(notReadyToApprove, "resume")} not ready`
              : null,
            aggressiveSelected > 0
              ? `${aggressiveSelected.toLocaleString()} Aggressive ${aggressiveSelected === 1 ? "needs" : "need"} individual review`
              : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
      ) : null}
      <ShortlistApprovalBatchButton
        tab={tab}
        selectedActionLabel={selectedActionLabel}
        notReadyToApprove={notReadyToApprove}
        aggressiveSelected={aggressiveSelected}
        readySelected={readySelected}
        selectedText={selectedText}
        busy={busy}
        counting={counting}
        applySelected={applySelected}
        approve={approve}
        apply={apply}
        selectedCount={selectedCount}
        selectedAction={selectedAction}
      />
      <ShortlistedBulkConfirmActions
        aggressiveSelected={aggressiveSelected}
        busy={busy}
        counting={counting}
        onConfirmApproveAll={() =>
          void approve({ selected: true, includeAggressive: true })
        }
        onConfirmRewrite={() => void rewriteSelected()}
        readySelected={readySelected}
        rewritableSelected={rewritableSelected}
        tab={tab}
      />
      {tab === "shortlisted" ? (
        // A written resume can be applied with as it is: approval
        // is the person's marker, never a step before Apply.
        <Button
          aria-label={selectedActionLabel}
          disabled={busy !== null || counting || applySelected === 0}
          onClick={() => void apply("selected")}
          pending={busy === "apply"}
          size="toolbar"
          title={
            counting
              ? undefined
              : selectedApplyTitle(selectedCount, applySelected)
          }
          variant="soft"
        >
          {`${selectedAction} ${counting ? "" : applySelected.toLocaleString()}`.trim()}
        </Button>
      ) : null}
      <Button
        aria-label={`Move back ${selectedText} selected`}
        disabled={busy !== null || counting}
        onClick={() => void moveBack(true)}
        size="toolbar"
        title={`Move back ${selectedText} to Find jobs`}
        variant="soft"
      >
        {/* In words at every width: a narrow reading list gives
                      its verbs a row of their own. */}
        {`Move back ${counting ? "" : selectedText}`.trim()}
      </Button>
    </>
  );
}

interface ShortlistApprovalBatchButtonProps {
  tab: Tab;
  selectedActionLabel: string;
  notReadyToApprove: number;
  aggressiveSelected: number;
  readySelected: number;
  selectedText: string;
  busy: ShortlistBusyAction;
  counting: boolean;
  applySelected: number;
  approve: (options?: ShortlistApproveOptions) => Promise<void>;
  apply: (
    scope?: ShortlistApplyScope,
    options?: ShortlistApplyOptions,
  ) => Promise<void>;
  selectedCount: number;
  selectedAction: string;
}

function ShortlistApprovalBatchButton({
  tab,
  selectedActionLabel,
  notReadyToApprove,
  aggressiveSelected,
  readySelected,
  selectedText,
  busy,
  counting,
  applySelected,
  approve,
  apply,
  selectedCount,
  selectedAction,
}: ShortlistApprovalBatchButtonProps) {
  return (
    <Button
      aria-label={
        tab !== "shortlisted"
          ? selectedActionLabel
          : notReadyToApprove > 0 || aggressiveSelected > 0
            ? `Approve ${readySelected.toLocaleString()} of ${selectedText} selected`
            : `Approve ${selectedText} selected`
      }
      disabled={
        busy !== null ||
        counting ||
        (tab === "shortlisted" ? readySelected : applySelected) === 0
      }
      onClick={() =>
        void (tab === "shortlisted"
          ? approve({ selected: true })
          : apply("selected"))
      }
      pending={
        tab === "shortlisted"
          ? busy === "approve"
          : busy === "approve" || busy === "approve_apply" || busy === "apply"
      }
      size="toolbar"
      title={
        tab !== "shortlisted" && !counting
          ? selectedApplyTitle(selectedCount, applySelected)
          : undefined
      }
    >
      {`${tab === "shortlisted" ? "Approve" : selectedAction} ${
        counting
          ? ""
          : (tab === "shortlisted"
              ? readySelected
              : applySelected
            ).toLocaleString()
      }`.trim()}
    </Button>
  );
}
