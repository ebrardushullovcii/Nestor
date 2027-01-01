import { prefersMotion } from "@renderer/lib/motion";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { RowMotionState } from "../rows/list-row-placement";
import { OVERSCAN, WHEEL_SUPPRESS_MS } from "./list-window-metrics";

/** How long a leaving row stays drawn: the 160ms exit plus a frame. */
const EXIT_MS = 200;
/** More rows than this leaving at once just go. */
const MAX_EXITING = 40;
/** More rows than this moving at once in a windowed list snap instead of sliding. */
const MAX_WINDOWED_MOTION_ROWS = 3;
export interface ExitingRow<Row> {
  row: Row;
  /** Its place in the rows before it left. */
  index: number;
}

const EMPTY_EXITING: never[] = [];
const EMPTY_MOTION: ReadonlyMap<number, RowMotionState> = new Map();

/**
 * Rows that just left the list (hidden, shortlisted, approved), kept for one
 * short fade while the rows below close the gap. Windowed lists only
 * animate the remaining rows. With Reduce Motion neither set needs a timer.
 */
export function useExitingRows<Row extends { id: number }>(
  rows: readonly Row[],
  loading: boolean,
  windowed: boolean,
  listKey: string,
): readonly ExitingRow<Row>[] {
  const [state, setState] = useState<{
    rows: readonly Row[];
    exiting: ExitingRow<Row>[];
    listKey: string;
  }>({ rows, exiting: [], listKey });
  if (windowed && state.exiting.length === 0) {
    // Windowed lists never render exiting rows; avoid calling setState during
    // render on every row removal/update.
  } else if (
    state.listKey !== listKey ||
    (state.rows !== rows && (windowed || !prefersMotion()))
  ) {
    // Another list (a tab, a filter): its rows did not leave this one, and
    // its empty state shows at once (a To review row never fades out over
    // an empty Approved list).
    setState({ rows, exiting: [], listKey });
  } else if (state.rows !== rows) {
    const still = new Set(rows.map((row) => row.id));
    const left = loading
      ? []
      : state.rows.flatMap((row, index) => {
          if (still.has(row.id)) return [];
          return [{ row, index }];
        });
    const kept = state.exiting.filter((entry) => !still.has(entry.row.id));
    setState({
      rows,
      listKey,
      exiting:
        left.length > 0 && left.length <= MAX_EXITING
          ? [...kept, ...left]
          : // The same leaving rows keep the same array, so a refresh
            // while they fade does not restart their timer (rows that
            // refresh faster than the fade would never leave).
            kept.length === state.exiting.length
            ? state.exiting
            : kept,
    });
  }
  const exiting = windowed ? EMPTY_EXITING : state.exiting;
  useEffect(() => {
    if (exiting.length === 0) return undefined;
    const timer = window.setTimeout(
      () => setState((current) => ({ ...current, exiting: [] })),
      EXIT_MS,
    );
    return () => window.clearTimeout(timer);
  }, [exiting]);
  return exiting;
}

/**
 * How the rows of a windowed list move when some leave (Hide, Shortlist,
 * Approve) or come back (Undo). A windowed row is placed at an offset, so a
 * leaving row cannot fold away in the flow: drawn at its old offset it
 * printed over the row sliding into that place, and a returning row printed
 * over the row still sliding out of its place. Instead the leaving row is
 * not drawn, every row that stays slides from where it was to its new
 * place (they keep their order, so no two ever share a slot), and a row
 * that comes back fades in only once the rows around it have moved.
 * Nothing moves for a new list, more rows arriving at the end, a re-sort or
 * a change of more than `MAX_EXITING` rows.
 */

