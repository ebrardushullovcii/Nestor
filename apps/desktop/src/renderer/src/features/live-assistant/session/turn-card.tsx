import { LIVE_NO_ANSWER_MARKER, type LiveTurn } from "@nestor/contracts";
import { PinButton } from "../popup/pin-button";
import { AssistantMarkdown } from "@renderer/components/assistant-markdown";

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
    <p
      className="truncate px-1 text-xs text-muted-foreground"
      data-turn-status="skipped"
      title={props.turn.question}
    >
      {`No answer needed${why} · “${props.turn.question}”`}
    </p>
  );
}

/** One question and its streaming or finished answer. */
export function TurnCard(props: { turn: LiveTurn; chat?: boolean }) {
  const { turn } = props;
  if (turn.status === "skipped") return <SkippedTurn turn={turn} />;
  const answer = visibleAnswer(turn);
  if (props.chat) return <ChatTurn turn={turn} answer={answer} />;
  const meta = [
    TRIGGER_LABEL[turn.trigger],
    turn.sentAs === "edited" ? "edited" : null,
    timing(turn),
    turn.attachments.length > 0 ? `${turn.attachments.length} image` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <article
      className="grid gap-1.5 rounded-(--radius-panel) border border-(--surface-panel-border) bg-(--surface-panel) p-3"
      data-turn-status={turn.status}
    >
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">{meta}</p>
        {answer ? (
          <PinButton
            label={
              turn.status === "streaming" ? "Pin partial answer" : "Pin answer"
            }
            snapshot={() => ({
              kind: "answer",
              title: turn.question || turn.heard || TRIGGER_LABEL[turn.trigger],
              answer,
            })}
          />
        ) : null}
      </div>
      {turn.question ? (
        <p className="text-sm font-medium text-foreground">{turn.question}</p>
      ) : null}
      {turn.sentAs === "edited" && turn.heard ? (
        <p className="text-xs text-muted-foreground">They said: {turn.heard}</p>
      ) : null}
      {answer ? <AssistantMarkdown content={answer} /> : null}
      <StatusNote turn={turn} answer={answer} />
    </article>
  );
}

function ChatTurn({ turn, answer }: { turn: LiveTurn; answer: string }) {
  return (
    <article
      data-turn-status={turn.status}
      className="grid min-w-0 gap-2 text-sm"
    >
      <div className="max-w-[92%] justify-self-end rounded-(--radius-panel) rounded-br-sm bg-secondary px-3 py-2">
        {turn.question ||
          turn.heard ||
          (turn.trigger === "screenshot" ? "Screenshot" : "Image")}
      </div>
      {answer ? <AssistantMarkdown content={answer} /> : null}
      <StatusNote turn={turn} answer={answer} />
    </article>
  );
}
