import type { MouseEvent } from "react";

/** The cursor is in the question again. */
export const toQuestion = () =>
  document.querySelector<HTMLElement>("textarea[data-ask]")?.focus();

/** On all of the call: a button pressed with the mouse while typing works, and the cursor never leaves the words. */
export function keepCursor(event: MouseEvent) {
  const typing = document.activeElement instanceof HTMLTextAreaElement;
  if (typing && (event.target as Element).closest("button"))
    event.preventDefault();
}

/** The ref of what goes away with its own buttons: the keyboard in it goes on in the question. */
export const cursorGoesOn = (here: HTMLElement | null) => () => {
  const at = document.activeElement;
  if (at?.matches(":focus-visible") && here?.contains(at)) toQuestion();
};
