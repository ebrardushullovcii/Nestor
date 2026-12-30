import { createContext, useContext, type MouseEvent } from "react";

/**
 * Whether the list around a row is in select mode, read when a row is
 * pressed. A stable getter, so entering the mode re-renders no row: the tick
 * boxes and the room for them come from the pane's `data-selecting`.
 */
export const ListModeContext = createContext<{ isSelecting: () => boolean }>({
  isSelecting: () => false,
});

/**
 * What pressing a row does. Outside select mode a press opens the row;
 * Shift (a range) or Cmd/Ctrl ticks it instead and starts select mode. In
 * select mode every press only ticks: the open row, its details (or the
 * sheet over the list) and keyboard focus stay where they are, so ticking
 * ten rows never replaces what the person is reading ten times. J/K still
 * move the open row, and Done (or Escape) goes back to opening on a press.
 */
export function useRowPress(
  id: number,
  onActivate: (id: number) => void,
  onToggle: (id: number, shiftKey: boolean) => void,
) {
  const mode = useContext(ListModeContext);
  const ticks = (event: MouseEvent) =>
    event.shiftKey || event.metaKey || event.ctrlKey || mode.isSelecting();
  return {
    // A ticking press keeps focus where it was (and Shift+click would
    // otherwise select the text between two rows).
    onMouseDown: (event: MouseEvent) => {
      if (ticks(event)) event.preventDefault();
    },
    onClick: (event: MouseEvent) => {
      if (ticks(event)) onToggle(id, event.shiftKey);
      else onActivate(id);
    },
  };
}
