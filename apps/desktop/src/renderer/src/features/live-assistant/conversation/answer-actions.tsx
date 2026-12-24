import { useMemo, useState, type ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import type { LiveAnswerAction, LiveTurn } from "@nestor/contracts";
import { isKeyFailure, questionParts } from "@nestor/live-assistant";
import { Button } from "@renderer/components/ui/button";
import { ModelSwitch } from "../models/model-switch";
import { canAnswer } from "../settings/answer-route";
import { useOpenSettings } from "../settings/open-settings";
import { useLiveValue } from "../state/live-store";
import { AdjustAnswer } from "./adjust-answer";
import { ReplyFooter } from "./chat-parts";
import { failureText, useFailure } from "../shell/attempt";
import { openKeyWindow } from "../models/provider-dialog";
import { useTurnFailure } from "./turn-failure";

function useActions(turn: LiveTurn) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const { failure: error, setFailure: setError } = useFailure();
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

/** Try again, or put right what kept the answer from coming. */
export function AskAgain(props: {
  busy?: boolean;
  picture?: boolean;
  /** Left out while no AI could answer, or it would only fail again. */
  retry: (() => void) | undefined;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      {props.retry ? (
        <Button
          variant="outline"
          size="xs"
          pending={!!props.busy}
          onClick={props.retry}
        >
          <RefreshCw />
          Try again{props.picture ? " with the same picture" : ""}
        </Button>
      ) : null}
      {props.children}
    </div>
  );
}

/** What can put the failure right: the one button for a refused key, else beside another try. */
function Remedy({ turn }: { turn: LiveTurn }) {
  const openSettings = useOpenSettings();
  const fix = useTurnFailure(turn)?.fix;
  if (!fix) return null;
  if (fix === "key")
    return (
      <Button variant="outline" size="xs" onClick={openKeyWindow}>
        Change key
      </Button>
    );
  return (
    <Button
      variant="link"
      size="xs"
      className="px-0"
      onClick={() =>
        isKeyFailure(turn.error) ? openKeyWindow() : openSettings("model")
      }
    >
      AI model settings
    </Button>
  );
}

/** Copy, pin and adjust on one row under the answer; before it began, another try. */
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
  const refused = useTurnFailure(turn)?.fix === "key";
  const able = useLiveValue(canAnswer) && !refused;
  const { status } = turn;
  const askAgain = status !== "done";
  const action = askAgain ? (
    <AskAgain
      busy={busy}
      picture={turn.attachments.length > 0}
      retry={able ? () => void run("retry") : undefined}
    >
      <Remedy turn={turn} />
      {status === "streaming" ? <ModelSwitch /> : null}
    </AskAgain>
  ) : (
    <AdjustAnswer turn={turn} actions={actions} />
  );
  return (
    <div className="min-w-0 text-xs text-muted-foreground">
      {/* A way out never waits for the mouse, as the footer does. */}
      {askAgain || !answer ? action : null}
      {answer ? (
        <ReplyFooter answer={answer}>
          {children}
          {askAgain ? null : action}
        </ReplyFooter>
      ) : null}
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
