import { ChevronDown, ChevronUp } from "lucide-react";
import {
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Bubble, BubbleContent } from "@renderer/components/ui/bubble";
import { Button } from "@renderer/components/ui/button";
import { Message } from "@renderer/components/ui/message";
import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/utils";
import { formatTime } from "@renderer/lib/format-date";

/** Whether some of the text is above the box's edge, checked again as either changes. */
function useClipped(text: RefObject<HTMLSpanElement | null>, shown: string) {
  const [clipped, setClipped] = useState(false);
  useLayoutEffect(() => {
    const node = text.current;
    const box = node?.parentElement;
    if (!node || !box) return;
    const measure = () => setClipped(node.offsetHeight > box.clientHeight + 2);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    observer.observe(box);
    return () => observer.disconnect();
  }, [text, shown]);
  return clipped;
}

/**
 * They ask at the end, so a long set-up is cut at its start. One line in a
 * short popup, so the answer stays readable.
 */
function Words(props: {
  inner: RefObject<HTMLSpanElement | null>;
  text: string;
  open: boolean;
  clipped: boolean;
  waiting: boolean | undefined;
}) {
  const cut = "max-h-[3lh] justify-end overflow-hidden popup-short:max-h-[1lh]";
  return (
    <span
      className={cn(
        "flex",
        // As large as an answer, and heavier.
        props.waiting &&
          "text-base leading-6 font-semibold text-foreground popup-small:text-sm popup-small:leading-5.5 popup-short:leading-5",
      )}
    >
      {props.clipped && !props.open ? <span aria-hidden>…&nbsp;</span> : null}
      <span
        className={cn(
          "flex min-w-0 flex-1 flex-col whitespace-pre-wrap",
          props.open ? "max-h-40 overflow-y-auto" : cut,
        )}
      >
        <span ref={props.inner}>{props.text}</span>
      </span>
    </span>
  );
}

type Question = {
  label: string;
  /** Said after the label: when it was heard, or what to check. */
  at?: string | undefined;
  note?: string | undefined;
  text: string;
  /** Not answered yet. */
  waiting?: boolean;
  /** One line until it is opened. What is `group-data-brief/heard:hidden` waits too. */
  brief?: boolean;
  /** Buttons at the end of the label's row. */
  aside?: ReactNode;
  children?: ReactNode;
};

const about = ({ label, note, at }: Question) =>
  [label, note, formatTime(at)].filter(Boolean).join(" · ");

/** The question in one line, by its end like above. Pressed, it opens. */
function Line({ question, open }: { question: Question; open: () => void }) {
  return (
    <HintTip content={"Show the whole question · " + about(question)}>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        aria-expanded={false}
        className="-ml-2 min-w-0 flex-1 justify-start px-2 text-sm *:min-w-0 font-semibold text-foreground hover:bg-primary/10 active:bg-primary/10"
        onClick={open}
      >
        <span dir="rtl" className="min-w-0 truncate">
          <bdi dir="ltr">{question.text}</bdi>
        </span>
        <ChevronDown className="size-3.5 popup-small:hidden" />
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
  const time = formatTime(question.at);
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

/**
 * A question from the call: a tinted box on the left, across the full width, so
 * it is neither the person's own bubble nor the answer below it. Quiet once it
 * is answered; while it waits, the first thing to see.
 */
export function HeardQuestion(props: Question) {
  const words = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const line = !!props.brief && !open;
  const text = line ? "" : props.text;
  const clipped = useClipped(words, text);
  return (
    <Message data-asked-by="heard">
      <Bubble
        variant={props.waiting ? "accent" : "muted"}
        className="w-full max-w-full"
      >
        <BubbleContent
          data-brief={line || undefined}
          className="group/heard grid w-full gap-0.5 rounded-(--radius-small) rounded-l-none border-0 border-l-2 border-l-primary px-2.5 py-1.5 text-(length:--text-small) leading-5 text-foreground-soft data-brief:flex data-brief:items-center data-brief:gap-2 popup-short:py-0.5"
        >
          {line ? (
            <Line question={props} open={() => setOpen(true)} />
          ) : (
            <LabelRow
              question={props}
              long={clipped || open}
              open={open}
              setOpen={setOpen}
            />
          )}
          {text ? (
            <Words
              inner={words}
              text={text}
              open={open}
              clipped={clipped}
              waiting={props.waiting}
            />
          ) : null}
          {props.children}
        </BubbleContent>
      </Bubble>
    </Message>
  );
}
