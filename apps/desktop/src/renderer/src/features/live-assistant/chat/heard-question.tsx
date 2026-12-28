import { ChevronDown, ChevronUp } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Bubble, BubbleContent } from "@renderer/components/ui/bubble";
import { Button } from "@renderer/components/ui/button";
import { Message } from "@renderer/components/ui/message";
import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/utils";
import { formatTime } from "@renderer/lib/format-date";
import { Problem } from "../shared/attempt";
import { cursorGoesOn } from "../ask/cursor";
import { CutText, useCut } from "./cut-text";
import { QuietButton } from "../shared/quiet-button";
import type { QuestionRoom } from "../questions/question-room";
import { ADDED } from "./asked-by";

/** All of it once it is opened. */
const wordsOf = ({ added, text }: Question, open?: boolean) =>
  added && !open ? "… " + added : text;

/** No room for its card: as many lines as there is room for, or one under its label. Pressed, it opens. */
function Line(props: { question: Question; open: () => void }) {
  const { question } = props;
  const { waiting, behind, room } = question;
  const text = wordsOf(question);
  const { words, end } = useCut(text, room?.tall);
  const more = behind ? ` · ${behind} earlier waiting` : "";
  return (
    <HintTip content={"Show the whole question · " + about(question) + more}>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        aria-expanded={false}
        className={cn(
          "-mx-1.5 h-auto min-h-6 min-w-0 w-[calc(100%+0.75rem)] justify-start px-1.5 py-0 text-sm *:w-full *:min-w-0 text-foreground group-data-beside/words:mr-0 group-data-beside/words:w-auto group-data-beside/words:min-h-8 group-data-beside/words:flex-1 hover:bg-primary/10 active:bg-primary/10",
          waiting ? "font-semibold" : "font-normal",
        )}
        onClick={props.open}
      >
        <span className="grid flex-1 text-left">
          {waiting ? null : (
            <span className="truncate text-xs leading-4 text-foreground-soft">
              {[question.label, timeOf(question)].filter(Boolean).join(" · ")}
            </span>
          )}
          <CutText
            words={words}
            end={end}
            text={text}
            className="reading-text overflow-hidden text-sm leading-5 popup-small:leading-4.5"
          />
        </span>
        {question.behind ? (
          <span className="text-xs font-normal text-foreground-soft">
            +{question.behind}
          </span>
        ) : null}
        <ChevronDown className="size-3.5" />
      </Button>
    </HintTip>
  );
}

/** How much height its words may take. */
function wordsRoom(open: boolean, fitted: boolean) {
  if (open)
    return cn(
      "overflow-y-auto scroll-edge-shadow [--scroll-edge-inset:0px]",
      !fitted && "max-h-40",
    );
  // Answered: in a small popup the room is for the answer. The same whether or not
  // another question waits, or the answer being read would jump when one comes.
  return cn(
    "overflow-hidden",
    !fitted && "max-h-[3lh] popup-compact:max-h-[2lh] popup-short:max-h-[1lh]",
  );
}

/** More than two or three lines: as heavy as a short one it would be a wall. */
const LONG = 110;
/** What waits is as large as an answer, and heavier. */
const sizeOf = (text: string, waiting: boolean | undefined) =>
  !waiting
    ? "text-(length:--text-small) leading-5"
    : text.length > LONG
      ? "text-sm leading-5 font-medium"
      : "text-base leading-6 font-semibold popup-small:text-sm popup-small:leading-5.5 popup-short:leading-5";

/** The words and the button that answers them: beside them or below, never among them. */
function WordsRow(props: {
  /** Under the label, with the quiet buttons at its end. */
  labelled?: boolean;
  words: ReactNode;
  answer: ReactNode;
  /** Opens and closes them, at their end while the button is below. */
  more?: ReactNode;
}) {
  const { labelled, words, answer, more } = props;
  return (
    <div
      data-words
      className={cn(
        "group/words relative min-w-0 text-foreground data-beside:flex data-beside:items-end data-beside:gap-2",
        // As tall as this with one line, so its button keeps away from the corner above it.
        labelled &&
          "data-beside:min-h-[calc(2.375rem+max(0px,-1*var(--level)))]",
      )}
    >
      {words}
      {answer ? more : null}
      {answer ? (
        <div
          data-answer
          className={cn(
            // Right after a short question, not at the far end of its line.
            "ml-auto flex w-fit max-w-full flex-wrap items-center justify-end gap-x-2 gap-y-1.5 group-data-beside/words:ml-0 group-data-beside/words:shrink-0",
            labelled && "has-data-wide:w-full",
            words &&
              "mt-2 group-data-beside/words:mt-0 group-data-beside/words:mb-[max(0px,calc(-1*var(--level)))]",
          )}
        >
          {answer}
        </div>
      ) : null}
    </div>
  );
}

/** Its label with the quiet buttons at the end of that line, and what is wrong, over its words and the button. */
function Card(props: {
  question: Question;
  open: boolean;
  setOpen: (open: boolean) => void;
}) {
  const { question, open } = props;
  const { answer, room, problem = "", waiting } = question;
  const text = wordsOf(question, open);
  const { words, end } = useCut(text, open ? room?.opened : room?.tall);
  const more = !!text && (open || end !== null || text !== question.text);
  return (
    <>
      <LabelRow
        question={question}
        long={more}
        open={open}
        setOpen={props.setOpen}
      />
      <Problem text={problem} />
      <WordsRow
        labelled
        answer={answer}
        more={
          more ? (
            <Button
              type="button"
              size="xs"
              variant="link"
              className={DOWN_THERE}
              aria-expanded={open}
              onClick={() => props.setOpen(!open)}
            >
              {open ? "Show less" : "Show all"}
            </Button>
          ) : null
        }
        words={
          text ? (
            <CutText
              words={words}
              end={open ? null : end}
              text={text}
              className={cn(
                "reading-text group-data-beside/words:my-[max(0px,var(--level))] group-data-beside/words:flex-initial",
                sizeOf(text, waiting),
                wordsRoom(open, !!room),
              )}
            />
          ) : null
        }
      />
    </>
  );
}

