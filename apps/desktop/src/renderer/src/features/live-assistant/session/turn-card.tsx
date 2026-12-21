import { AnswerActions } from "../answering/answer-actions";
import { LIVE_NO_ANSWER_MARKER, type LiveTurn } from "@nestor/contracts";
import { ChatQuestion, ChatReply, ReplyFooter } from "../answering/chat-parts";
import { CopyMessage } from "../answering/copy-message";
import { PinButton } from "../popup/pin-button";

const TRIGGER_LABEL: Record<LiveTurn["trigger"], string> = {
  detected_question: "Heard",
  suggestion: "Suggested",
  answer_now: "Answer now",
  screenshot: "Screenshot",
  typed: "Asked",
};

function timing(turn: LiveTurn): string | null {
  if (turn.firstTokenMs === null) return null;
  const first = `${(turn.firstTokenMs / 1_000).toFixed(1)}s`;
  return turn.totalMs === null
    ? first
    : `${first} · ${(turn.totalMs / 1_000).toFixed(1)}s`;
}

/** While streaming, a reply that is (or may become) the "no answer" marker is not shown. */
function visibleAnswer(turn: LiveTurn): string {
  const text = turn.answer.trim();
  const marker =
    text.startsWith(LIVE_NO_ANSWER_MARKER) ||
    LIVE_NO_ANSWER_MARKER.startsWith(text);
  return turn.status === "streaming" && marker ? "" : turn.answer;
}

function StatusNote(props: { turn: LiveTurn; answer: string }) {
  const { turn } = props;
  if (turn.status === "streaming" && !props.answer)
    return <p className="text-sm text-muted-foreground">Thinking…</p>;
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
      <p
        className="min-w-0 flex-1 truncate px-1 text-xs text-muted-foreground"
        data-turn-status="skipped"
        title={props.turn.question}
      >
        {`No answer needed${why} · “${props.turn.question}”`}
      </p>
      <CopyMessage text={props.turn.question} kind="question" reveal />
    </div>
  );
}

function imageCount(turn: LiveTurn) {
  const count = turn.attachments.length;
  return count === 1 ? "1 image" : `${count} images`;
}

/** One question and its streaming or finished answer. */
export function TurnCard(props: { turn: LiveTurn; review?: boolean }) {
  const { turn } = props;
  if (turn.status === "skipped") return <SkippedTurn turn={turn} />;
  return (
    <ChatTurn
      turn={turn}
      answer={visibleAnswer(turn)}
      review={!!props.review}
    />
  );
}

function ReviewMetadata({ turn }: { turn: LiveTurn }) {
  const meta = [
    TRIGGER_LABEL[turn.trigger],
    turn.sentAs === "edited" ? "edited" : null,
    timing(turn),
    turn.attachments.length ? imageCount(turn) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="grid gap-1 text-right text-xs text-muted-foreground">
      <p>{meta}</p>
      {turn.sentAs === "edited" && turn.heard ? (
        <p className="text-xs text-muted-foreground">They said: {turn.heard}</p>
      ) : null}
    </div>
  );
}

function questionFallback(turn: LiveTurn) {
  return turn.trigger !== "screenshot" && turn.attachments.length
    ? imageCount(turn)
    : TRIGGER_LABEL[turn.trigger];
}

function TurnPin({ turn, answer }: { turn: LiveTurn; answer: string }) {
  return (
    <PinButton
      label={turn.status === "streaming" ? "Pin partial answer" : "Pin answer"}
      snapshot={() => ({
        kind: "answer",
        title: turn.question || turn.heard || TRIGGER_LABEL[turn.trigger],
        answer,
      })}
    />
  );
}

function ChatTurn({
  turn,
  answer,
  review,
}: {
  turn: LiveTurn;
  answer: string;
  review: boolean;
}) {
  const actions =
    !review && (turn.status === "done" || turn.status === "failed");
  const pin = <TurnPin turn={turn} answer={answer} />;
  return (
    <article
      data-turn-id={turn.id}
      data-turn-status={turn.status}
      className="grid min-w-0 scroll-mt-2 gap-2 text-(length:--text-small) leading-5"
    >
      {review ? <ReviewMetadata turn={turn} /> : null}
      <ChatQuestion
        text={turn.question || turn.heard || ""}
        fallback={questionFallback(turn)}
      />
      {answer ? (
        <ChatReply answer={answer}>
          {actions ? (
            <AnswerActions turn={turn} answer={answer}>
              {pin}
            </AnswerActions>
          ) : (
            <ReplyFooter answer={answer}>{pin}</ReplyFooter>
          )}
        </ChatReply>
      ) : null}
      <StatusNote turn={turn} answer={answer} />
      {actions && !answer ? <AnswerActions turn={turn} /> : null}
    </article>
  );
}
