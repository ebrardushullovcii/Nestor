import type { AssistantMessage } from "@nestor/contracts";
import { AssistantMarkdown } from "@renderer/components/assistant-markdown";
import { cn } from "@renderer/lib/cn";
import { ArrowDown, Check, Copy, LoaderCircle } from "lucide-react";
import { useState } from "react";
import { AssistantMessageParts } from "./assistant-message-parts";
import type { AssistantPartActions } from "./assistant-part-actions";
import type { useAssistantConversation } from "./use-assistant-conversation";

import type {
  useAssistantThreadScroll,
  useThreadPosition,
} from "./use-assistant-thread-scroll";

export function AssistantThread({
  conversation,
  running,
  scroll,
  position,
  actions,
  matchId,
  starters,
  start,
}: {
  conversation: ReturnType<typeof useAssistantConversation>;
  running: boolean;
  scroll: ReturnType<typeof useAssistantThreadScroll>;
  position: ReturnType<typeof useThreadPosition>;
  actions: AssistantPartActions;
  matchId: string | undefined;
  starters: string[];
  start: (starter: string) => void;
}) {
  const { state, available } = conversation;
  const { onScroll, scrollToBottom } = scroll;
  const { threadRef, atBottom, hasUnseen, setAtBottom } = position;
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const pending = new Set(state.pendingMessageIds);

  return (
    <>
      <div
        aria-live="off"
        className="relative min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto px-3 pb-3"
        data-assistant-thread
        onScroll={onScroll}
        ref={threadRef}
      >
        <div
          aria-hidden="true"
          className="pointer-events-none sticky top-0 z-10 -mx-3 h-3 bg-background transition-shadow duration-(--duration-fast)"
          data-assistant-thread-edge
        />
        {!available ? (
          <p className="text-(length:--text-small) text-muted-foreground">
            The assistant is not available in this window.
          </p>
        ) : state.loading ? (
          <p className="flex items-center gap-2 text-(length:--text-small) text-muted-foreground">
            <LoaderCircle
              aria-hidden="true"
              className="size-3.5 animate-spin motion-reduce:animate-none"
            />
            Loading
          </p>
        ) : state.messages.length === 0 && !running ? (
          <AssistantEmptyThread
            starters={starters}
            disabled={Boolean(state.status && !state.status.available)}
            start={start}
          />
        ) : (
          <ol className="grid gap-4">
            {state.messages.map((message) => (
              <AssistantThreadMessage
                key={message.id}
                message={message}
                highlighted={matchId === message.id}
                actions={actions}
                awaitingRead={pending.has(message.id)}
                copiedId={copiedId}
                setCopiedId={setCopiedId}
              />
            ))}
            {running ? (
              <li className="grid gap-2" data-assistant-live-turn>
                {state.progress.map((note, index) => (
                  <p
                    className="text-(length:--text-small) italic text-muted-foreground"
                    key={`${note}_${index}`}
                  >
                    {note}
                  </p>
                ))}
                {state.draftText ? (
                  <AssistantMarkdown content={state.draftText} />
                ) : null}
              </li>
            ) : null}
          </ol>
        )}
      </div>
      {!atBottom ? (
        <div
          className="flex shrink-0 justify-center border-t border-(--surface-panel-shell-border)/60 bg-background px-3 py-1.5"
          data-assistant-jump-slot
        >
          <button
            className="flex items-center gap-1 rounded-full border border-(--control-border) bg-(--surface-panel) px-3 py-1 text-xs shadow-sm outline-none hover:bg-secondary focus-ring"
            onClick={() => {
              setAtBottom(true);
              scrollToBottom("smooth");
            }}
            type="button"
          >
            <ArrowDown aria-hidden="true" className="size-3" />
            {hasUnseen ? "New messages" : "Jump to latest"}
          </button>
        </div>
      ) : null}
    </>
  );
}

