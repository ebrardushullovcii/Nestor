import type { ReactNode } from "react";
import { AssistantMarkdown } from "@renderer/components/assistant-markdown";
import { Bubble, BubbleContent } from "@renderer/components/ui/bubble";
import {
  Message,
  MessageContent,
  MessageFooter,
} from "@renderer/components/ui/message";
import { CopyMessage } from "./copy-message";

/** What the person typed: their bubble on the right. */
export function ChatQuestion({ text }: { text: string }) {
  return (
    <Message
      align="end"
      data-asked-by="you"
      className="items-center text-(length:--text-small) leading-5"
    >
      <Bubble align="end" variant="accent" className="max-w-[92%]">
        <BubbleContent className="whitespace-pre-wrap rounded-2xl rounded-br-sm text-(length:--text-small) leading-5">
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
  "text-base leading-6 popup-small:text-sm popup-small:leading-5.5 [&_h3]:[font-size:inherit] [&_p:not([class*=mono])]:[font-size:inherit] [&_p:not([class*=mono])]:[line-height:inherit] [&_p[class*=mono]]:hidden [&_pre]:whitespace-pre-wrap [&_pre]:wrap-anywhere";

/** An answer: plain text under its question. `children` go below it, usually a `ReplyFooter`. */
export function ChatReply({
  answer,
  children,
}: {
  answer: string;
  children?: ReactNode;
}) {
  return (
    <Message className="call-reply">
      <MessageContent className="gap-1">
        <div className={ANSWER_TEXT}>
          <AssistantMarkdown content={answer} />
        </div>
        {children}
      </MessageContent>
    </Message>
  );
}

/** Copy, then any other answer actions, shown on hover or keyboard focus. Their row keeps its place. */
export function ReplyFooter({
  answer,
  children,
}: {
  answer: string;
  children?: ReactNode;
}) {
  return (
    <MessageFooter className="-ml-1 min-h-6 flex-wrap gap-0.5 px-0 font-normal opacity-0 transition-opacity group-focus-within/turn:opacity-100 group-hover/turn:opacity-100 has-[[aria-expanded=true]]:opacity-100">
      <CopyMessage text={answer} kind="reply" />
      {children}
    </MessageFooter>
  );
}
