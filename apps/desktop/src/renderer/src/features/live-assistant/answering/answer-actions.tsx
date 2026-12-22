import { useContext, useMemo, useState, type ReactNode } from "react";
import { RefreshCw, WandSparkles } from "lucide-react";
import type { LiveAnswerAction, LiveTurn } from "@nestor/contracts";
import { questionParts } from "@nestor/live-assistant";
import { Button } from "@renderer/components/ui/button";
import { popupSend } from "../popup/popup-view";
import { OpenSettings } from "../settings/open-settings";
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
  const parts = useMemo(() => questionParts(turn.question), [turn.question]);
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
/** The options open below the answer, which may be past the fold. */
const showPanel = (panel: HTMLDivElement | null) =>
  panel?.scrollIntoView({ block: "nearest" });

/** Try again, or go where a wrong key or model is put right. */
function FailedActions(props: {
  busy: boolean;
  picture: boolean;
  retry: () => void;
}) {
  const openSettings = useContext(OpenSettings);
  return (
    <div className="flex flex-wrap items-center gap-1">
      <Button
        variant="outline"
        size="xs"
        pending={props.busy}
        onClick={props.retry}
      >
        <RefreshCw />
        Try again{props.picture ? " with the same picture" : ""}
      </Button>
      <Button
        variant="ghost"
        size="xs"
        onClick={() =>
          openSettings
            ? openSettings("model")
            : popupSend({ settings: "model" })
        }
      >
        AI settings
      </Button>
    </div>
  );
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
      <FailedActions
        busy={busy}
        picture={turn.attachments.length > 0}
        retry={() => void run("retry")}
      />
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
        <div ref={showPanel} className="grid scroll-mb-3 gap-2 py-1">
          <div className="flex flex-wrap gap-1">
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
          {parts.length > 1 ? (
            <Parts
              turnId={turn.id}
              mark={mark}
              parts={parts}
              busy={busy}
              expand={(index) => void run("part", index)}
            />
          ) : null}
        </div>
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
  busy,
  expand,
}: {
  turnId: string;
  mark: (index: number, checked: boolean) => void;
  parts: string[];
  busy: boolean;
  expand: (index: number) => void;
}) {
  const checked = useLiveValue((view) => view.checklists?.[turnId]);
  return (
    <section aria-label="Parts of the question">
      <p className="text-xs font-semibold">Parts of the question</p>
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
            <Button
              variant="ghost"
              size="xs"
              disabled={busy}
              aria-label={"Expand part " + (index + 1)}
              onClick={() => expand(index)}
            >
              Expand
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
