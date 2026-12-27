import type {
  LiveAssistantEvent,
  LiveChatEvent,
  LiveChatState,
} from "@nestor/contracts";
import type { LiveViewState } from "./apply-live-event";

type Command =
  | LiveChatEvent
  | Extract<LiveAssistantEvent, { type: "draft-image" }>;

export interface ChatState {
  readonly typing: LiveChatState["typing"];
  /** Kept in order until the chat has acted on each one. */
  readonly chat: readonly Command[];
}

export const emptyChat: ChatState = { typing: undefined, chat: [] };

function enqueue(state: LiveViewState, event: Command) {
  return { ...state, chat: [...state.chat, event] };
}

export const chatHandlers = {
  "draft-image": enqueue,
  "chat-key": enqueue,
  typing(state: LiveViewState, typing: NonNullable<ChatState["typing"]>) {
    // Only the last words matter while typing. Once stopped, they go
    // into the draft before any Send that came after them.
    const next = { ...state, typing };
    return !typing.on && typing.text.trim() ? enqueue(next, typing) : next;
  },
};
