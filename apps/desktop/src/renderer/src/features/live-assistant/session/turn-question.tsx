import type { LiveTurn } from "@nestor/contracts";
import { ChatQuestion } from "../answering/chat-parts";
import { CopyMessage } from "../answering/copy-message";
import { askedBy, heardLabel } from "../answering/asked-by";
import { HeardQuestion } from "../answering/heard-question";
import { TurnImages } from "./turn-images";

const count = (images: number) =>
  images === 1 ? "1 picture" : `${images} pictures`;

/** A saved call keeps only how many pictures there were. */
function Pictures({ turn, review }: { turn: LiveTurn; review: boolean }) {
  const images = turn.attachments.length;
  if (!images) return null;
  const you = askedBy(turn) === "you";
  const from =
    you || turn.trigger === "screenshot"
      ? "You sent " + (images === 1 ? "a screenshot" : `${images} screenshots`)
      : "From the meeting screen";
  if (review)
    return (
      <p
        className={"text-xs text-muted-foreground" + (you ? " text-right" : "")}
      >
        {from + (you ? "" : " · " + count(images))}
      </p>
    );
  return <TurnImages id={turn.id} label={from} align={you ? "end" : "start"} />;
}

/** The question above an answer: the person's bubble, or what was heard. */
export function TurnQuestion(props: {
  turn: LiveTurn;
  name?: string | undefined;
  interviewer: boolean;
  review?: boolean;
}) {
  const { turn, review = false } = props;
  const text = turn.question || turn.heard || "";
  const by = askedBy(turn);
  const pictures = <Pictures turn={turn} review={review} />;
  if (by === "you")
    return (
      <div className="grid gap-1.5">
        {text ? <ChatQuestion text={text} /> : null}
        {pictures}
      </div>
    );
  const edited = turn.sentAs === "edited";
  return (
    <HeardQuestion
      label={
        by === "heard"
          ? heardLabel(props.name, props.interviewer)
          : "Question in this call"
      }
      note={edited ? "edited" : undefined}
      at={turn.createdAt}
      text={text}
      aside={<CopyMessage text={text} kind="question" reveal />}
    >
      {review && edited && turn.heard ? (
        <p className="text-xs">They said: {turn.heard}</p>
      ) : null}
      {pictures}
    </HeardQuestion>
  );
}
