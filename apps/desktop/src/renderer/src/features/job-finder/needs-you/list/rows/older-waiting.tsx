import { useState, type ReactNode } from "react";
import { Check } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { OLDER_DAYS, plural } from "../../../shared/triage-format";

export type OlderAction = "recheck" | "stop";
export type OlderResult = { label: string; undoId: number | null };

/**
 * Items waiting OLDER_DAYS or more, below the fresh ones and folded away,
 * with the two bulk actions a long backlog needs: check them again with what
 * is saved now, or stop the applications waiting on them. Each result
 * replaces its buttons in place, with Undo, so nothing below moves.
 */
export function OlderWaiting(props: {
  busy: boolean;
  /** Cards in the section. */
  count: number;
  /** Cards that ask a question (what a re-check can settle). */
  questionCards: number;
  questionIds: readonly number[];
  taskIds: readonly number[];
  /** Distinct applications waiting on these items. */
  roles: number;
  /** Nothing fresher waits above this section. */
  onlyOlder: boolean;
  result: OlderResult | null;
  setResult: (result: OlderResult | null) => void;
  onAction: (
    action: OlderAction,
    ids: readonly number[],
  ) => Promise<OlderResult | null>;
  onUndo: (undoId: number) => Promise<boolean>;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [working, setWorking] = useState<OlderAction | null>(null);
  const run = async (action: OlderAction) => {
    setWorking(action);
    try {
      const result = await props.onAction(
        action,
        action === "recheck" ? props.questionIds : props.taskIds,
      );
      if (result) props.setResult(result);
    } finally {
      setWorking(null);
    }
  };
  const disabled = props.busy || working !== null;
  return (
    <section
      aria-label="Older waiting items"
      className="grid gap-4 border-t border-(--surface-panel-border) pt-6"
      data-older-waiting
    >
      <header className="grid gap-1">
        <h2 className="text-lg font-medium">
          Older waiting items{" "}
          <span className="text-foreground-muted tabular-nums">
            {props.count.toLocaleString()}
          </span>
        </h2>
        <p className="text-(length:--text-small) text-foreground-soft">
          {props.onlyOlder ? "Nothing new needs you. " : ""}
          {`These have waited ${OLDER_DAYS}+ days. Answers you saved since may already cover them.`}
        </p>
      </header>
      <div
        aria-label="Older waiting actions"
        className="flex min-h-9 flex-wrap items-center gap-2"
        data-older-actions
        role="toolbar"
      >
        {props.result ? (
          <div
            className="flex min-w-0 flex-wrap items-center gap-2 text-sm"
            role="status"
          >
            <Check
              aria-hidden
              className="size-4 shrink-0 text-foreground-soft"
            />
            <span className="min-w-0 break-words">{props.result.label}</span>
            {props.result.undoId ? (
              <Button
                aria-label="Undo the older items change"
                onClick={() => {
                  const undoId = props.result?.undoId;
                  props.setResult(null);
                  if (undoId) void props.onUndo(undoId);
                }}
                size="sm"
                variant="ghost"
              >
                Undo
              </Button>
            ) : null}
            <Button
              onClick={() => props.setResult(null)}
              size="sm"
              variant="ghost"
            >
              Done
            </Button>
          </div>
        ) : props.count ? (
          <>
            {props.questionCards ? (
              <Button
                data-older-recheck
                disabled={disabled}
                onClick={() => void run("recheck")}
                size="sm"
                variant="soft"
              >
                {working === "recheck"
                  ? "Checking…"
                  : `Re-check ${plural(props.questionCards, "question", "questions")} with current profile`}
              </Button>
            ) : null}
            <Button
              data-older-stop
              disabled={disabled}
              onClick={() => void run("stop")}
              size="sm"
              title="Stops the applications waiting on these items. Nothing is sent, and history is kept."
              variant="ghost"
            >
              {working === "stop"
                ? "Stopping…"
                : props.roles
                  ? `Stop ${plural(props.roles, "older application", "older applications")}`
                  : `Close ${plural(props.count, "older item", "older items")}`}
            </Button>
          </>
        ) : null}
      </div>
      {props.count ? (
        <Disclosure
          contentClassName="grid gap-5 pt-3"
          onOpenChange={setOpen}
          open={open}
          summary={
            open
              ? "Hide older items"
              : `Show ${plural(props.count, "older item", "older items")}`
          }
        >
          {props.children}
        </Disclosure>
      ) : null}
    </section>
  );
}
