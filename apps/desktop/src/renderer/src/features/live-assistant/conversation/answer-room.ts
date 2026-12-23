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
/** The gap between two that wait. */
const BETWEEN = 8;
/** The least there always is of the answers. */
const ANSWERS = 48;

/** What is above the question: the newest answer, only older questions, or nothing. */
type Above = HTMLElement | "questions" | null;

/** With an answer above about half of the height for both, or what that leaves of it. Otherwise all that is free. */
function share(both: number, above: Above): QuestionRoom {
  const most = above ? both - ANSWERS : both;
  if (!above || above === "questions")
    return { brief: false, tall: most, opened: most };
  const left = both - above.offsetHeight;
  const tall = Math.min(both * 0.55, left);
  // Opened, it still leaves the answer in its place, unless that would hide the question.
  const reading = readingRoom(above);
  return {
    brief: left < QUESTION,
    tall,
    opened: Math.min(most, Math.max(tall, both - reading, QUESTION)),
  };
}
const same = (a: QuestionRoom, b: QuestionRoom) =>
  a.brief === b.brief && a.tall === b.tall && a.opened === b.opened;

const half = (height: number) => (height - BETWEEN) / 2;
/** Two questions wait: each gets half, or a line when that is too little. */
export const halved = (room: QuestionRoom): QuestionRoom => ({
  brief: room.brief || half(room.opened) < SHORTEST,
  tall: half(room.tall),
  opened: half(room.opened),
});

/**
 * The room of a question that waits below the answers. It is one line while
 * the newest answer is still being written, or when the end of that would be
 * out of view. The two boxes share one height, which is what counts here. So
 * the size of the question never changes the outcome, nothing goes back and
 * forth, and the answer above it stays where it is.
 */
export function useQuestionRoom(props: {
  list: Box;
  waiting: Box;
  newest: LiveTurn | undefined;
  /** Nothing at all stands above it. */
  alone: boolean;
}): QuestionRoom {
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
      const next = share(both, answer ?? (alone ? null : "questions"));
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
  return useMemo(
    () => ({ ...room, brief: writing || room.brief }),
    [room, writing],
  );
}
