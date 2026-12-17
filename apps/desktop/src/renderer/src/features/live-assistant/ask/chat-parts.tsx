import { AudioLines } from "lucide-react";
import type { ReactNode } from "react";
import { AssistantMarkdown } from "@renderer/components/assistant-markdown";
import { CopyMessage } from "./copy-message";

export function ChatQuestion({
  text,
  fallback,
}: {
  text: string;
  fallback?: string;
}) {
  return (
    <div className="grid min-w-0 justify-items-end">
      <p className="max-w-[92%] whitespace-pre-wrap rounded-2xl rounded-br-sm bg-(--nav-active-surface) px-3 py-2 text-(--nav-active-foreground)">
        {text || fallback}
      </p>
      {text ? <CopyMessage text={text} kind="question" /> : null}
    </div>
  );
}

export function ChatReply({
  answer,
  children,
}: {
  answer: string;
  children: ReactNode;
}) {
  return (
    <div className="call-reply grid min-w-0 max-w-[70ch] gap-1">
      <div className="flex min-w-0 items-start gap-2">
        <span className="grid size-6.5 shrink-0 place-items-center rounded-lg bg-(--primary-fill) text-primary-fill-foreground">
          <AudioLines className="size-4" aria-hidden />
        </span>
        <div className="min-w-0 flex-1 pt-0.5">
          <AssistantMarkdown content={answer} />
        </div>
        {children}
      </div>
      <CopyMessage text={answer} kind="reply" />
    </div>
  );
}

export function SendNote({ children }: { children?: ReactNode }) {
  return (
    <p className="px-1 text-[11.5px] leading-4 text-muted-foreground">
      <strong className="font-semibold text-foreground-soft">AI on send</strong>{" "}
      · Provider charges may apply. {children}
    </p>
  );
}
