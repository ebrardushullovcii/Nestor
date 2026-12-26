import type { LiveChatKey } from "@nestor/contracts";
import { useEffect, useRef } from "react";
import { useLiveValue } from "../state/live-store";

/** Runs `act` once for each press of one of `keys`, the shortcuts for the chat window. */
export function useChatKey(
  keys: readonly LiveChatKey[],
  act: (key: LiveChatKey) => void,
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
    if (keys.includes(pressed.key)) latest.current(pressed.key);
  }, [pressed, keys]);
}
