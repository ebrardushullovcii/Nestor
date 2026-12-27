import { useRef, type FocusEvent, type MouseEvent } from "react";

/** The cursor is in the question again. */
export const toQuestion = () =>
  document.querySelector<HTMLElement>("textarea[data-ask]")?.focus();

/** On all of the call: a button pressed with the mouse while typing works, and the cursor never leaves the words. */
export function keepCursor(event: MouseEvent) {
  const typing = document.activeElement instanceof HTMLTextAreaElement;
  if (typing && (event.target as Element).closest("button"))
    event.preventDefault();
}

/** For what opens over the call while typing: once it closes, typing goes on, unless they pressed something else. */
export function useBackToQuestion() {
  const typing = useRef(false);
  return {
    // Where the cursor came from. Moving about inside changes nothing.
    onFocus: ({ relatedTarget: from, currentTarget }: FocusEvent) => {
      if (from instanceof Element && !currentTarget.contains(from))
        typing.current = from.matches("textarea[data-ask]");
    },
    onCloseAutoFocus: (event: Event) => {
      // Its own button is no place they chose.
      const free = document.activeElement?.matches("body, [aria-haspopup]");
      if (!typing.current || !free) return;
      event.preventDefault();
      toQuestion();
    },
  };
}

/** The ref of what goes away with its own buttons: the keyboard in it goes on in the question. */
export const cursorGoesOn = (here: HTMLElement | null) => () => {
  const at = document.activeElement;
  if (at?.matches(":focus-visible") && here?.contains(at)) toQuestion();
};
