import { ChevronDown, ChevronUp } from "lucide-react";
import type { ReactNode } from "react";
import { HintTip } from "@renderer/components/ui/tooltip";
import { formatTime } from "@renderer/lib/format-date";
import { cn } from "@renderer/lib/utils";
import { QuietButton } from "../shell/quiet-button";
import type { QuestionRoom } from "./answer-room";
import { ADDED } from "./asked-by";

export type Question = {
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

export const about = ({ label, note, at }: Question) =>
  [label, note, formatTime(at)].filter(Boolean).join(" · ");

/** Where that is said, it is what counts: the time would be cut there. */
export const timeOf = ({ note, at }: Question) =>
  note === ADDED ? "" : formatTime(at);

/** Who asked, when, and right after it the buttons, not at the far end of the line. */
export function LabelRow(props: {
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
        <p className="min-w-0 truncate text-xs">
          {question.label}
          {question.note ? " · " + question.note : null}
          {time ? (
            <time dateTime={question.at} className="tabular-nums">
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
            onClick={() => props.setOpen(!open)}
          />
        ) : null}
        {question.aside}
        {question.corner}
      </span>
    </div>
  );
}
