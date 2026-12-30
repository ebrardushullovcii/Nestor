import type { ApplicationRow } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import type { Dispatch, JSX, SetStateAction } from "react";
import type {
  AnswerProgressApplication,
  AnswerRecipient,
} from "./answer-progress-types";

export function AnswerProgressHeading({
  showTitle,
  summaryOnly,
  singleCompact,
  applications,
  keptInline,
  keptValue,
  rows,
  recipients,
  summaryParts,
  keptSummary,
  keptLink,
  setExpanded,
  onDismiss,
}: {
  showTitle: boolean;
  summaryOnly: boolean;
  singleCompact: { label: string; status: string } | null;
  applications: AnswerProgressApplication[];
  keptInline: boolean;
  keptValue: string;
  rows: Map<number, ApplicationRow> | null | undefined;
  recipients: readonly AnswerRecipient[];
  summaryParts: string[];
  keptSummary: JSX.Element | null;
  keptLink: JSX.Element | null;
  setExpanded: Dispatch<SetStateAction<boolean>>;
  onDismiss: (() => void) | undefined;
}) {
  return (
    <div
      className={
        summaryOnly
          ? "flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2.5 gap-y-0.5"
          : "flex items-center justify-between gap-2"
      }
    >
      <div
        className={
          summaryOnly
            ? "flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2.5 gap-y-0.5"
            : undefined
        }
      >
        {showTitle ? (
          <h4 className="font-medium">Applications continued from Needs you</h4>
        ) : null}
        {singleCompact ? (
          <p
            // One row: the role name gives way first, so a kept value never
            // adds a line to the folded bar.
            className="flex min-w-0 items-baseline gap-x-1.5 text-xs text-foreground-muted"
            data-answer-application={applications[0]!.role.id}
            data-answer-progress-summary
          >
            <span className="min-w-0 truncate">{singleCompact.label}</span>
            <span aria-hidden="true">·</span>
            <span className="shrink-0 whitespace-nowrap font-medium text-foreground">
              {singleCompact.status}
            </span>
            {keptInline ? (
              <>
                <span aria-hidden="true">·</span>
                <span
                  className="max-w-64 shrink-0 truncate font-medium text-foreground"
                  data-answer-retained-summary
                  title={`Undo didn’t reach this form: it kept “${keptValue}”`}
                >
                  Kept “{keptValue}”
                </span>
              </>
            ) : null}
          </p>
        ) : rows && recipients.length > 1 ? (
          <p
            className={
              summaryOnly
                ? "text-xs text-foreground-muted tabular-nums"
                : "text-foreground-muted tabular-nums"
            }
            data-answer-progress-summary
          >
            {summaryParts.join(" · ")}
          </p>
        ) : null}
        {keptSummary}
      </div>
      {summaryOnly ? (
        <div className="flex shrink-0 items-center gap-1">
          {keptLink}
          <Button
            aria-expanded={false}
            size="sm"
            variant="ghost"
            onClick={() => setExpanded(true)}
          >
            {applications.length === 1
              ? "Show"
              : `Show all ${applications.length.toLocaleString()}`}
          </Button>
          {onDismiss ? (
            <Button variant="ghost" size="sm" onClick={onDismiss}>
              Dismiss
            </Button>
          ) : null}
        </div>
      ) : onDismiss ? (
        <Button variant="ghost" size="sm" onClick={onDismiss}>
          Dismiss
        </Button>
      ) : null}
    </div>
  );
}
