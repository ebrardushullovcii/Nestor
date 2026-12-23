import type { LiveTurn } from "@nestor/contracts";
import { useLayoutEffect, useMemo, useState, type RefObject } from "react";
import { readingRoom } from "./follow-newest";

type Box = RefObject<HTMLDivElement | null>;

/** How much of the popup a question that waits below the answers may take. */
export interface QuestionRoom {
  /** One line only: the newest answer needs the rest. */
  readonly brief: boolean;
  /** How tall it may get by itself, in px. */
  readonly tall: number;
  /** And once the person opened it. */
  readonly opened: number;
}

/** A question of a few lines: its label, three lines and its buttons. */
const QUESTION = 148;
/** The least of one that isn't brief: its label, a line and its buttons. */
const SHORTEST = 96;
/** The least there always is of the answers. */
const ANSWERS = 48;

/** About half of the height for both, or what the newest answer leaves of it. */
function share(both: number, answer?: HTMLElement | null): QuestionRoom {
  const left = both - (answer?.offsetHeight ?? 0);
  const tall = Math.min(both * 0.55, left);
  const most = both - ANSWERS;
  // Opened, it still leaves the answer in its place, unless that would hide the question.
  const reading = answer ? readingRoom(answer) : ANSWERS;
  return {
    brief: !!answer && left < QUESTION,
    tall,
    opened: Math.min(most, Math.max(tall, both - reading, QUESTION)),
  };
}
const same = (a: QuestionRoom, b: QuestionRoom) =>
  a.brief === b.brief && a.tall === b.tall && a.opened === b.opened;

/** Two questions wait: each gets half, or a line when that is too little. */
export const halved = (room: QuestionRoom): QuestionRoom => ({
  brief: room.brief || room.opened / 2 < SHORTEST,
  tall: room.tall / 2,
  opened: room.opened / 2,
});

/**
 * The room of a question that waits below the answers. It is one line while
 * the newest answer is still being written, or when the end of that would be
 * out of view. The two boxes share one height, which is what counts here. So
 * the size of the question never changes the outcome, nothing goes back and
 * forth, and the answer above it stays where it is.
 */
export function useQuestionRoom(
  list: Box,
  waiting: Box,
  newest: LiveTurn | undefined,
): QuestionRoom {
  const [room, setRoom] = useState(() => share(0));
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
      const next = share(both, answer);
      setRoom((now) => (same(now, next) ? now : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(pane);
    if (answer) observer.observe(answer);
    return () => observer.disconnect();
  }, [list, waiting, id]);
  return useMemo(
    () => ({ ...room, brief: writing || room.brief }),
    [room, writing],
  );
}
