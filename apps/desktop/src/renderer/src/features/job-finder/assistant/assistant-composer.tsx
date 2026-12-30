import { ASSISTANT_MESSAGE_MAX_CHARS } from "@nestor/contracts";
import { cn } from "@renderer/lib/cn";
import { ArrowUp, CircleStop, Eye, Paperclip, X } from "lucide-react";
import { type RefObject } from "react";

import { DraftMentions } from "./assistant-draft-mentions";
import type { useComposerAttachments } from "./use-assistant-composer";
import type { useAssistantMentions } from "./use-assistant-mentions";
import type { useComposerDraft } from "./use-composer-draft";
import { insertSuggestion } from "./use-composer-draft";

type DraftState = ReturnType<typeof useComposerDraft>;
type Mentions = ReturnType<typeof useAssistantMentions>;

export function AssistantComposer({
  composer,
  mentionState,
  textareaRef,
  submit,
  drag,
  context,
  mode,
}: {
  composer: DraftState;
  mentionState: Mentions;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  submit: () => Promise<void>;
  drag: ReturnType<typeof useComposerAttachments>;
  context: string;
  mode: {
    needsAiSetup: boolean;
    viewingArchive: boolean;
    running: boolean;
    stop: () => Promise<void>;
  };
}) {
  const { draft, edit } = composer;
  const { text, attaching } = draft;
  const { dragging, attach } = drag;
  const { needsAiSetup, viewingArchive, running, stop } = mode;
  const { updateMentionQuery, onComposerKeyDown } = mentionState;
  return (
    <form
      className={cn(
        // One column the panel's width: a long context chip truncates
        // instead of widening the form and pushing Send off the panel.
        "relative grid min-w-0 shrink-0 grid-cols-[minmax(0,1fr)] gap-2 border-t border-(--surface-panel-shell-border) p-3",
        dragging && "bg-(--nav-active-surface)",
      )}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <ComposerMentionOptions mentions={mentionState} />
      <ComposerSuggestion composer={composer} textareaRef={textareaRef} />
      <ComposerFiles composer={composer} />
      <span
        className="inline-flex w-fit min-w-0 max-w-full items-center gap-1 rounded-full border border-(--surface-panel-border) bg-(--surface-panel) px-2 py-0.5 text-xs text-muted-foreground"
        data-assistant-context-chip
        title="What the assistant can see"
      >
        <Eye aria-hidden="true" className="size-3 shrink-0" />
        <span className="sr-only">Looking at: </span>
        <span className="truncate">{context}</span>
      </span>
      <textarea
        aria-label="Message the assistant"
        className="max-h-[min(12rem,25vh)] min-h-[2.5rem] w-full resize-none rounded-(--radius-field) border border-(--field-border) bg-(--field) px-3 py-2 text-sm outline-none transition-[border-color,box-shadow] duration-(--duration-fast) placeholder:text-muted-foreground hover:border-(--field-border-hover) focus-visible:border-(--field-focus-border) focus-visible:shadow-(--field-focus-shadow)"
        data-assistant-composer
        onChange={(event) => {
          edit({ text: event.target.value });
          updateMentionQuery(
            event.target.value,
            event.target.selectionStart ?? event.target.value.length,
          );
        }}
        onKeyDown={onComposerKeyDown}
        placeholder={
          needsAiSetup
            ? "Add an API key in AI settings to start chatting"
            : viewingArchive
              ? "This chat is archived. Sending starts a new chat."
              : running
                ? "Add to what I'm doing, or ask something else"
                : "Ask or tell the assistant… (@ to mention)"
        }
        ref={textareaRef}
        rows={1}
        value={text}
      />
      <div className="flex items-center gap-1">
        <button
          aria-label="Attach a file"
          className="rounded-(--radius-button) p-1.5 text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-ring"
          onClick={() => void attach(null)}
          title="Attach a file (or drop one here)"
          type="button"
        >
          <Paperclip aria-hidden="true" className="size-4" />
        </button>
        <span className="flex-1" />
        {running ? (
          <button
            aria-label="Stop"
            className="inline-flex items-center gap-1.5 rounded-(--radius-button) border border-(--control-border) px-2.5 py-1.5 text-(length:--text-small) font-medium outline-none hover:bg-secondary focus-ring"
            data-assistant-stop
            onClick={() => void stop()}
            type="button"
          >
            <CircleStop aria-hidden="true" className="size-4" />
            Stop
          </button>
        ) : null}
        <button
          aria-label="Send"
          className={cn(
            "inline-flex size-8 items-center justify-center rounded-full outline-none transition-colors duration-(--duration-fast) focus-ring",
            text.trim()
              ? "bg-primary-fill text-primary-fill-foreground hover:bg-(--primary-fill-hover) disabled:bg-secondary disabled:text-muted-foreground"
              : "bg-secondary text-muted-foreground",
          )}
          data-assistant-send
          disabled={
            needsAiSetup ||
            attaching > 0 ||
            !text.trim() ||
            text.trim().length > ASSISTANT_MESSAGE_MAX_CHARS
          }
          type="submit"
        >
          <ArrowUp aria-hidden="true" className="size-4" />
        </button>
      </div>
      {text.trim().length > ASSISTANT_MESSAGE_MAX_CHARS ? (
        <p
          className="text-xs text-(--destructive)"
          data-assistant-too-long
          role="status"
        >
          This message is {text.trim().length.toLocaleString()} characters; the
          limit is {ASSISTANT_MESSAGE_MAX_CHARS.toLocaleString()}. Shorten it or
          attach the text as a file.
        </p>
      ) : null}
    </form>
  );
}
function ComposerMentionOptions({ mentions }: { mentions: Mentions }) {
  const { mentionQuery, mentionCandidates, mentionIndex, chooseMention } =
    mentions;
  return mentionQuery !== null && mentionCandidates.length > 0 ? (
    <ul
      className="absolute bottom-full left-2 right-2 mb-1 grid max-h-64 overflow-y-auto rounded-(--radius-field) border border-(--control-border) bg-(--surface-panel) p-1 shadow-xl"
      data-assistant-mentions
      role="listbox"
    >
      {mentionCandidates.map((candidate, index) => (
        <li key={`${candidate.kind}_${candidate.id}`}>
          <button
            aria-selected={index === mentionIndex}
            className={cn(
              "grid w-full rounded-(--radius-button) px-2 py-1.5 text-left",
              index === mentionIndex && "bg-secondary",
            )}
            onMouseDown={(event) => {
              event.preventDefault();
              chooseMention(candidate);
            }}
            role="option"
            type="button"
          >
            <span className="truncate text-(length:--text-small)">
              {candidate.label}
            </span>
            <span className="truncate text-xs tracking-wide text-muted-foreground">
              {candidate.kind}
              {candidate.detail ? ` · ${candidate.detail}` : ""}
            </span>
          </button>
        </li>
      ))}
    </ul>
  ) : null;
}
function ComposerSuggestion({
  composer,
  textareaRef,
}: {
  composer: DraftState;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
}) {
  const { draft, active, edit } = composer;
  return (
    draft.suggestion && (
      <div
        className="grid gap-1.5 rounded-(--radius-field) bg-(--surface-panel-raised) p-2 text-xs"
        data-assistant-suggestion
      >
        <div className="flex items-center gap-2">
          <span className="mr-auto font-medium" role="status">
            Suggested message
          </span>
          <button
            type="button"
            className="focus-ring text-(--link)"
            onClick={() => {
              const current = active.current.draft;
              if (current.suggestion)
                edit(insertSuggestion(current, current.suggestion));
              textareaRef.current?.focus();
            }}
          >
            Add to draft
          </button>
          <button
            type="button"
            className="focus-ring"
            aria-label="Dismiss suggestion"
            onClick={() => edit({ suggestion: null })}
          >
            <X aria-hidden className="size-4" />
          </button>
        </div>
        <p className="max-h-20 overflow-y-auto whitespace-pre-wrap wrap-anywhere text-foreground-soft">
          {draft.suggestion.text}
        </p>
        {draft.suggestion.mentions.length > 0 && (
          <p className="max-h-20 overflow-y-auto wrap-anywhere text-foreground-muted">
            {draft.suggestion.mentions
              .map((mention) => `@${mention.label ?? mention.id}`)
              .join(" · ")}
          </p>
        )}
      </div>
    )
  );
}
function ComposerFiles({ composer }: { composer: DraftState }) {
  const {
    draft: { mentions, attachments, attaching, attachNote },
    edit,
  } = composer;
  return mentions.length > 0 ||
    attachments.length > 0 ||
    attaching ||
    attachNote ? (
    <div className="flex flex-wrap gap-1">
      <DraftMentions
        items={mentions}
        onChange={(next) => edit({ mentions: next })}
      />
      {attachments.map((attachment) => (
        <span
          className="inline-flex max-w-full items-center gap-1 rounded-full bg-(--surface-panel-raised) px-2 py-0.5 text-xs"
          key={attachment.documentId}
        >
          <Paperclip aria-hidden="true" className="size-3" />
          <span className="truncate">{attachment.fileName}</span>
          <button
            aria-label={`Remove ${attachment.fileName}`}
            className="text-muted-foreground hover:text-foreground"
            onClick={() =>
              edit({
                attachments: attachments.filter(
                  (entry) => entry.documentId !== attachment.documentId,
                ),
              })
            }
            type="button"
          >
            <X aria-hidden="true" className="size-3" />
          </button>
        </span>
      ))}
      {attaching || attachNote ? (
        <span className="text-xs text-muted-foreground">
          {attaching ? "Attaching…" : attachNote}
        </span>
      ) : null}
    </div>
  ) : null;
}
