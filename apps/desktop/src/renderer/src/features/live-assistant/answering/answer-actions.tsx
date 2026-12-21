import { useMemo, useState, type ReactNode } from "react";
import { RefreshCw, WandSparkles } from "lucide-react";
import type { LiveAnswerAction, LiveTurn } from "@nestor/contracts";
import { questionParts } from "@nestor/live-assistant";
import { Button } from "@renderer/components/ui/button";
import { useLiveValue } from "../state/live-store";
import { ReplyFooter } from "./chat-parts";

const revisions = [
  ["shorter", "Shorter"],
  ["simpler", "Simpler"],
  ["technical", "More technical"],
  ["example", "Give an example"],
] as const;

function useActions(turn: LiveTurn) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const enabled = useLiveValue(
    (view) => view.settings.interviewTools?.trackParts,
  );
  const parts = useMemo(
    () => (enabled ? questionParts(turn.question) : []),
    [enabled, turn.question],
  );
  const run = async (action: LiveAnswerAction["action"], part?: number) => {
    setBusy(true);
    setError("");
    setOpen(false);
    try {
      await window.nestor.liveAssistant.answerAction({
        action,
        part,
        turnId: turn.id,
        sessionId: turn.sessionId,
      });
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Couldn’t request another answer.",
      );
    } finally {
      setBusy(false);
    }
  };
  const mark = (part: number, checked: boolean) => {
    setError("");
    void window.nestor.liveAssistant
      .markPart({ sessionId: turn.sessionId, turnId: turn.id, part, checked })
      .catch(() => setError("Couldn’t update this checklist."));
  };
  return { parts, run, open, setOpen, busy, error, mark };
}
/** Copy, pin and adjust on one row under the answer; panels open below it. */
export function AnswerActions({
  turn,
  answer,
  children,
}: {
  turn: LiveTurn;
  answer?: string;
  children?: ReactNode;
}) {
  const { parts, run, open, setOpen, busy, error, mark } = useActions(turn);
  const action =
    turn.status === "failed" ? (
      <Button
        variant="outline"
        size="xs"
        pending={busy}
        onClick={() => void run("retry")}
      >
        <RefreshCw />
        Retry{turn.attachments.length ? " with original image" : ""}
      </Button>
    ) : (
      <Button
        variant="ghost"
        size="xs"
        pending={busy}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <WandSparkles />
        Adjust answer
      </Button>
    );
  return (
    <div className="min-w-0 text-xs text-muted-foreground">
      {answer ? (
        <ReplyFooter answer={answer}>
          {children}
          {action}
        </ReplyFooter>
      ) : (
        action
      )}
      {open ? (
        <div className="flex flex-wrap gap-1 py-1">
          {revisions.map(([action, label]) => (
            <Button
              variant="outline"
              size="xs"
              key={action}
              onClick={() => void run(action)}
            >
              {label}
            </Button>
          ))}
        </div>
      ) : null}
      {parts.length > 1 ? (
        <Parts
          turnId={turn.id}
          mark={mark}
          parts={parts}
          expandable={turn.status === "done"}
          busy={busy}
          expand={(index) => void run("part", index)}
        />
      ) : null}
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function Parts({
  turnId,
  mark,
  parts,
  expandable,
  busy,
  expand,
}: {
  turnId: string;
  mark: (index: number, checked: boolean) => void;
  parts: string[];
  expandable: boolean;
  busy: boolean;
  expand: (index: number) => void;
}) {
  const checked = useLiveValue((view) => view.checklists?.[turnId]);
  return (
    <details className="my-1">
      <summary className="w-fit cursor-pointer focus-ring">
        Track {parts.length} parts
      </summary>
      <ul className="mt-1 grid gap-1">
        {parts.map((part, index) => (
          <li key={index} className="flex items-start gap-1">
            <label className="flex flex-1 items-baseline gap-2 leading-5">
              <input
                type="checkbox"
                className="peer accent-primary"
                checked={!!checked?.includes(index)}
                onChange={(event) => mark(index, event.target.checked)}
              />
              <span className="min-w-0 [overflow-wrap:anywhere] text-foreground peer-checked:text-muted-foreground peer-checked:line-through">
                {part}
              </span>
            </label>
            {expandable ? (
              <Button
                variant="ghost"
                size="xs"
                disabled={busy}
                aria-label={"Expand part " + (index + 1)}
                onClick={() => expand(index)}
              >
                Expand
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </details>
  );
}
