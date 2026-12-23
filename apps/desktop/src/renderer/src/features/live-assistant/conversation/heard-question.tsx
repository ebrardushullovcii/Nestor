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

/**
 * A question from the call: a tinted box on the left, across the full width, so
 * it is neither the person's own bubble nor the answer below it. Quiet once it
 * is answered; while it waits, the first thing to see.
 */
export function HeardQuestion(props: {
  label: string;
  /** Said after the label: when it was heard, or what to check. */
  at?: string | undefined;
  note?: string | undefined;
  text: string;
  /** Not answered yet. */
  waiting?: boolean;
  /** Buttons at the end of the label's row. */
  aside?: ReactNode;
  children?: ReactNode;
}) {
  const words = useRef<HTMLSpanElement>(null);
  const clipped = useClipped(words, props.text);
  const [open, setOpen] = useState(false);
  const time = formatTime(props.at);
  const Icon = open ? ChevronUp : ChevronDown;
  return (
    <Message data-asked-by="heard">
      <Bubble
        variant={props.waiting ? "accent" : "muted"}
        className="w-full max-w-full"
      >
        <BubbleContent className="grid w-full gap-0.5 rounded-(--radius-small) rounded-l-none border-0 border-l-2 border-l-primary px-2.5 py-1.5 text-(length:--text-small) leading-5 text-foreground-soft popup-short:py-0.5">
          <div
            className={cn(
              "flex min-h-6 min-w-0 items-center gap-1",
              // Being edited: a short popup needs the room for the words.
              !props.text && "popup-short:hidden",
            )}
          >
            <HintTip
              content={[props.label, props.note, time]
                .filter(Boolean)
                .join(" · ")}
            >
              <p className="min-w-0 flex-1 truncate text-xs">
                <span className={props.waiting ? undefined : "font-semibold"}>
                  {props.label}
                </span>
                {props.note ? " · " + props.note : null}
                {time ? (
                  <time dateTime={props.at} className="tabular-nums">
                    {" · " + time}
                  </time>
                ) : null}
              </p>
            </HintTip>
            {props.aside}
            {clipped || open ? (
              <HintTip content={open ? "Show less" : "Show the whole question"}>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-expanded={open}
                  aria-label={open ? "Show less" : "Show the whole question"}
                  onClick={() => setOpen(!open)}
                >
                  <Icon />
                </Button>
              </HintTip>
            ) : null}
          </div>
          {props.text ? (
            <Words
              inner={words}
              text={props.text}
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
