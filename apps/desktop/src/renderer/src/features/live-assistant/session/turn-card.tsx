import { useEffect, useState } from "react";
import { HintTip } from "@renderer/components/ui/tooltip";
import { AnswerActions } from "../answering/answer-actions";
import { LIVE_NO_ANSWER_MARKER, type LiveTurn } from "@nestor/contracts";
import { ANSWER_TEXT, ChatReply, ReplyFooter } from "../answering/chat-parts";
import { askedBy, heardLabel } from "../answering/asked-by";
import { CopyMessage } from "../answering/copy-message";
import { TurnQuestion } from "./turn-question";
import { PinButton } from "../popup/pin-button";

function timing(turn: LiveTurn): string | null {
  if (turn.firstTokenMs === null) return null;
  const first = `${(turn.firstTokenMs / 1_000).toFixed(1)} s to start`;
  return turn.totalMs === null
    ? first
    : `${first} · ${(turn.totalMs / 1_000).toFixed(1)} s in all`;
}

/** While streaming, a reply that is (or may become) the "no answer" marker is not shown. */
function visibleAnswer(turn: LiveTurn): string {
  const text = turn.answer.trim();
  const marker =
    text.startsWith(LIVE_NO_ANSWER_MARKER) ||
    LIVE_NO_ANSWER_MARKER.startsWith(text);
  return turn.status === "streaming" && marker ? "" : turn.answer;
}

const SLOW_MS = 10_000;

/** Holds the first lines of the answer and its actions, so nothing moves when they arrive. */
function Waiting() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <p
      role="status"
      className={ANSWER_TEXT + " min-h-19 text-muted-foreground"}
    >
      {slow ? "Still waiting for your AI provider…" : "Answering…"}
    </p>
  );
}

function StatusNote(props: { turn: LiveTurn; answer: string }) {
  const { turn } = props;
  if (turn.status === "streaming" && !props.answer)
    return <Waiting key={turn.id} />;
  if (turn.status === "failed")
    return (
      <p role="alert" className="text-sm text-destructive">
        {turn.error ?? "The answer failed."}
      </p>
    );
  if (turn.status === "cancelled")
    return (
      <p className="text-xs text-muted-foreground">
        Stopped for a newer question.
      </p>
    );
  return null;
}

/** What they said that the model judged needs no answer: one quiet line. */
function SkippedTurn(props: { turn: LiveTurn }) {
  const why = props.turn.answer ? ` · ${props.turn.answer}` : "";
  return (
    <div className="group/message flex min-w-0 items-center gap-1">
      <HintTip content={props.turn.question}>
        <p
          className="min-w-0 flex-1 truncate px-1 text-xs text-muted-foreground"
          data-turn-status="skipped"
        >
          {`No answer needed${why} · “${props.turn.question}”`}
        </p>
      </HintTip>
      <CopyMessage text={props.turn.question} kind="question" reveal />
    </div>
  );
}

interface TurnProps {
  turn: LiveTurn;
  /** The speaker's name, when the transcript has it. */
  name?: string | undefined;
  /** This call has an interviewer, rather than just other people. */
  interviewer: boolean;
  /** Saved call: shows timing, and no actions that ask the model again. */
  review?: boolean;
  /** What was asked is already shown above, as part of the conversation. */
  asked?: boolean;
  /** Steps back a little, because a newer answer is below it. */
  older?: boolean;
}

/** One question and its streaming or finished answer. */
export function TurnCard(props: TurnProps) {
  const { turn } = props;
  if (turn.status === "skipped") return <SkippedTurn turn={turn} />;
  return <ChatTurn {...props} answer={visibleAnswer(turn)} />;
}

function TurnPin({
  turn,
  answer,
  name,
  interviewer,
}: TurnProps & { answer: string }) {
  const heard = askedBy(turn) === "heard";
  return (
    <PinButton
      label={turn.status === "streaming" ? "Pin partial answer" : "Pin answer"}
      snapshot={() => ({
        kind: "answer",
        asked: heard ? heardLabel(name, interviewer) : "You asked",
        title: turn.question || turn.heard || "Screenshot",
        answer,
      })}
    />
  );
}

function Reply(props: TurnProps & { answer: string }) {
  const { turn, answer, review, older } = props;
  const pin = <TurnPin {...props} />;
  const actions =
    !review && (turn.status === "done" || turn.status === "failed");
  if (!answer) return actions ? <AnswerActions turn={turn} /> : null;
  return (
    <div
      className={
        older
          ? "opacity-75 transition-opacity group-focus-within/turn:opacity-100 group-hover/turn:opacity-100"
          : "min-h-19"
      }
    >
      <ChatReply answer={answer}>
        {actions ? (
          <AnswerActions turn={turn} answer={answer}>
            {pin}
          </AnswerActions>
        ) : (
          <ReplyFooter answer={answer}>
            {pin}
            {review && timing(turn) ? (
              <span className="px-1">{timing(turn)}</span>
            ) : null}
          </ReplyFooter>
        )}
      </ChatReply>
    </div>
  );
}

function ChatTurn(props: TurnProps & { answer: string }) {
  const { turn, answer } = props;
  return (
    <article
      data-turn-id={turn.id}
      data-turn-status={turn.status}
      className="group/turn grid min-w-0 scroll-mt-2 gap-2"
    >
      {props.asked ? null : <TurnQuestion {...props} />}
      <StatusNote turn={turn} answer={answer} />
      <Reply {...props} />
    </article>
  );
}
