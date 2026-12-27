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
