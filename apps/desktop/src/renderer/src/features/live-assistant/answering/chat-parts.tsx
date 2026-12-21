import { ArrowRightLeft, AudioLines } from "lucide-react";
import type { ReactNode } from "react";
import { cva } from "class-variance-authority";
import { AssistantMarkdown } from "@renderer/components/assistant-markdown";
import { Bubble, BubbleContent } from "@renderer/components/ui/bubble";
import {
  Message,
  MessageAvatar,
  MessageContent,
  MessageFooter,
} from "@renderer/components/ui/message";
import { CopyMessage } from "./copy-message";

export function ChatQuestion({
  text,
  fallback,
}: {
  text: string;
  fallback?: string;
}) {
  return (
    <Message
      align="end"
      className="items-center text-(length:--text-small) leading-5"
    >
      <Bubble align="end" variant="accent" className="max-w-[92%]">
        <BubbleContent className="whitespace-pre-wrap rounded-2xl rounded-br-sm text-(length:--text-small) leading-5">
          {text || fallback}
        </BubbleContent>
      </Bubble>
      {text ? <CopyMessage text={text} kind="question" reveal /> : null}
    </Message>
  );
}

/** An answer with its avatar. `children` go below it, usually a `ReplyFooter`. */
export function ChatReply({
  answer,
  children,
}: {
  answer: string;
  children?: ReactNode;
}) {
  return (
    <Message className="call-reply max-w-[70ch] text-(length:--text-small) leading-5">
      <MessageAvatar className="size-6.5 min-w-6.5 self-start rounded-lg bg-(--primary-fill) text-primary-fill-foreground group-has-data-[slot=message-footer]/message:translate-y-0">
        <AudioLines className="size-4" aria-hidden />
      </MessageAvatar>
      <MessageContent className="gap-1 pt-0.5">
        <AssistantMarkdown content={answer} />
        {children}
      </MessageContent>
    </Message>
  );
}

/** Copy, then any other answer actions, on one quiet row. */
export function ReplyFooter({
  answer,
  children,
}: {
  answer: string;
  children?: ReactNode;
}) {
  return (
    <MessageFooter className="-ml-1 flex-wrap gap-0.5 px-0 font-normal">
      <CopyMessage text={answer} kind="reply" />
      {children}
    </MessageFooter>
  );
}

type Handoff = "pending" | "done" | "failed";
const handoffVariants = cva(
  "flex items-center gap-2 text-xs before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border",
  {
    variants: {
      state: {
        pending: "text-muted-foreground",
        done: "text-muted-foreground",
        failed: "text-destructive",
      },
    },
    defaultVariants: { state: "done" },
  },
);
const HANDOFF_NOTE: Record<Handoff, string> = {
  pending: " · handing over the call…",
  done: "",
  failed: " · its answer failed",
};

/**
 * Where the answer model changed, marked as T3 Code marks a context handoff:
 * the new model received the whole call so far, from the stored transcript.
 */
export function ModelHandoff(props: {
  from: string;
  to: string;
  state: Handoff;
}) {
  return (
    <p
      role="separator"
      data-handoff={props.state}
      title="The whole call so far went to the new model."
      className={handoffVariants({ state: props.state })}
    >
      <ArrowRightLeft aria-hidden className="size-3 shrink-0" />
      <span className="min-w-0 truncate">
        {props.from} → {props.to}
        {HANDOFF_NOTE[props.state]}
      </span>
    </p>
  );
}

export function SendNote({ children }: { children?: ReactNode }) {
  return (
    <p className="px-1 text-xs leading-4 text-muted-foreground">
      <strong className="font-semibold text-foreground-soft">AI on send</strong>{" "}
      · Provider charges may apply. {children}
    </p>
  );
}
