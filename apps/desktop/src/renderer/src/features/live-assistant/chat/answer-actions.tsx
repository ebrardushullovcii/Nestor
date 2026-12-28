import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { RefreshCw, WandSparkles } from "lucide-react";
import type { LiveAnswerAction, LiveTurn } from "@nestor/contracts";
import { questionParts } from "@nestor/live-assistant";
import { Popover } from "radix-ui";
import { Button } from "@renderer/components/ui/button";
import { POPOVER_SURFACE_CLASS } from "@renderer/components/ui/popover";
import { cn } from "@renderer/lib/utils";
import { ModelSwitch } from "../models/model-switch";
import { canAnswer } from "../models/answer-route";
import { useOpenSettings } from "../shared/open-settings";
import { useLiveValue } from "../state/live-store";
import { ReplyFooter } from "./chat-message";
import { failureText, useFailure } from "../shared/attempt";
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

type Actions = ReturnType<typeof useActions>;

/** Try again, or put right what kept the answer from coming. */
export function AskAgain(props: {
  busy?: boolean;
  picture?: boolean;
  /** Left out while no AI could answer, or it would only fail again. */
  retry: (() => void) | undefined;
  /** Something else is more likely to help. */
  quiet?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      {props.retry ? (
        <Button
          variant={props.quiet ? "link" : "soft"}
          size="xs"
          className={props.quiet ? "px-0" : ""}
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
  const { fix, refused } = useTurnFailure(turn) ?? {};
  if (!fix) return null;
  if (fix === "key")
    return (
      <Button variant="soft" size="xs" onClick={openKeyWindow}>
        Change key
      </Button>
    );
  return (
    <Button
      variant={refused ? "soft" : "link"}
      size="xs"
      className={refused ? "" : "px-0"}
      onClick={() =>
        fix === "company" ? openKeyWindow() : openSettings("model")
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
  const failure = useTurnFailure(turn);
  const picture = turn.attachments.length > 0;
  const able =
    useLiveValue((view) => canAnswer(view, picture)) && failure?.fix !== "key";
  const { status } = turn;
  const askAgain = status !== "done";
  const action = askAgain ? (
    <AskAgain
      busy={busy}
      picture={picture}
      retry={able ? () => void run("retry") : undefined}
      quiet={!!failure?.refused}
    >
      <Remedy turn={turn} />
      {status === "streaming" ? <ModelSwitch picture={picture} /> : null}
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

const revisions = [
  ["shorter", "Shorter"],
  ["simpler", "Simpler"],
  ["technical", "More technical"],
  ["example", "Give an example"],
] as const;

/** Closes what a button opened once the button is scrolled away: there it would hang over other things. */
function useGone(open: boolean, close: () => void) {
  const button = useRef<HTMLButtonElement>(null);
  const gone = useRef(false);
  const closing = useRef(close);
  closing.current = close;
  useEffect(() => {
    if (!open || !button.current) return;
    gone.current = false;
    const watch = new IntersectionObserver(([seen]) => {
      if (seen?.isIntersecting) return;
      gone.current = true;
      closing.current();
    });
    watch.observe(button.current);
    return () => watch.disconnect();
  }, [open]);
  return {
    button,
    /** Focus on the button would scroll it back into view. */
    keepPlace: (event: Event) => {
      if (gone.current) event.preventDefault();
    },
  };
}

/** Over the conversation, so the answer stays where it is being read. */
function AdjustAnswer({ turn, actions }: { turn: LiveTurn; actions: Actions }) {
  const { parts, run, open, setOpen, busy, mark } = actions;
  const { button, keepPlace } = useGone(open, () => setOpen(false));
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <Button ref={button} variant="ghost" size="xs" pending={busy}>
          <WandSparkles />
          Adjust answer
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          aria-label="Adjust answer"
          side="top"
          align="start"
          sideOffset={4}
          collisionPadding={8}
          onCloseAutoFocus={keepPlace}
          className={cn(
            POPOVER_SURFACE_CLASS,
            "static grid max-h-(--radix-popover-content-available-height) max-w-[min(22rem,calc(100vw-1rem))] gap-2 p-2 text-xs text-muted-foreground",
          )}
        >
          <div className="grid grid-cols-2 gap-1">
            {revisions.map(([action, label]) => (
              <Button
                variant="soft"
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
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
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
