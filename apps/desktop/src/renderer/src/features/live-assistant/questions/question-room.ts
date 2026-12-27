import type { LiveTurn } from "@nestor/contracts";
import { useLayoutEffect, useMemo, useState, type RefObject } from "react";
import { NEAR, readingSize } from "../chat/follow-newest";

type Box = RefObject<HTMLDivElement | null>;

/** How much of the popup a question that waits below the answers may take. */
export interface QuestionRoom {
  /** Its card; or, when there really is no room, only its words in a row with the button. */
  readonly form: "card" | "row";
  /** How tall it may get by itself, in px. */
  readonly tall: number;
  /** And once the person opened it. */
  readonly opened: number;
}

/** What one question gets, or the newest and the one before it. */
export interface WaitingRoom {
  readonly one: QuestionRoom;
  readonly newest: QuestionRoom;
  readonly earlier: QuestionRoom;
}

/** What the cards need, in px. `size` is that of the words: 1, unless the person chose another. */
const needs = (size: number) => ({
  /** A question of a few lines: its label, two lines and the button. */
  question: 86 + 48 * size,
  /** Its label and two lines, with the button beside them. */
  lines: 54 + 48 * size,
  /** One line, and the button below it. */
  least: 60 + 20 * size,
  /** Two lines, and the button below them. */
  wrapped: 64 + 40 * size,
  /** The one before the newest: two lines in a row, or its label over two. */
  earlier: { row: 12 + 40 * size, card: 54 + 40 * size },
});
/** The gap between two that wait. */
const BETWEEN = 8;
/** The least there always is of the answers: two lines, or a large one, and the sign below. */
const ANSWERS = 80;
/** An answer that is still growing: its question's label, and four lines of its own. */
const GROWING = 124;
/** One or two lines of that question. Opened, it doesn't push what waits away. */
const askedLines = (answer: HTMLElement) =>
  Math.min(
    40,
    answer.querySelector<HTMLElement>("[data-words]")?.offsetHeight ?? 20,
  );

/** What is above the question: the newest answer, only older questions, or nothing. */
type Above = HTMLElement | "questions" | null;

interface Share {
  /** All that a question may take. */
  readonly most: number;
  /** What nothing else needs. */
  readonly free: number;
  /** What it may take while the answer above is being written. */
  readonly kept: number;
  /** Below an answer. */
  readonly under: boolean;
  /** Of the words. */
  readonly size: number;
}

/** No question is cut while there is room: the answer above gives way, down to its least. */
function share(both: number, above: Above, size = 1): Share {
  // In a tiny window the button comes before the last lines of the answer.
  const most = above ? Math.max(both - ANSWERS, needs(size).least) : both;
  if (!above || above === "questions")
    return { most, free: most, kept: most, under: false, size };
  // Once it is written, its quiet buttons may be out of view.
  const spare = above.dataset.turnStatus === "done" ? NEAR : 0;
  const free = both - above.offsetHeight + spare;
  return {
    most,
    free,
    kept: both - GROWING - askedLines(above),
    under: true,
    size,
  };
}
const same = (a: Share, b: Share) =>
  a.most === b.most &&
  a.free === b.free &&
  a.kept === b.kept &&
  a.under === b.under &&
  a.size === b.size;

const half = (height: number) => (height - BETWEEN) / 2;

/** While the answer above is being written it needs the room soon, so the question leaves it more. */
function roomUnder(
  { most, free, kept, size }: Omit<Share, "under">,
  writing: boolean,
): QuestionRoom {
  const { question, lines, wrapped, earlier } = needs(size);
  const room = writing ? kept : most;
  if ((free >= question && !writing) || kept >= lines)
    return { form: "card", tall: Math.max(lines, room), opened: most };
  // Large words need the whole width, also while there is less room.
  const least = most >= wrapped ? wrapped : earlier.row;
  return { form: "row", tall: Math.max(least, room), opened: most };
}

/** Two share it in halves while that is enough. Otherwise the newest comes first. */
function roomsOf(room: Share, writing: boolean): WaitingRoom {
  const { most, free, kept, under, size } = room;
  const { question, earlier } = needs(size);
  const one = under
    ? roomUnder(room, writing)
    : ({ form: "card", tall: most, opened: most } as const);
  const each = { form: "card", tall: half(most), opened: half(most) } as const;
  if (each.tall >= question && !writing)
    return { one, newest: each, earlier: each };
  const form = kept - earlier.card - BETWEEN >= question ? "card" : "row";
  const less = earlier[form] + BETWEEN;
  return {
    one,
    newest: roomUnder(
      { most: most - less, free: free - less, kept: kept - less, size },
      writing,
    ),
    earlier: { form, tall: earlier[form], opened: each.opened },
  };
}

/**
 * The room of a question that waits below the answers. There is less while the
 * newest answer is still being written. The two boxes share one height, which
 * is what counts here, so the size of the question never changes the outcome
 * and nothing goes back and forth.
 */
export function useQuestionRoom(props: {
  list: Box;
  waiting: Box;
  newest: LiveTurn | undefined;
  /** Nothing at all stands above it. */
  alone: boolean;
}): WaitingRoom {
  const { list, waiting, newest, alone } = props;
  const [room, setRoom] = useState(() => share(0, null));
  const id = newest?.id;
  const writing = newest?.status === "streaming";
  useLayoutEffect(() => {
    const pane = list.current;
    const below = waiting.current;
    if (!pane || !below) return;
    const answer = id
      ? pane.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(id)}"]`)
      : null;
    const measure = () => {
      const both = pane.clientHeight + below.offsetHeight;
      const above = answer ?? (alone ? null : "questions");
      const next = share(both, above, readingSize());
      setRoom((now) => (same(now, next) ? now : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(pane);
    // With all of the room taken, only this one gets smaller with the popup.
    observer.observe(below);
    if (answer) observer.observe(answer);
    return () => observer.disconnect();
  }, [list, waiting, id, alone]);
  return useMemo(() => roomsOf(room, writing), [room, writing]);
}
