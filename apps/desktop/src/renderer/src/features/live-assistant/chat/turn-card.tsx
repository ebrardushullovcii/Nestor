import { HintTip } from "@renderer/components/ui/tooltip";
import { waitLabel } from "./automatic-progress";
import { AnswerActions } from "./answer-actions";
import {
  LIVE_NO_ANSWER_MARKER,
  type LiveComingAnswer,
  type LiveTranscriptLine,
  type LiveTurn,
} from "@nestor/contracts";
import { ANSWER_TEXT, ChatReply, ReplyFooter, Stopped } from "./chat-message";
import { askedBy, heardLabel, titleOf } from "./asked-by";
import { CopyMessage } from "./copy-message";
import { OneLine } from "./cut-text";
import type { ReactNode } from "react";
import { useTurnFailure } from "./turn-failure";
import { TurnQuestion } from "./turn-question";
import { PinButton } from "../shared/pin-button";
import { cn } from "@renderer/lib/cn";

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

const wentQuiet = ({ status, quiet }: LiveTurn) =>
  status === "streaming" && !!quiet;

/** How its text ends, unless it is whole. */
const endingOf = (turn: LiveTurn) => {
  if (turn.status === "done") return undefined;
  return turn.status === "streaming" && !wentQuiet(turn) ? "writing" : "cut";
};

/** Why there is no whole answer; below what there is, so the text stays put. */
function StoppedNote(props: TurnProps) {
  const { turn } = props;
  const failure = useTurnFailure(turn);
  if (wentQuiet(turn))
    return (
      <p role="status" className="text-sm text-muted-foreground">
        The model stopped here.
      </p>
    );
  if (failure)
    return (
      <p
        role="alert"
        className={
          "text-sm " +
          (failure.over || props.older || props.waiting
            ? "text-muted-foreground"
            : "text-destructive")
        }
      >
        {failure.text}
      </p>
    );
  if (turn.status === "cancelled")
    return (
      <Stopped>
        {props.replaced ? "Stopped for a newer answer." : undefined}
      </Stopped>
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
          className="flex min-w-0 flex-1 px-1 text-xs text-muted-foreground"
          data-turn-status="skipped"
        >
          <OneLine text={`No answer needed${why} · “${props.turn.question}”`} />
        </p>
      </HintTip>
      <CopyMessage text={props.turn.question} kind="question" reveal />
    </div>
  );
}

interface TurnProps {
  waitingFor?: LiveComingAnswer["waitingFor"];
  turn: LiveTurn;
  /** What they said, when the transcript has it: who, and when. */
  line?: LiveTranscriptLine | undefined;
  /** This call has an interviewer, rather than just other people. */
  interviewer: boolean;
  /** Saved call: shows timing, and no actions that ask the model again. */
  review?: boolean;
  /** In a saved call: the pictures kept with this question. */
  saved?: ReactNode;
  /** What was asked is already shown above, as part of the conversation. */
  asked?: boolean;
  /** Steps back a little, because a newer answer is below it. */
  older?: boolean;
  /** The same was asked again since, so this one stopped. */
  replaced?: boolean;
  /** Their next question waits: a failure before it is no longer the news. */
  waiting?: boolean;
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
  line,
  interviewer,
}: TurnProps & { answer: string }) {
  const heard = askedBy(turn) === "heard";
  return (
    <PinButton
      label={turn.status === "streaming" ? "Pin partial answer" : "Pin answer"}
      snapshot={() => ({
        kind: "answer",
        asked: heard ? heardLabel(line, interviewer) : "You asked",
        title: titleOf(turn),
        answer,
        unfinished: turn.status !== "done",
      })}
    />
  );
}

/** The model can be asked again: the answer is over, or went quiet. */
const askable = ({ turn, review, replaced }: TurnProps) =>
  !review && !replaced && (turn.status !== "streaming" || wentQuiet(turn));

function NoAnswer(props: TurnProps) {
  const { turn } = props;
  const actions = askable(props) ? <AnswerActions turn={turn} /> : null;
  if (turn.status !== "streaming")
    return (
      <>
        <StoppedNote {...props} />
        {actions}
      </>
    );
  // Holds the first lines of the answer and its actions, so nothing moves when they arrive.
  return (
    <div className="min-h-19">
      <p
        role="status"
        data-wait={props.waitingFor}
        className={ANSWER_TEXT + " text-muted-foreground"}
      >
        {turn.quiet
          ? "Still waiting for AI…"
          : waitLabel(props.waitingFor ?? "ai")}
      </p>
      {actions}
    </div>
  );
}

function Reply(props: TurnProps & { answer: string }) {
  const { turn, answer, review, older } = props;
  const pin = <TurnPin {...props} />;
  return (
    <div
      className={
        older
          ? "opacity-75 transition-opacity group-focus-within/turn:opacity-100 group-hover/turn:opacity-100"
          : // Room for the first lines while it is written.
            cn(!review && "min-h-19")
      }
    >
      <ChatReply answer={answer} ending={endingOf(turn)}>
        <StoppedNote {...props} />
        {askable(props) ? (
          <AnswerActions turn={turn} answer={answer}>
            {pin}
          </AnswerActions>
        ) : (
          <ReplyFooter answer={answer} writing={turn.status === "streaming"}>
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
  const { turn } = props;
  return (
    <article
      data-turn-id={turn.id}
      data-turn-status={turn.status}
      className="group/turn grid min-w-0 scroll-mt-2 gap-2"
    >
      {props.asked ? props.saved : <TurnQuestion {...props} />}
      {props.answer ? <Reply {...props} /> : <NoAnswer {...props} />}
    </article>
  );
}
