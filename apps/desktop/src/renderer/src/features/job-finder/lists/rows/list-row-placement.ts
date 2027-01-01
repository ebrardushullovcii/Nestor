import { type CSSProperties } from "react";

export interface ListRowState {
  active: boolean;
  checked: boolean;
  /** True for the final row in the list, so flush bottom corners drop the duplicate hairline. */
  last?: boolean | undefined;
  /** In a windowed list: the row's place, its offset and the list's size. */
  index?: number | undefined;
  top?: number | undefined;
  setSize?: number | undefined;
  /** In a variable-height windowed list: measures this row's actual height. */
  measureRef?: ((node: HTMLLIElement | null) => void) | undefined;
  /** A row that just left the list, drawn while it fades and collapses. */
  exiting?: boolean | undefined;
  /**
   * In a windowed list, just after rows left or came back: where this row
   * was drawn before (it slides from there to its place), or that it is new
   * at its place (it fades in once the rows around it have moved).
   */
  motion?: RowMotionState | undefined;
}

/** How one row of a windowed list moves when rows leave or come back. */
export type RowMotionState =
  | { kind: "move"; from: number; generation: number }
  | { kind: "enter" };

/**
 * Where a row of a windowed list sits: placed at its offset, and numbered for
 * assistive tech, which sees only the rows in the window. Nothing for a list
 * that renders every row. A leaving row is marked so it fades out unseen by
 * assistive tech.
 */
export function listRowPlacement(state: ListRowState): {
  style?: CSSProperties;
  "aria-posinset"?: number;
  "aria-setsize"?: number | undefined;
  "aria-hidden"?: true;
  "data-exiting"?: "";
  "data-list-last-row"?: "";
  "data-row-moving"?: "a" | "b";
  "data-row-entering"?: "";
} {
  const exiting = state.exiting
    ? ({ "aria-hidden": true, "data-exiting": "" } as const)
    : {};
  const last =
    state.last && !state.exiting ? ({ "data-list-last-row": "" } as const) : {};
  if (state.index === undefined || state.top === undefined)
    return { ...exiting, ...last };
  const motion = state.motion;
  return {
    ...exiting,
    ...last,
    ...(motion?.kind === "move"
      ? // Two names, so a second change restarts the slide.
        { "data-row-moving": motion.generation % 2 === 0 ? "a" : "b" }
      : motion?.kind === "enter"
        ? { "data-row-entering": "" }
        : {}),
    style: {
      position: "absolute",
      top: 0,
      left: 0,
      width: "100%",
      transform: `translateY(${state.top}px)`,
      ...(motion?.kind === "move"
        ? ({ "--row-from": `${motion.from}px` } as CSSProperties)
        : {}),
    },
    ...(state.exiting
      ? {}
      : { "aria-posinset": state.index + 1, "aria-setsize": state.setSize }),
  };
}
