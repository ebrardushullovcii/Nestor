import { useMemo, useState, type ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import type { LiveAnswerAction, LiveTurn } from "@nestor/contracts";
import { questionParts } from "@nestor/live-assistant";
import { Button } from "@renderer/components/ui/button";
import { useOpenSettings } from "../settings/open-settings";
import { AdjustAnswer } from "./adjust-answer";
import { ReplyFooter } from "./chat-parts";
import { failureText } from "../shell/attempt";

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
      setError(failureText(reason, "Couldn’t request another answer."));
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

export type Actions = ReturnType<typeof useActions>;

/** Try again, or go where a wrong key or model is put right. */
function FailedActions(props: {
  busy: boolean;
  picture: boolean;
  retry: () => void;
}) {
  const openSettings = useOpenSettings();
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
      <Button variant="ghost" size="xs" onClick={() => openSettings("model")}>
        AI settings
      </Button>
    </div>
  );
}

/** Copy, pin and adjust on one row under the answer. */
export function AnswerActions({
  turn,
  answer,
  children,
}: {
  turn: LiveTurn;
  answer?: string;
  children?: ReactNode;
}) {
  const actions = useActions(turn);
  const { run, busy, error } = actions;
  const action =
    turn.status === "failed" ? (
      <FailedActions
        busy={busy}
        picture={turn.attachments.length > 0}
        retry={() => void run("retry")}
      />
    ) : (
      <AdjustAnswer turn={turn} actions={actions} />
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
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
