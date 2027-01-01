import type { ApplicationRow } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/cn";
import { Sparkles } from "lucide-react";
import { unclearReceiptCheck } from "../../application-detail/record/receipt-basis";
import { plural } from "../../shared/triage-format";
import { SubmissionLink } from "../browser-steps/submission-link";
import { ReceiptNote, UncertainCheckedCue } from "./uncertain-receipt";
import type { UncertainSendProps } from "./uncertain-send-props";

export function UncertainSendRows({
  props,
  settlingIds,
  checkingIds,
  findings,
  isAiCheckedUnclear,
  checkOneWithAi,
  settle,
}: {
  props: Pick<UncertainSendProps, "answered" | "rows">;
  settlingIds: ReadonlyMap<number, boolean>;
  checkingIds: ReadonlySet<number>;
  findings: Readonly<Record<number, string>>;
  isAiCheckedUnclear: (row: ApplicationRow) => boolean;
  checkOneWithAi: (
    id: number,
    options?: { silentToast?: boolean },
  ) => Promise<
    "submitted" | "not_submitted" | "uncertain" | "skipped" | "error"
  >;
  settle: (id: number, sent: boolean) => Promise<void>;
}) {
  return (
    <ul
      className="m-0 flex list-none flex-col divide-y divide-(--surface-panel-border) border-t border-(--surface-panel-border) pt-2 p-0"
      data-uncertain-list
    >
      {props.rows.map((row) => {
        const settlingSent = settlingIds.get(row.id);
        const rowChecking = checkingIds.has(row.id);
        const rowLocked = rowChecking || settlingSent !== undefined;
        const note =
          findings[row.id] ||
          (!row.receiptCheckInterruption ? row.receiptCheckNote : null);
        const aiAlreadyChecked = isAiCheckedUnclear(row);
        const checkDescription = unclearReceiptCheck(
          row.receiptCheck,
          row.receiptCheckInterruption,
        );
        return (
          <li
            key={row.id}
            className="grid shrink-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 py-2 first:pt-0 last:pb-0"
            data-uncertain-application-id={row.id}
            data-answer-application={
              props.answered.has(row.id) ? row.id : undefined
            }
          >
            <div className="grid min-w-0 gap-0.5">
              <SubmissionLink row={row} />
              {row.uncertainSendCount || aiAlreadyChecked ? (
                <span className="text-xs text-foreground-soft tabular-nums">
                  {row.uncertainSendCount ? (
                    <>
                      {plural(
                        row.uncertainSendCount,
                        "unconfirmed send",
                        "unconfirmed sends",
                      )}
                      {aiAlreadyChecked ? " · " : null}
                    </>
                  ) : null}
                  {aiAlreadyChecked ? (
                    <UncertainCheckedCue id={row.id} key={row.updatedAt} />
                  ) : null}
                </span>
              ) : null}
            </div>
            <div
              className="flex min-w-0 flex-wrap items-center justify-end gap-2"
              data-uncertain-actions
            >
              <HintTip
                content={
                  aiAlreadyChecked
                    ? "Already checked · run receipt check again"
                    : "Looks for a receipt on the posting and in your mailbox. Never resends."
                }
              >
                <Button
                  className={cn(aiAlreadyChecked && "text-foreground-muted")}
                  data-ai-check-demoted={aiAlreadyChecked ? "true" : undefined}
                  disabled={rowLocked}
                  onClick={() => void checkOneWithAi(row.id)}
                  pending={rowChecking}
                  size="toolbar"
                  variant="ghost"
                >
                  <Sparkles aria-hidden />
                  Check with AI
                </Button>
              </HintTip>
              <div
                className="inline-flex h-8"
                role="group"
                aria-label="Mark all unconfirmed sends for this application"
              >
                <HintTip content="Mark every unconfirmed send for this application as sent.">
                  <Button
                    className="rounded-r-none focus-visible:z-10"
                    disabled={rowLocked}
                    onClick={() => void settle(row.id, true)}
                    pending={settlingSent === true}
                    size="toolbar"
                    variant="ghost"
                  >
                    Sent
                  </Button>
                </HintTip>
                <HintTip content="Mark every unconfirmed send for this application as not sent. Apply won’t retry automatically.">
                  <Button
                    className="rounded-l-none border-l-0"
                    disabled={rowLocked}
                    onClick={() => void settle(row.id, false)}
                    pending={settlingSent === false}
                    size="toolbar"
                    variant="ghost"
                  >
                    Not sent
                  </Button>
                </HintTip>
              </div>
            </div>
            <div className="col-span-full min-w-0 empty:hidden">
              {note ? (
                <ReceiptNote basis={checkDescription} note={note} />
              ) : checkDescription ? (
                <span className="text-(length:--text-small) leading-5 text-foreground-soft [overflow-wrap:anywhere]">
                  {checkDescription}
                </span>
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