type MotionOptions<Row> = {
  rows: readonly Row[];
  loading: boolean;
  windowed: boolean;
  drawnTops: { current: ReadonlyMap<number, number> };
  visibleRange: { current: { start: number; end: number } };
  lastUserWheelAt: { current: number };
  scrollRef: { current: HTMLDivElement | null };
  rowHeight: number;
  variableRowHeight: boolean;
  listKey: string;
};
type MotionSnapshot<Row> = {
  rows: readonly Row[];
  motion: ReadonlyMap<number, RowMotionState>;
  generation: number;
  listKey: string;
  rowHeight: number;
};
export function useRowMotion<Row extends { id: number }>(
  options: MotionOptions<Row>,
): ReadonlyMap<number, RowMotionState> {
  const {
    rows,
    loading,
    windowed,
    drawnTops,
    visibleRange,
    lastUserWheelAt,
    scrollRef,
    rowHeight,
    variableRowHeight,
    listKey,
  } = options;
  const prevRef = useRef<MotionSnapshot<Row>>({
    rows,
    motion: EMPTY_MOTION,
    generation: 0,
    listKey,
    rowHeight,
  });
  const [clearedGen, setClearedGen] = useState(0);

  const computed = useMemo(() => {
    return computeMotion(options, prevRef.current);
  }, [
    rows,
    loading,
    windowed,
    drawnTops,
    visibleRange,
    lastUserWheelAt,
    rowHeight,
    variableRowHeight,
    listKey,
  ]);

  useLayoutEffect(() => {
    prevRef.current = computed;
  }, [computed]);

  const activeMotion =
    computed.generation <= clearedGen ? EMPTY_MOTION : computed.motion;

  useEffect(() => {
    if (activeMotion.size === 0) return undefined;
    const gen = computed.generation;
    const clear = () =>
      setClearedGen((current) => (current < gen ? gen : current));
    const timer = window.setTimeout(clear, EXIT_MS * 2);
    const scroller = scrollRef.current;
    scroller?.addEventListener("wheel", clear, { passive: true, once: true });
    scroller?.addEventListener("touchmove", clear, {
      passive: true,
      once: true,
    });
    return () => {
      window.clearTimeout(timer);
      scroller?.removeEventListener("wheel", clear);
      scroller?.removeEventListener("touchmove", clear);
    };
  }, [activeMotion, computed.generation, scrollRef]);

  return activeMotion;
}
/** The rows in order, with each leaving row back at the place it left. */
export function withExiting<Row extends { id: number }>(
  rows: readonly Row[],
  exiting: readonly ExitingRow<Row>[],
): (Row | (ExitingRow<Row> & { exiting: true }))[] {
  if (exiting.length === 0) return [...rows];
  const out: (Row | (ExitingRow<Row> & { exiting: true }))[] = [...rows];
  for (const entry of [...exiting].sort((a, b) => a.index - b.index))
    out.splice(Math.min(entry.index, out.length), 0, {
      ...entry,
      exiting: true,
    });
  return out;
}

