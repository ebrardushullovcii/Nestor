import type { AssistantConversation } from "@nestor/contracts";
import { cn } from "@renderer/lib/cn";
import { formatDateTime } from "@renderer/lib/format-date";
import { Trash2 } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import { useJobFinderOverlayOwnership } from "../../shared/navigation/job-finder-overlay-ownership";
import { isImeComposingEvent } from "../../shared/navigation/job-finder-shortcuts";

/** "Dec 18, 4:02 PM · 6 messages", or "Empty" for a chat never used. */
function describeConversationMeta(conversation: AssistantConversation): string {
  const when = formatDateTime(
    conversation.lastMessageAt ?? conversation.updatedAt,
  );
  const count = conversation.messageCount;
  const size =
    count > 0 ? `${count} ${count === 1 ? "message" : "messages"}` : "Empty";
  return [when, size].filter(Boolean).join(" · ");
}

export function HistoryMenu(props: {
  conversations: AssistantConversation[];
  currentId: string | null;
  onSelect: (id: string) => void;
  onDelete: (id: string) => void;
  onClose: () => void;
  triggerRef: RefObject<HTMLButtonElement | null>;
}) {
  const [confirming, setConfirming] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const { onClose, triggerRef } = props;
  const { isTopmost } = useJobFinderOverlayOwnership({
    active: true,
    close: onClose,
  });
  useEffect(() => {
    const menu = menuRef.current;
    (menu?.querySelector<HTMLButtonElement>("button") ?? menu)?.focus();
    const outside = (event: MouseEvent | FocusEvent) => {
      const target = event.target as Node | null;
      if (!menu?.contains(target) && !triggerRef.current?.contains(target))
        onClose();
    };
    const escape = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        isImeComposingEvent(event) ||
        !isTopmost()
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
      triggerRef.current?.focus();
    };
    document.addEventListener("mousedown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [onClose, triggerRef, isTopmost]);
  // Unused chats other than the open one are not history: an older
  // build saved one per "New chat" press, listed as "Empty" rows.
  const active = props.conversations.filter(
    (entry) =>
      entry.status === "active" &&
      (entry.messageCount > 0 || entry.id === props.currentId),
  );
  const archived = props.conversations.filter(
    (entry) => entry.status === "archived",
  );
  const row = (conversation: AssistantConversation) => (
    <li className="group flex min-w-0 items-center gap-1" key={conversation.id}>
      <button
        aria-current={conversation.id === props.currentId ? "true" : undefined}
        className={cn(
          "grid min-w-0 flex-1 rounded-(--radius-button) px-2 py-1.5 text-left text-(length:--text-small) outline-none hover:bg-secondary focus-ring",
          conversation.id === props.currentId && "font-semibold",
        )}
        onClick={() => props.onSelect(conversation.id)}
        title={conversation.title}
        type="button"
      >
        <span className="truncate">{conversation.title}</span>
        {/* Two chats can share a title ("New chat"); when and how long
            each one is tells them apart. */}
        <span
          className="truncate text-xs font-normal text-foreground-muted tabular-nums"
          data-assistant-history-meta
        >
          {describeConversationMeta(conversation)}
        </span>
      </button>
      {confirming === conversation.id ? (
        <button
          className="shrink-0 rounded-(--radius-button) px-2 py-1 text-xs text-destructive outline-none hover:bg-secondary focus-ring"
          onClick={() => {
            setConfirming(null);
            props.onDelete(conversation.id);
          }}
          type="button"
        >
          Delete
        </button>
      ) : (
        <button
          aria-label={`Delete ${conversation.title}`}
          className="shrink-0 rounded-(--radius-button) p-1 text-muted-foreground opacity-0 outline-none hover:text-foreground focus-visible:opacity-100 focus-ring group-hover:opacity-100"
          onClick={() => setConfirming(conversation.id)}
          type="button"
        >
          <Trash2 aria-hidden="true" className="size-3.5" />
        </button>
      )}
    </li>
  );
  return (
    <div
      className="absolute right-2 top-[calc(100%+4px)] z-30 grid max-h-[60vh] w-80 min-w-0 max-w-[calc(100%_-_1rem)] gap-2 overflow-x-hidden overflow-y-auto rounded-(--radius-field) border border-(--control-border) bg-(--surface-panel) p-2"
      data-assistant-history
      role="dialog"
      aria-label="Chat history"
      ref={menuRef}
      tabIndex={-1}
    >
      {active.length === 0 && archived.length === 0 ? (
        <p className="px-2 py-1 text-(length:--text-small) text-muted-foreground">
          No chats yet.
        </p>
      ) : null}
      {active.length > 0 ? (
        <ul className="grid min-w-0 gap-0.5">{active.map(row)}</ul>
      ) : null}
      {archived.length > 0 ? (
        <div className="grid min-w-0 gap-0.5">
          <span className="px-2 pt-1 text-xs font-medium tracking-wide text-muted-foreground">
            Earlier chats
          </span>
          <ul className="grid min-w-0 gap-0.5">{archived.map(row)}</ul>
        </div>
      ) : null}
    </div>
  );
}
