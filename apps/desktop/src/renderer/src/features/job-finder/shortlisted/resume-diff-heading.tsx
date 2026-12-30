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
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-(--surface-panel-border) px-2.5 py-1.5">
      <div className="min-w-0">
        <h3 className="text-xs font-semibold tracking-tight text-foreground">
          Changed from your base
        </h3>
        <p className="text-xs text-foreground-muted">
          {diff.totalChanges === 0
            ? revision?.length
              ? "Latest edits shown below"
              : "No recorded changes"
            : `${diff.totalChanges.toLocaleString()} ${diff.totalChanges === 1 ? "change" : "changes"} in this draft${
                totalAssumptions > 0
                  ? ` · ${totalAssumptions.toLocaleString()} proposed ${totalAssumptions === 1 ? "assumption" : "assumptions"}`
                  : ""
              }`}
        </p>
      </div>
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