/** Follow the last complete line as the recognizer revises the sentence. */
function LiveWords({ question }: { question: Question }) {
  const words = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = words.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [question.text]);
  return (
    <>
      <span
        className="truncate text-xs text-foreground-soft popup-short:hidden"
        title={question.label}
      >
        {question.label}
      </span>
      <div
        ref={words}
        aria-label="Live caption"
        title={question.text}
        className="reading-text max-h-[3lh] overflow-y-auto text-foreground [overflow-wrap:anywhere] popup-short:max-h-[2lh]"
      >
        {question.text}
      </div>
    </>
  );
}

/**
 * A question from the call: a tinted box across the full width, so it is
 * neither the person's own bubble nor the answer below it. Only the newest that
 * waits has the green edge; the others are quiet.
 */
export function HeardQuestion(props: Question) {
  const [open, setOpen] = useState(false);
  const { room, problem } = props;
  const row = room?.form === "row" && !open && !problem;
  return (
    <Message data-asked-by="heard">
      <Bubble
        variant={props.waiting ? "accent" : "muted"}
        className="w-full max-w-full data-[variant=muted]:*:data-[slot=bubble-content]:bg-accent"
      >
        <BubbleContent
          ref={cursorGoesOn}
          data-brief={row || undefined}
          className={cn(
            "group/heard grid w-full gap-0.5 rounded-(--radius-button) border px-2.5 py-1.5 text-(length:--text-small) leading-5 text-foreground-soft popup-short:py-1",
            props.waiting ? "border-primary/60" : "border-transparent",
            props.answer && !row && "px-3 pt-2 pb-3 popup-short:pb-2",
          )}
        >
          {props.live ? (
            <LiveWords question={props} />
          ) : row ? (
            <WordsRow
              answer={props.answer}
              words={<Line question={props} open={() => setOpen(true)} />}
            />
          ) : (
            <Card question={props} open={open} setOpen={setOpen} />
          )}
          {props.children}
        </BubbleContent>
      </Bubble>
    </Message>
  );
}

type Question = {
  live?: boolean;
  label: string;
  /** Said after the label: when it was heard, or what to check. */
  at?: string | undefined;
  note?: string | undefined;
  text: string;
  /** Only this of it is new. The rest was answered above, and shows once it is opened. */
  added?: string | undefined;
  /** Not answered yet, and nothing newer is: the first thing to see. */
  waiting?: boolean;
  /**
   * While it is not answered. In one row, what is
   * `group-data-brief/heard:hidden` waits until it is opened.
   */
  room?: QuestionRoom;
  /** Why it couldn't go out. It has to be read, so then the card takes its room. */
  problem?: string;
  /** How many older ones wait and aren't shown. */
  behind?: number;
  /** After the arrow that opens it. Can keep its place while it isn't seen. */
  aside?: ReactNode;
  /** After that: what else can be done with it. */
  corner?: ReactNode;
  /** The button that answers it, always at the bottom right. */
  answer?: ReactNode;
  children?: ReactNode;
};

const about = ({ label, note, at }: Question) =>
  [label, note, formatTime(at)].filter(Boolean).join(" · ");

/** Where that is said, it is what counts: the time would be cut there. */
const timeOf = ({ note, at }: Question) =>
  note === ADDED ? "" : formatTime(at);

/** Beside or among what answers it there is no room below for "Show all". */
const UP_HERE =
  "hidden group-has-[:is([data-beside],[data-wide])]/heard:inline-flex";
const DOWN_THERE =
  "absolute bottom-1 left-0 px-0 group-has-[:is([data-beside],[data-wide])]/heard:hidden";

/** Who asked, when, and right after it the buttons, not at the far end of the line. */
function LabelRow(props: {
  question: Question;
  /** There is more to read than fits, or all of it is shown. */
  long: boolean;
  open: boolean;
  setOpen: (open: boolean) => void;
}) {
  const { question, open } = props;
  const time = timeOf(question);
  return (
    <div
      className={cn(
        "flex min-h-6 min-w-0 items-center gap-1",
        // Being edited: a short popup needs the room for the words.
        !question.text && "popup-short:hidden",
      )}
    >
      <HintTip content={about(question)}>
        {/* A time that has no room goes to the line below, out of sight: never half of it. */}
        <p className="flex h-4 min-w-0 flex-wrap overflow-hidden text-xs leading-4">
          <span className="max-w-full truncate">
            {question.label}
            {question.note ? " · " + question.note : null}
          </span>
          {time ? (
            <time
              dateTime={question.at}
              className="whitespace-pre tabular-nums"
            >
              {" · " + time}
            </time>
          ) : null}
        </p>
      </HintTip>
      <span className="flex shrink-0 items-center">
        {props.long ? (
          <QuietButton
            icon={open ? ChevronUp : ChevronDown}
            aria-expanded={open}
            aria-label={open ? "Show less" : "Show the whole question"}
            // At the end of the words, where there is room for it in words.
            className={question.answer ? UP_HERE : undefined}
            onClick={() => props.setOpen(!open)}
          />
        ) : null}
        {question.aside}
        {question.corner}
      </span>
    </div>
  );
}
