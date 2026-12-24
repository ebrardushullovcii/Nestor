import { ChevronDown, ChevronUp } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Bubble, BubbleContent } from "@renderer/components/ui/bubble";
import { Button } from "@renderer/components/ui/button";
import { Message } from "@renderer/components/ui/message";
import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/utils";
import { formatTime } from "@renderer/lib/format-date";
import type { QuestionRoom } from "./answer-room";
import { ADDED } from "./asked-by";
import { CutText, OneLine, useCut } from "./cut-text";

/** As much of it as there is room for, from its beginning. Opened, the rest scrolls in here. */
function Words(props: {
  cut: ReturnType<typeof useCut>;
  text: string;
  open: boolean;
  /** Its height follows the room. */
  fitted: boolean;
  waiting: boolean | undefined;
}) {
  const { words, end } = props.cut;
  return (
    <span
      className={cn(
        "flex",
        // As large as an answer, and heavier.
        props.waiting &&
          "text-base leading-6 font-semibold text-foreground popup-small:text-sm popup-small:leading-5.5 popup-short:leading-5",
      )}
    >
      <CutText
        words={words}
        end={props.open ? null : end}
        text={props.text}
        className={
          props.open
            ? cn(
                "overflow-y-auto scroll-edge-shadow [--scroll-edge-inset:0px]",
                !props.fitted && "max-h-40",
              )
            : cn(
                "overflow-hidden",
                !props.fitted && "max-h-[3lh] popup-short:max-h-[1lh]",
              )
        }
      />
    </span>
  );
}

type Question = {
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
   * While it is not answered. Without room for its card it shows only its
   * beginning until it is opened. In one row, what is
   * `group-data-brief/heard:hidden` waits too.
   */
  room?: QuestionRoom;
  /** Only "Answer" follows: over two lines it stands beside them where both fit. */
  onlyAnswer?: boolean;
  /** Buttons at the end of the label's row. */
  aside?: ReactNode;
  children?: ReactNode;
};

/** All of it once it is opened. */
const wordsOf = ({ added, text }: Question, open?: boolean) =>
  added && !open ? "… " + added : text;

const about = ({ label, note, at }: Question) =>
  [label, note, formatTime(at)].filter(Boolean).join(" · ");

/** Where that is said, it is what counts: the time would be cut there. */
const timeOf = ({ note, at }: Question) =>
  note === ADDED ? "" : formatTime(at);

/** Its beginning: over the buttons two lines, in a row one, or two in a small popup. Pressed, it opens. */
function Line(props: { question: Question; row: boolean; open: () => void }) {
  const { question, row } = props;
  const { waiting } = question;
  return (
    <HintTip content={"Show the whole question · " + about(question)}>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        aria-expanded={false}
        className={cn(
          "-ml-2 min-w-0 flex-1 group-data-beside/heard:basis-72 justify-start px-2 text-sm *:min-w-0 text-foreground popup-small:px-1.5 hover:bg-primary/10 active:bg-primary/10",
          waiting ? "font-semibold popup-small:h-auto" : "h-auto font-normal",
          !row && "h-auto",
          (!row || !waiting) && "py-0.5",
          "popup-small:py-0.5",
        )}
        onClick={props.open}
      >
        <span className="grid flex-1 text-left">
          {waiting ? null : (
            <span className="truncate text-xs leading-4 text-foreground-soft">
              {[question.label, timeOf(question)].filter(Boolean).join(" · ")}
            </span>
          )}
          <OneLine
            text={wordsOf(question)}
            className={cn(
              "leading-5 popup-small:leading-4.5",
              row ? waiting && "popup-small:max-h-[2lh]" : "max-h-[2lh]",
            )}
          />
        </span>
        <ChevronDown className="size-3.5" />
      </Button>
    </HintTip>
  );
}

/** Who asked, when, and the buttons beside it. */
function LabelRow(props: {
  question: Question;
  /** There is more to read than fits, or all of it is shown. */
  long: boolean;
  open: boolean;
  setOpen: (open: boolean) => void;
}) {
  const { question, open } = props;
  const time = timeOf(question);
  const Icon = open ? ChevronUp : ChevronDown;
  const does = open ? "Show less" : "Show the whole question";
  return (
    <div
      className={cn(
        "flex min-h-6 min-w-0 items-center gap-1",
        // Being edited: a short popup needs the room for the words.
        !question.text && "popup-short:hidden",
      )}
    >
      <HintTip content={about(question)}>
        <p className="min-w-0 flex-1 truncate text-xs">
          <span className={question.waiting ? undefined : "font-semibold"}>
            {question.label}
          </span>
          {question.note ? " · " + question.note : null}
          {time ? (
            <time dateTime={question.at} className="tabular-nums">
              {" · " + time}
            </time>
          ) : null}
        </p>
      </HintTip>
      {question.aside}
      {props.long ? (
        <HintTip content={does}>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-expanded={open}
            aria-label={does}
            onClick={() => props.setOpen(!open)}
          >
            <Icon />
          </Button>
        </HintTip>
      ) : null}
    </div>
  );
}

/** How its text and buttons stand together, for the styles of both. */
const looksOf = (form: QuestionRoom["form"], onlyAnswer?: boolean) => ({
  "data-brief": form === "row" || undefined,
  "data-beside": (form === "lines" && onlyAnswer) || undefined,
});

/**
 * A question from the call: a tinted box on the left, across the full width, so
 * it is neither the person's own bubble nor the answer below it. Quiet once it
 * is answered or a newer one waits.
 */
export function HeardQuestion(props: Question) {
  const [open, setOpen] = useState(false);
  const { room } = props;
  const form = open || !room ? "card" : room.form;
  const line = form !== "card";
  const row = form === "row";
  const text = line ? "" : wordsOf(props, open);
  const cut = useCut(text, room && (open ? room.opened : room.tall));
  return (
    <Message data-asked-by="heard">
      <Bubble
        variant={props.waiting ? "accent" : "muted"}
        className="w-full max-w-full"
      >
        <BubbleContent
          {...looksOf(form, props.onlyAnswer)}
          className="group/heard grid w-full gap-0.5 rounded-(--radius-small) rounded-l-none border-0 border-l-2 border-l-primary px-2.5 py-1.5 text-(length:--text-small) leading-5 text-foreground-soft data-brief:flex data-brief:items-center data-brief:gap-2 data-beside:flex data-beside:flex-wrap data-beside:items-center data-beside:gap-2 popup-short:gap-y-0.5 popup-short:pt-0.5"
        >
          {line ? (
            <Line question={props} row={row} open={() => setOpen(true)} />
          ) : (
            <LabelRow
              question={props}
              long={cut.end !== null || open || text !== props.text}
              open={open}
              setOpen={setOpen}
            />
          )}
          {text ? (
            <Words
              cut={cut}
              text={text}
              open={open}
              fitted={!!room}
              waiting={props.waiting}
            />
          ) : null}
          {props.children}
        </BubbleContent>
      </Bubble>
    </Message>
  );
}