function AssistantEmptyThread({
  starters,
  disabled,
  start,
}: {
  starters: string[];
  disabled: boolean;
  start: (starter: string) => void;
}) {
  return (
    <div className="grid gap-3" data-assistant-empty>
      <p className="text-muted-foreground">
        Ask about anything in Job Finder, or ask me to do it: change your
        profile, work on a resume, find and shortlist jobs, apply, or update
        your tracking.
      </p>
      <div className="grid gap-1.5" data-assistant-starters>
        {starters.map((starter) => (
          <button
            // A field-radius chip: a starter that wraps to two lines
            // stays a calm box, never a stretched capsule.
            className="w-full rounded-(--radius-field) border border-(--control-border) bg-(--surface-panel) px-3 py-1.5 text-left text-(length:--text-small) outline-none transition-colors duration-(--duration-fast) hover:border-(--control-border-hover) hover:bg-accent focus-ring disabled:cursor-not-allowed disabled:text-foreground-soft disabled:hover:border-(--control-border) disabled:hover:bg-(--surface-panel)"
            // While the AI service is unreachable (the banner above
            // says so) a starter could only fail; it comes back
            // when the service does.
            disabled={disabled}
            key={starter}
            onClick={() => start(starter)}
            type="button"
          >
            {starter}
          </button>
        ))}
      </div>
    </div>
  );
}

function AssistantThreadMessage({
  message,
  highlighted,
  actions,
  awaitingRead,
  copiedId,
  setCopiedId,
}: {
  message: AssistantMessage;
  highlighted: boolean;
  actions: AssistantPartActions;
  awaitingRead: boolean;
  copiedId: string | null;
  setCopiedId: (id: string) => void;
}) {
  const isUser = message.role === "user" && message.origin !== "host";
  if (message.role === "user" && message.origin === "host") return null;
  return (
    <li
      className={cn(
        "group/message grid gap-1",
        isUser ? "justify-items-end" : "justify-items-stretch",
        highlighted &&
          "rounded-(--radius-field) outline outline-2 outline-ring/60",
      )}
      data-assistant-message={message.id}
      data-assistant-role={message.role}
      key={message.id}
    >
      <div
        className={cn(
          "min-w-0",
          isUser
            ? "max-w-[88%] rounded-(--radius-panel) rounded-br-(--radius-small) bg-primary/8 px-3 py-2"
            : "w-full",
        )}
      >
        <AssistantMessageParts actions={actions} message={message} />
      </div>
      {!isUser && message.parts.some((part) => part.type === "text") ? (
        // A small icon under the reply, at its start; it shows
        // on hover or focus, so a long thread is not a column of
        // "Copy" labels.
        <button
          aria-label={copiedId === message.id ? "Copied" : "Copy reply"}
          className={cn(
            "-ml-1 inline-flex size-6 items-center justify-center justify-self-start rounded-(--radius-small) text-muted-foreground outline-none transition-opacity duration-(--duration-fast) hover:bg-secondary hover:text-foreground focus-ring focus-visible:opacity-100 group-hover/message:opacity-100",
            copiedId === message.id ? "opacity-100" : "opacity-0",
          )}
          data-assistant-copy
          title={copiedId === message.id ? "Copied" : "Copy reply"}
          onClick={() => {
            const text = message.parts
              .flatMap((part) => (part.type === "text" ? [part.text] : []))
              .join("\n\n");
            void navigator.clipboard
              ?.writeText(text)
              .then(() => setCopiedId(message.id))
              .catch(() => undefined);
          }}
          type="button"
        >
          {copiedId === message.id ? (
            <Check aria-hidden="true" className="size-3.5" />
          ) : (
            <Copy aria-hidden="true" className="size-3.5" />
          )}
        </button>
      ) : null}
      {isUser && awaitingRead ? (
        <span className="text-xs text-muted-foreground">
          Read at the next step
        </span>
      ) : null}
    </li>
  );
}
