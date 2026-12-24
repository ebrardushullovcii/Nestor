import type { ReactNode } from "react";
import { AssistantMarkdown } from "@renderer/components/assistant-markdown";
import type { MarkdownEnding } from "@renderer/components/markdown-content";
import { Bubble, BubbleContent } from "@renderer/components/ui/bubble";
import {
  Message,
  MessageContent,
  MessageFooter,
} from "@renderer/components/ui/message";
import { cn } from "@renderer/lib/utils";
import { CopyMessage } from "./copy-message";

/** What the person typed: their bubble on the right. Green is only for a question that waits. */
export function ChatQuestion({ text }: { text: string }) {
  return (
    <Message
      align="end"
      data-asked-by="you"
      className="items-center text-(length:--text-small) leading-5"
    >
      <Bubble
        align="end"
        variant="muted"
        className="max-w-[92%] dark:data-[variant=muted]:*:data-[slot=bubble-content]:bg-accent"
      >
        <BubbleContent className="reading-text whitespace-pre-wrap rounded-2xl rounded-br-sm text-(length:--text-small) leading-5">
          <span className="sr-only">You asked: </span>
          {text}
        </BubbleContent>
      </Bubble>
      <CopyMessage text={text} kind="question" reveal />
    </Message>
  );
}

/** The strongest text on the screen; a small popup keeps more words in view. Code wraps: nobody scrolls sideways mid-call. */
export const ANSWER_TEXT =
  "reading-text text-base leading-6 popup-small:text-sm popup-small:leading-5.5 [&_h3]:[font-size:inherit] [&_p:not([class*=mono])]:[font-size:inherit] [&_p:not([class*=mono])]:[line-height:inherit] [&_p[class*=mono]]:hidden [&_pre]:whitespace-pre-wrap [&_pre]:wrap-anywhere";

/** An answer: plain text under its question. `children` go below it, usually a `ReplyFooter`. */
export function ChatReply({
  answer,
  ending,
  children,
}: {
  answer: string;
  ending?: MarkdownEnding | undefined;
  children?: ReactNode;
}) {
  return (
    <Message className="call-reply">
      <MessageContent className="gap-1">
        <div className={ANSWER_TEXT}>
          <AssistantMarkdown content={answer} ending={ending} />
        </div>
        {children}
      </MessageContent>
    </Message>
  );
}

/** Below what there is of an answer that ended early. */
export function Stopped({
  children = "Stopped",
}: {
  children?: string | undefined;
}) {
  return <p className="text-xs text-muted-foreground">{children}</p>;
}

/** Under an answer whose words are still coming, in the row its buttons get. */
export function Writing() {
  return (
    <span className="flex min-h-6 shrink-0 items-center gap-1.5 text-(length:--text-small) text-foreground-soft">
      <span
        aria-hidden
        className="size-2 animate-pulse rounded-full bg-primary motion-reduce:animate-none"
      />
      Writing…
    </span>
  );
}

/** Copy, then any other answer actions, shown on hover or keyboard focus. Their row keeps its place. */
export function ReplyFooter({
  answer,
  writing,
  children,
}: {
  answer: string;
  /** More words are coming: says so, first in the row until the buttons are wanted. */
  writing?: boolean;
  children?: ReactNode;
}) {
  return (
    <MessageFooter className="min-h-6 gap-1 px-0 font-normal">
      <div
        className={cn(
          "-ml-1 flex min-w-0 flex-wrap items-center gap-0.5 opacity-0 transition-opacity group-focus-within/turn:opacity-100 group-hover/turn:opacity-100 has-[[aria-expanded=true]]:opacity-100",
          writing &&
            "ml-0 w-0 flex-nowrap overflow-hidden group-focus-within/turn:-ml-1 group-focus-within/turn:w-auto group-focus-within/turn:overflow-visible group-hover/turn:-ml-1 group-hover/turn:w-auto group-hover/turn:overflow-visible",
        )}
      >
        <CopyMessage text={answer} kind="reply" />
        {children}
      </div>
      {writing ? <Writing /> : null}
    </MessageFooter>
  );
}
