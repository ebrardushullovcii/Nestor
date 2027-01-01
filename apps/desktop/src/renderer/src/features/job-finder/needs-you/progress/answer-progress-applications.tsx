import type { ApplicationRow } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { applicationOutcome } from "../../application-detail/handoff/application-outcome";
import type {
  AnswerProgressApplication,
  AnswerRecipient,
  RetainedAnswer,
} from "./answer-progress-types";

export function AnswerProgressApplications({
  shownRows,
  retained,
  keptValue,
  describeRowStatus,
  open,
}: {
  shownRows: AnswerProgressApplication[];
  retained: RetainedAnswer | null | undefined;
  keptValue: string;
  describeRowStatus: (row: ApplicationRow | undefined) => string;
  open: (role: AnswerRecipient, { status }: ApplicationRow) => Promise<void>;
}) {
  return (
    <ul
      className="grid min-w-0 divide-y divide-(--surface-panel-border)"
      aria-live="polite"
    >
      {shownRows.map(({ role, row, resumed, kept }) => {
        const status = row && applicationOutcome(row);
        const review = row?.status.lane === "awaiting_approval";
        const step = row?.status.lane === "needs_you";
        const label = [role.company, role.title].filter(Boolean).join(" · ");
        return (
          <li
            key={role.id}
            data-answer-application={role.id}
            className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-3"
          >
            <div className="grid min-w-0 flex-1 basis-44 break-words">
              <span className="text-foreground-muted">{label}</span>
              {resumed ? (
                <span
                  className="text-foreground-muted text-xs"
                  data-answer-resumed
                >
                  Resumed automatically after an answer
                </span>
              ) : null}
              {kept && retained ? (
                <span
                  className="text-xs text-foreground"
                  data-answer-retained={role.id}
                >
                  Undo didn’t reach this form: it had already started with your
                  earlier answer to {retained.question}:{" "}
                  <span className="font-medium">“{keptValue}”</span>
                </span>
              ) : null}
              <span className="inline-flex items-center gap-2 font-medium">
                <span
                  aria-hidden
                  className="size-1.5 shrink-0 rounded-full bg-primary"
                />
                {describeRowStatus(row)}
              </span>
            </div>
            {row ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void open(role, row)}
              >
                {review
                  ? "Review in Shortlisted"
                  : step
                    ? "View next step"
                    : kept
                      ? "Review kept answer"
                      : status?.review
                        ? "Review application"
                        : "View application"}
              </Button>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
