import type { ResumeBaseDiff } from "./resume-diff-types";
import type { ResumeWriterReview } from "@nestor/contracts";
import type { ReactNode } from "react";
import { Maximize2, Minimize2 } from "lucide-react";
import { Button } from "@renderer/components/ui/button";

export function ResumeDiffHeading({
  diff,
  revision,
  totalAssumptions,
  props,
}: {
  diff: ResumeBaseDiff;
  revision: NonNullable<ResumeWriterReview["lastRevision"]> | undefined;
  totalAssumptions: number;
  props: {
    expanded?: boolean;
    onExpandChange?: (open: boolean) => void;
    reviewActions?: ReactNode;
  };
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-(--surface-panel-border) px-2.5 py-1">
      <h3 className="min-w-0 text-sm font-medium text-foreground">
        {diff.totalChanges === 0
          ? revision?.length
            ? "Latest edits shown below"
            : "No recorded changes from your base"
          : `${diff.totalChanges.toLocaleString()} ${diff.totalChanges === 1 ? "change" : "changes"} from your base`}
        {diff.totalChanges > 0 && totalAssumptions > 0 ? (
          <span className="font-normal text-foreground-soft">
            {` · ${totalAssumptions.toLocaleString()} proposed ${totalAssumptions === 1 ? "assumption" : "assumptions"}`}
          </span>
        ) : null}
      </h3>
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        {props.expanded && props.reviewActions ? props.reviewActions : null}
        {props.onExpandChange ? (
          <Button
            aria-expanded={props.expanded}
            onClick={() => props.onExpandChange?.(!props.expanded)}
            size="toolbar"
            type="button"
            variant="ghost"
          >
            {props.expanded ? (
              <Minimize2 aria-hidden />
            ) : (
              <Maximize2 aria-hidden />
            )}
            {props.expanded ? "Collapse review" : "Expand review"}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
