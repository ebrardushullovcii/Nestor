export type { RescoreSelection } from "./rescore-preview-props";
import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import { RefreshCw } from "lucide-react";
import { plural } from "../../lists";
import { ActionMenu, type MenuAction } from "../../shared/tools/action-menu";
import { rescoreConfirmation } from "./rescore-confirmation";
import { renderRescorePreview } from "./rescore-preview-content";
import type { RescoreSavedJobsProps } from "./rescore-preview-props";
import { useRescorePreview } from "./use-rescore-preview";

/**
 * "Re-score saved jobs": asks for fresh fit scores on jobs already found.
 * The first press only opens a preview of what would run (which jobs, how
 * many, and the estimated OpenCode Go allowance); nothing is queued until
 * the person confirms there.
 */
export function RescoreSavedJobs(props: RescoreSavedJobsProps) {
  const workflow = useRescorePreview({ props });
  const confirmation = rescoreConfirmation({ props, workflow });
  const {
    open,
    preview,
    rowCount,
    scope,
    selection,
    openPreview,
    close,
    submitting,
    canConfirm,
  } = workflow;
  const { confirm } = confirmation;
  // With no saved job the action is not offered; a preview already open
  // stays until the person closes it (it then reads 0 jobs).
  if (!props.available && !props.reviewAction && !open) return null;

  const rescoreAction: MenuAction = {
    label: "Re-score saved jobs",
    onSelect: () => openPreview(null),
    icon: RefreshCw,
    title:
      "Preview which saved jobs will get a fresh fit score and the estimated cost before you confirm.",
    // Keep the trigger focused so the dialog can return to it when closed.
    restoreFocus: true,
    data: { "data-find-jobs-rescore-saved": "" },
  };
  const confirmLabel = preview
    ? rowCount > 0
      ? scope === "missing_and_stale" && !selection
        ? `Score ${plural(rowCount, "job")}`
        : `Re-score ${plural(rowCount, "job")}`
      : "Nothing to re-score"
    : scope === "missing_and_stale" && !selection
      ? "Score jobs"
      : "Re-score jobs";
  return (
    <>
      {props.available || props.reviewAction ? (
        <ActionMenu
          actions={[
            ...(props.reviewAction ? [props.reviewAction] : []),
            ...(props.available ? [rescoreAction] : []),
          ]}
          data={{ "data-find-jobs-more-actions": "" }}
          label="More Find jobs actions"
          title="More Find jobs actions"
          width={248}
        />
      ) : null}
      <Dialog
        closeLabel="Cancel re-score"
        description="Asks for a fresh fit score on jobs you already found. Nothing runs until you confirm."
        footer={
          <>
            <Button onClick={close} size="sm" type="button" variant="soft">
              Cancel
            </Button>
            <Button
              disabled={!canConfirm}
              onClick={() => void confirm()}
              size="sm"
              type="button"
            >
              {submitting ? "Starting…" : confirmLabel}
            </Button>
          </>
        }
        onClose={close}
        open={open}
        title={selection ? "Re-score selected jobs" : "Re-score saved jobs"}
      >
        {renderRescorePreview({ props, workflow })}
      </Dialog>
    </>
  );
}
