import type { LiveFile, LiveTranscriptLine, LiveTurn } from "@nestor/contracts";
import type { ReactNode } from "react";
import { ChatQuestion } from "./chat-message";
import { CopyMessage } from "./copy-message";
import { ADDED, askedAt, askedBy, heardLabel, theySaid } from "./asked-by";
import { useAddedWords } from "../questions/current-question";
import { HeardQuestion } from "./heard-question";
import { AttachmentGroup } from "@renderer/components/ui/attachment";
import { FileChip } from "../shared/attachment-tile";
import { TurnImages } from "./turn-images";
import { SightFix } from "../meeting/sight-fix";
import { useLiveValue } from "../state/live-store";

const count = (images: number) =>
  images === 1 ? "1 picture" : `${images} pictures`;

/** A saved call has those that were kept, and always how many there were. */
function Pictures({ turn, review, saved }: QuestionProps) {
  const images = turn.attachments.length;
  if (!images) return null;
  const you = askedBy(turn) === "you";
  const kind = turn.trigger === "screenshot" ? "screenshot" : "picture";
  const sent =
    you ||
    kind === "screenshot" ||
    turn.attachments.some((file) => file.kind === "image");
  const from = sent
    ? `You sent ${images === 1 ? "a " + kind : `${images} ${kind}s`}`
    : "From the meeting screen";
  if (review)
    return (
      <div
        className={
          "grid gap-1.5" +
          (you
            ? " justify-items-end text-right *:data-[slot=attachment-group]:justify-end"
            : "")
        }
      >
        <p className="text-xs text-muted-foreground">
          {from + (sent ? "" : " · " + count(images))}
        </p>
        {saved}
      </div>
    );
  return <TurnImages id={turn.id} label={from} align={you ? "end" : "start"} />;
}

/** Only the person attaches files, so they stand under their bubble. */
function Files({ files }: { files: readonly LiveFile[] }) {
  if (!files.length) return null;
  return (
    <AttachmentGroup
      role="list"
      aria-label="Files you sent"
      className="flex-wrap justify-end gap-1.5 py-0"
    >
      {files.map((file, at) => (
        <FileChip key={at} file={file} />
      ))}
    </AttachmentGroup>
  );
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

interface QuestionProps {
  turn: LiveTurn;
  line?: LiveTranscriptLine | undefined;
  interviewer: boolean;
  review?: boolean;
  /** In a saved call: the pictures kept with this question. */
  saved?: ReactNode;
}

/** What was heard, or what the person made of it. */
function HeardTurn(
  props: QuestionProps & { text: string; children: ReactNode },
) {
  const { turn, text, review = false } = props;
  const edited = turn.sentAs === "edited";
  const adds = turn.update && !edited;
  const added = useAddedWords(
    { text, update: adds && !review },
    turn.createdAt,
  );
  return (
    <HeardQuestion
      label={
        askedBy(turn) === "heard"
          ? heardLabel(props.line, props.interviewer)
          : "Question in this call"
      }
      note={edited ? "edited" : adds ? ADDED : undefined}
      at={askedAt(turn, props.line)}
      text={text}
      added={added}
      aside={<CopyMessage text={text} kind="question" reveal />}
    >
      {review && edited && turn.heard ? (
        <p className="text-xs">
          {theySaid(props.line?.speakerName, props.interviewer)}: {turn.heard}
        </p>
      ) : null}
      {props.children}
      <MissingPicture turn={turn} review={review} />
    </HeardQuestion>
  );
}

const VOICE_LABEL = {
  audio: "Original audio",
  both: "Audio + transcript",
  microphone: "Microphone audio",
  edited: "Edited text only",
  expired: "Transcript used · full clip unavailable",
  unsupported: "Transcript used · audio unavailable for this connection",
};

/** The question above an answer: the person's bubble, or what was heard. */
export function TurnQuestion(props: QuestionProps) {
  const { turn } = props;
  const text = turn.question || turn.heard || "";
  const pictures = (
    <>
      {turn.voice ? (
        <p className="text-xs text-foreground-soft">
          {VOICE_LABEL[turn.voice]}
        </p>
      ) : null}
      <Pictures {...props} />
    </>
  );
  if (askedBy(turn) === "you")
    return (
      <div className="grid gap-1.5">
        {text ? <ChatQuestion text={text} /> : null}
        <Files files={turn.files ?? []} />
        {pictures}
      </div>
    );
  return (
    <HeardTurn {...props} text={text}>
      {pictures}
    </HeardTurn>
  );
}
