import { History, Plus, Search, X } from "lucide-react";
import {
  useCallback,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";
import type { useAssistant } from "../shared/tools/assistant-provider";
import { hasOpenJobFinderOverlays } from "../shared/navigation/job-finder-overlay-ownership";
import { isImeComposingEvent } from "../shared/navigation/job-finder-shortcuts";
import type { useAssistantConversation } from "./conversation/use-assistant-conversation";

import { HistoryMenu } from "./conversation/assistant-history-menu";
import type { useThreadSearchFields } from "./conversation/use-assistant-thread-search";

export function useChatHistoryMenu() {
  const [historyOpen, setHistoryOpen] = useState(false);
  const historyButtonRef = useRef<HTMLButtonElement>(null);
  const closeHistory = useCallback(() => setHistoryOpen(false), []);

  return { historyOpen, historyButtonRef, closeHistory, setHistoryOpen };
}
export function AssistantChatHeader({
  assistant,
  conversation,
  history,
  find,
}: {
  assistant: NonNullable<ReturnType<typeof useAssistant>>;
  conversation: ReturnType<typeof useAssistantConversation>;
  history: ReturnType<typeof useChatHistoryMenu>;
  find: ReturnType<typeof useThreadSearchFields>;
}) {
  const { state, newChat, selectConversation, deleteConversation } =
    conversation;
  const { historyOpen, historyButtonRef, closeHistory, setHistoryOpen } =
    history;
  const { findOpen, setFindOpen, setFindQuery, findRef } = find;
  const title =
    state.conversations.find((entry) => entry.id === state.conversationId)
      ?.title ?? "Assistant";
  return (
    <header className="relative z-20 flex h-11 shrink-0 items-center gap-1 border-b border-(--surface-panel-shell-border) px-2">
      <div className="grid min-w-0 flex-1 px-1">
        <span className="truncate text-(length:--text-small) font-semibold">
          {title}
        </span>
      </div>
      <button
        aria-label="New chat"
        className="rounded-(--radius-button) p-1.5 text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-ring"
        onClick={() => {
          setHistoryOpen(false);
          setFindOpen(false);
          setFindQuery("");
          void newChat();
        }}
        title="New chat"
        type="button"
      >
        <Plus aria-hidden="true" className="size-4" />
      </button>
      <button
        aria-expanded={historyOpen}
        aria-label="Chat history"
        className="rounded-(--radius-button) p-1.5 text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-ring"
        onClick={() => {
          setFindOpen(false);
          setHistoryOpen((value) => !value);
        }}
        ref={historyButtonRef}
        title="Chat history"
        type="button"
      >
        <History aria-hidden="true" className="size-4" />
      </button>
      <button
        aria-label="Search this chat"
        aria-expanded={findOpen}
        className="rounded-(--radius-button) p-1.5 text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-ring"
        onClick={() => {
          setHistoryOpen(false);
          setFindOpen((value) => !value);
          requestAnimationFrame(() => findRef.current?.focus());
        }}
        title="Search this chat"
        type="button"
      >
        <Search aria-hidden="true" className="size-4" />
      </button>
      <button
        aria-label="Close the assistant"
        className="rounded-(--radius-button) p-1.5 text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-ring"
        onClick={() => assistant.setOpen(false)}
        title="Close"
        type="button"
      >
        <X aria-hidden="true" className="size-4" />
      </button>
      {historyOpen ? (
        <HistoryMenu
          conversations={state.conversations}
          currentId={state.conversationId}
          onClose={closeHistory}
          triggerRef={historyButtonRef}
          onDelete={(id) => void deleteConversation(id)}
          onSelect={(id) => {
            setHistoryOpen(false);
            setFindQuery("");
            void selectConversation(id);
          }}
        />
      ) : null}
    </header>
  );
}
export function AssistantChatSearch({
  fields,
  findMatches,
}: {
  fields: ReturnType<typeof useThreadSearchFields>;
  findMatches: string[];
}) {
  const {
    findOpen,
    setFindOpen,
    findQuery,
    setFindQuery,
    findIndex,
    setFindIndex,
    findRef,
  } = fields;
  return findOpen ? (
    <div className="flex shrink-0 items-center gap-1 border-b border-(--surface-panel-shell-border) px-2 py-1.5">
      <input
        aria-label="Find in this chat"
        className="min-w-0 flex-1 rounded-(--radius-field) border border-(--control-border) bg-(--surface-panel) px-2 py-1 text-(length:--text-small) outline-none focus-ring"
        onChange={(event) => {
          setFindQuery(event.target.value);
          setFindIndex(0);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && findMatches.length > 0) {
            event.preventDefault();
            setFindIndex(
              (index) =>
                (index + (event.shiftKey ? -1 : 1) + findMatches.length) %
                findMatches.length,
            );
          }
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            setFindOpen(false);
            setFindQuery("");
          }
        }}
        placeholder="Find in this chat"
        ref={findRef}
        value={findQuery}
      />
      <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
        {findMatches.length > 0
          ? `${findIndex + 1} of ${findMatches.length}`
          : findQuery
            ? "0"
            : ""}
      </span>
    </div>
  ) : null;
}
export function assistantSidebarKeyDown(
  assistant: ReturnType<typeof useAssistant>,
  asideRef: RefObject<HTMLElement | null>,
  history: ReturnType<typeof useChatHistoryMenu>,
  find: ReturnType<typeof useThreadSearchFields>,
) {
  const { historyOpen, setHistoryOpen } = history;
  const { findRef, setFindOpen } = find;
  // ⌘F searches the thread while focus is in the sidebar.
  const onSidebarKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    // Escape closes the panel when nothing inside it claims the key first:
    // not a mention list or Find (they prevent it), not the history menu or
    // any other open overlay, not a popup opened from inside the panel, and
    // not a key pressed in portalled content (a select's list) that only
    // bubbles here through React.
    if (
      event.key === "Escape" &&
      !event.defaultPrevented &&
      !isImeComposingEvent(event.nativeEvent) &&
      !historyOpen &&
      !hasOpenJobFinderOverlays() &&
      event.target instanceof Node &&
      asideRef.current?.contains(event.target) &&
      !asideRef.current.querySelector('[aria-haspopup][aria-expanded="true"]')
    ) {
      event.preventDefault();
      assistant?.setOpen(false);
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
      event.preventDefault();
      setHistoryOpen(false);
      setFindOpen(true);
      requestAnimationFrame(() => findRef.current?.focus());
    }
  };

  return onSidebarKeyDown;
}
