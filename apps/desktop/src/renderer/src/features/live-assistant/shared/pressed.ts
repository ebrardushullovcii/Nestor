import type { MouseEvent } from "react";

type Press = MouseEvent<HTMLButtonElement>;

/** Not the second half of a double click that began on what stood there before. */
export const pressed = (act: (event: Press) => void) => (event: Press) => {
  if (event.detail < 2) act(event);
  // Nothing at all, so it doesn't send the form around it either.
  else event.preventDefault();
};
