import type { LiveTranscriptLine, LiveTurn } from "@nestor/contracts";
import { ChatQuestion } from "./chat-parts";
import { CopyMessage } from "./copy-message";
import { ADDED, askedAt, askedBy, heardLabel } from "./asked-by";
import { HeardQuestion } from "./heard-question";
import { TurnImages } from "./turn-images";
import { SightFix } from "../meeting/sight-fix";
import { useLiveValue } from "../state/live-store";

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

const WITHOUT = "Answered without a picture.";

/**
 * That this answer had no picture, for as long as the answer is there. What is
 * wrong with the meeting itself is said once, by the bar above the answers.
 */
function MissingPicture({ turn, review }: { turn: LiveTurn; review: boolean }) {
  const { missingPicture: problem, question } = turn;
  const barSays = useLiveValue(
    ({ meeting, meetingOptions }) =>
      !!(meeting || meetingOptions?.offer || meetingOptions?.problem),
  );
  if (!problem) return null;
  if (review || (barSays && problem.fix !== "whole-tab"))
    return <p className="text-xs text-foreground-soft">{WITHOUT}</p>;
  return (
    <SightFix
      problem={{ ...problem, message: `${WITHOUT} ${problem.message}` }}
      wholeTab={() => window.nestor.liveAssistant.screenshotWholeTab(question)}
    />
  );
}

/** The question above an answer: the person's bubble, or what was heard. */
export function TurnQuestion(props: {
  turn: LiveTurn;
  line?: LiveTranscriptLine | undefined;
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
  const note = edited ? "edited" : turn.update ? ADDED : undefined;
  return (
    <HeardQuestion
      label={
        by === "heard"
          ? heardLabel(props.line, props.interviewer)
          : "Question in this call"
      }
      note={note}
      at={askedAt(turn, props.line)}
      text={text}
      aside={<CopyMessage text={text} kind="question" reveal />}
    >
      {review && edited && turn.heard ? (
        <p className="text-xs">They said: {turn.heard}</p>
      ) : null}
      {pictures}
      <MissingPicture turn={turn} review={review} />
    </HeardQuestion>
  );
}