function computeMotion<Row extends { id: number }>(
  options: MotionOptions<Row>,
  prev: MotionSnapshot<Row>,
): MotionSnapshot<Row> {
  const {
    rows,
    loading,
    windowed,
    drawnTops,
    visibleRange,
    lastUserWheelAt,
    rowHeight,
    variableRowHeight,
    listKey,
  } = options;
  const wheeling =
    performance.now() - lastUserWheelAt.current < WHEEL_SUPPRESS_MS;
  if (
    prev.listKey !== listKey ||
    prev.rowHeight !== rowHeight ||
    (prev.motion.size > 0 && wheeling) ||
    (prev.rows !== rows &&
      (!windowed || loading || !prefersMotion() || wheeling))
  ) {
    return {
      rows,
      motion: EMPTY_MOTION,
      generation: prev.generation + 1,
      listKey,
      rowHeight,
    };
  }
  if (prev.rows === rows) return prev;

  const { before, left, returned, ordered } = compareRows(prev.rows, rows);
  // The store can confirm a hide or shortlist while the rows are still
  // sliding. A refresh or an append leaves every existing slot intact.
  if (ordered && left === 0 && returned === 0) return { ...prev, rows };
  const generation = prev.generation + 1;
  const motion = new Map<number, RowMotionState>();
  // Animate only pure single-direction small moves (Shortlist/Hide or Undo
  // of 1–3 rows). Background Search/Fit refreshes swap rows in and out,
  // reorder, or shift bulk batches and must snap cleanly to item.start.
  const singleDirection = left > 0 !== returned > 0;
  const { start: visStart, end: visEnd } = visibleRange.current;
  const hasVisibleRange = visEnd > visStart;
  const maxShift = hasVisibleRange
    ? Math.min(MAX_WINDOWED_MOTION_ROWS, Math.max(1, visEnd - visStart - 1))
    : MAX_WINDOWED_MOTION_ROWS;
  if (ordered && singleDirection && left <= maxShift && returned <= maxShift) {
    moveWithinWindow({
      rows,
      prev,
      before,
      drawnTops,
      motion,
      generation,
      visibleRange: { start: visStart, end: visEnd },
      rowHeight,
      variableRowHeight,
    });
  }
  return {
    rows,
    motion: motion.size === 0 ? EMPTY_MOTION : motion,
    generation,
    listKey,
    rowHeight,
  };
}
function compareRows<Row extends { id: number }>(
  prevRows: readonly Row[],
  rows: readonly Row[],
) {
  const before = new Map<number, number>();
  for (let i = 0; i < prevRows.length; i += 1) before.set(prevRows[i]!.id, i);
  const still = new Set<number>();
  for (let i = 0; i < rows.length; i += 1) still.add(rows[i]!.id);
  let left = 0;
  for (let i = 0; i < prevRows.length; i += 1) {
    if (!still.has(prevRows[i]!.id)) left += 1;
  }
  let returned = 0;
  let ordered = true;
  let last = -1;
  for (let i = 0; i < rows.length; i += 1) {
    const was = before.get(rows[i]!.id);
    if (was === undefined) {
      if (i < prevRows.length) returned += 1;
      continue;
    }
    if (was < last) ordered = false;
    last = was;
  }

  return { before, left, returned, ordered };
}
function moveWithinWindow<Row extends { id: number }>(input: {
  rows: readonly Row[];
  prev: MotionSnapshot<Row>;
  before: ReadonlyMap<number, number>;
  drawnTops: MotionOptions<Row>["drawnTops"];
  motion: Map<number, RowMotionState>;
  generation: number;
  visibleRange: { start: number; end: number };
  rowHeight: number;
  variableRowHeight: boolean;
}) {
  const {
    rows,
    prev,
    before,
    drawnTops,
    motion,
    generation,
    visibleRange,
    rowHeight,
    variableRowHeight,
  } = input;
  const { start: visStart, end: visEnd } = visibleRange;
  const hasVisibleRange = visEnd > visStart;
  const tops = drawnTops.current;
  const bandStart = hasVisibleRange ? Math.max(0, visStart - OVERSCAN) : 0;
  const bandEnd = hasVisibleRange
    ? Math.min(rows.length, visEnd + OVERSCAN)
    : rows.length;
  let coherent = true;
  for (let index = bandStart; index < bandEnd; index += 1) {
    const id = rows[index]!.id;
    const was = before.get(id);
    if (was === undefined) {
      if (
        index < prev.rows.length &&
        (!hasVisibleRange || (index >= visStart && index < visEnd))
      ) {
        motion.set(id, { kind: "enter" });
      }
      continue;
    }
    if (was === index) continue;
    const drawnTop = tops.get(id);
    const expectedFrom = variableRowHeight ? drawnTop : was * rowHeight;

    if (
      expectedFrom === undefined ||
      !rowOffsetsAgree({
        variableRowHeight,
        drawnTop,
        expectedFrom,
        measuredAny: tops.size > 0,
        visible: hasVisibleRange && index >= visStart && index < visEnd,
      })
    ) {
      coherent = false;
      break;
    }
    motion.set(id, { kind: "move", from: expectedFrom, generation });
  }
  if (!coherent) motion.clear();
}
function rowOffsetsAgree(input: {
  variableRowHeight: boolean;
  drawnTop: number | undefined;
  expectedFrom: number;
  measuredAny: boolean;
  visible: boolean;
}) {
  const { variableRowHeight, drawnTop, expectedFrom, measuredAny, visible } =
    input;
  if (drawnTop === undefined) return !(measuredAny && visible);
  return variableRowHeight || !(Math.abs(drawnTop - expectedFrom) > 1);
}
