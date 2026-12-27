import type { LiveChatKey } from "@nestor/contracts";
import { useChatCommand } from "../state/live-store";

interface ChatKey {
  readonly key: LiveChatKey;
  readonly text?: string;
}

/** Runs `act` once for each press of one of `keys`, the shortcuts for the chat window. */
export function useChatKey(
  keys: readonly LiveChatKey[],
  act: (pressed: ChatKey) => void,
) {
  useChatCommand("chat-key", act, keys);
}

/** The chat box with words added after it, on a line of their own. */
export function withAdded(question: string, added = "") {
  if (!added.trim()) return question;
  return question.trim() ? question.trimEnd() + "\n" + added : added;
}
