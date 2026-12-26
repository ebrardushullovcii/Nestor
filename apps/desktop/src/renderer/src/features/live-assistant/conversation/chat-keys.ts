import type { LiveChatKey } from "@nestor/contracts";
import { useEffect, useRef } from "react";
import { useLiveValue } from "../state/live-store";

export interface ChatKey {
  readonly key: LiveChatKey;
  readonly text?: string;
}

/** Runs `act` once for each press of one of `keys`, the shortcuts for the chat window. */
export function useChatKey(
  keys: readonly LiveChatKey[],
  act: (pressed: ChatKey) => void,
) {
  const pressed = useLiveValue((view) => view.chatKey);
  const last = useRef(pressed);
  const latest = useRef(act);
  useEffect(() => {
    latest.current = act;
  });
  useEffect(() => {
    if (!pressed || last.current === pressed) return;
    last.current = pressed;
    if (keys.includes(pressed.key)) latest.current(pressed);
  }, [pressed, keys]);
}

/** The chat box with words added after it, on a line of their own. */
export function withAdded(question: string, added = "") {
  if (!added.trim()) return question;
  return question.trim() ? question.trimEnd() + "\n" + added : added;
}
