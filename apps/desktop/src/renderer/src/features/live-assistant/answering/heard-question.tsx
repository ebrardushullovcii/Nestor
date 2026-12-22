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
import { clockTime } from "../shell/clock-time";

/** Whether two lines cut the text off, checked again as the width changes. */
function useClipped(text: RefObject<HTMLParagraphElement | null>) {
  const [clipped, setClipped] = useState(false);
  useLayoutEffect(() => {
    const node = text.current;
    if (!node) return;
    const measure = () => setClipped(node.scrollHeight > node.clientHeight + 2);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [text]);
  return clipped;
}

function QuestionText(props: {
  text: string;
  open: boolean;
  latest: boolean;
  clamp: string;
}) {
  if (props.open)
    return (
      <span className="block max-h-40 overflow-y-auto whitespace-pre-wrap">
        {props.text}
      </span>
    );
  // Speech still coming in keeps its last words in view, not its first.
  return props.latest ? (
    <span className="flex max-h-10 flex-col justify-end overflow-hidden">
      <span>{props.text}</span>
    </span>
  ) : (
    <span className={props.clamp}>{props.text}</span>
  );
}

/**
 * A question from the call: a quiet tinted box on the left, across the full
 * width, so it is neither the person's own bubble nor the answer below it.
 */
export function HeardQuestion(props: {
  label: string;
  /** Said after the label: when it was heard, or what to check. */
  at?: string | undefined;
  note?: string | undefined;
  text: string;
  /** They are still talking, so the end matters more than the start. */
  latest?: boolean;
  /** Not answered yet: one line in a short popup, so the last answer stays readable. */
  waiting?: boolean;
  /** Buttons at the end of the label's row. */
  aside?: ReactNode;
  children?: ReactNode;
}) {
  const probe = useRef<HTMLParagraphElement>(null);
  const clipped = useClipped(probe);
  const [open, setOpen] = useState(false);
  const time = clockTime(props.at);
  const clamp = props.waiting
    ? "line-clamp-2 popup-short:line-clamp-1"
    : "line-clamp-2";
  const Icon = open ? ChevronUp : ChevronDown;
  return (
    <Message data-asked-by="heard">
      <Bubble variant="muted" className="w-full max-w-full">
        <BubbleContent className="grid w-full gap-0.5 rounded-(--radius-small) border-0 border-l-2 border-l-primary px-2.5 py-1.5 text-(length:--text-small) leading-5 text-foreground-soft">
          <div
            className={cn(
              "flex min-h-6 min-w-0 items-center gap-1",
              // Being edited: a short popup needs the room for the words.
              !props.text && "popup-short:hidden",
            )}
          >
            <p className="min-w-0 flex-1 truncate text-xs">
              <span className="font-semibold">{props.label}</span>
              {props.note ? " · " + props.note : null}
              {time ? (
                <time dateTime={props.at} className="tabular-nums">
                  {" · " + time}
                </time>
              ) : null}
            </p>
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
            <div className="relative">
              <QuestionText
                text={props.text}
                open={open}
                latest={!!props.latest}
                clamp={clamp}
              />
              {/* Measures the clamp even while the text is shown in full. */}
              <p
                ref={probe}
                aria-hidden
                className={cn(
                  "pointer-events-none invisible absolute inset-x-0 top-0 text-(length:--text-small) leading-5",
                  clamp,
                )}
              >
                {props.text}
              </p>
            </div>
          ) : null}
          {props.children}
        </BubbleContent>
      </Bubble>
    </Message>
  );
}
