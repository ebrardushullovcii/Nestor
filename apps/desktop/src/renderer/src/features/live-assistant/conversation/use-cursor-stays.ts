import { useEffect, useRef, type FocusEvent, type MouseEvent } from "react";

/** A button here often goes away with its press. What is typed next must still land in the question. */
export function useCursorStays() {
  const keyboard = useRef<Element>(null);
  const chat = useRef<HTMLFieldSetElement>(null);
  // Whenever something here came or went.
  useEffect(() => {
    if (!keyboard.current || keyboard.current.isConnected) return;
    keyboard.current = null;
    if (document.activeElement === document.body)
      chat.current?.querySelector<HTMLElement>("form textarea")?.focus();
  });
  return {
    ref: chat,
    /** Pressed with the mouse while typing: the button works, and the cursor never leaves. */
    onMouseDown(event: MouseEvent<HTMLElement>) {
      const typing = document.activeElement instanceof HTMLTextAreaElement;
      if (typing && (event.target as Element).closest("button"))
        event.preventDefault();
    },
    /** Reached with the keyboard: its place is taken over once it is gone. */
    onFocus({ target }: FocusEvent<HTMLElement>) {
      keyboard.current = target.matches(":focus-visible") ? target : null;
    },
  };
}
