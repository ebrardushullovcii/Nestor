import type { LiveTurn } from "@nestor/contracts";
import { useLayoutEffect, useMemo, useState, type RefObject } from "react";
import { readingRoom } from "./follow-newest";

type Box = RefObject<HTMLDivElement | null>;

/** How much of the popup a question that waits below the answers may take. */
export interface QuestionRoom {
  /**
   * All of its card; two lines over its buttons; or, when there really is no
   * room, those two in one row with the button at its end.
   */
  readonly form: "card" | "lines" | "row";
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

/** A question of a few lines: its label, three lines and its buttons. */
const QUESTION = 148;
/** Two lines and its buttons, and a little air above. */
const LINES = 96;
/** The one before the newest: its label, and one line or two over its buttons. */
const EARLIER = { row: 52, lines: 112 } as const;
/** The gap between two that wait. */
const BETWEEN = 8;
/** The least there always is of the answers. */
const ANSWERS = 48;
/** An answer that is still growing: its question in one line, and four of its own. */
const GROWING = 144;

/** What is above the question: the newest answer, only older questions, or nothing. */
type Above = HTMLElement | "questions" | null;

interface Share extends Pick<QuestionRoom, "tall" | "opened"> {
  /** What nothing else needs. */
  readonly free: number;
  /** What stays however long the answer gets, so no question shrinks while it is read. */
  readonly kept: number;
  /** Below an answer. */
  readonly under: boolean;
}

/** With an answer above about half of the height for both, or what that leaves of it. Otherwise all that is free. */
function share(both: number, above: Above): Share {
  const most = above ? both - ANSWERS : both;
  if (!above || above === "questions")
    return { free: most, kept: most, tall: most, opened: most, under: false };
  const free = both - above.offsetHeight;
  const tall = Math.min(both * 0.55, free);
  // Opened, it still leaves the answer in its place, unless that would hide the question.
  const reading = readingRoom(above);
  return {
    free,
    kept: both - GROWING,
    tall,
    opened: Math.min(most, Math.max(tall, both - reading, QUESTION)),
    under: true,
  };
}
const same = (a: Share, b: Share) =>
  a.free === b.free &&
  a.kept === b.kept &&
  a.tall === b.tall &&
  a.opened === b.opened &&
  a.under === b.under;

const half = (height: number) => (height - BETWEEN) / 2;

/** While the answer above is being written it needs the room soon, so the question takes no more than its lines. */
function formOf(
  { free, kept }: Pick<Share, "free" | "kept">,
  writing: boolean,
): QuestionRoom["form"] {
  if (free >= QUESTION && !writing) return "card";
  return kept >= LINES ? "lines" : "row";
}

/** Two share it in halves while that is enough. Otherwise the newest comes first. */
function roomsOf(room: Share, writing: boolean): WaitingRoom {
  const { free, kept, tall, opened, under } = room;
  const one = {
    form: under ? formOf(room, writing) : "card",
    tall,
    opened,
  } as const;
  const each = {
    form: "card",
    tall: half(tall),
    opened: half(opened),
  } as const;
  if (each.tall >= QUESTION && !writing)
    return { one, newest: each, earlier: each };
  const form = kept - EARLIER.lines - BETWEEN >= QUESTION ? "lines" : "row";
  const less = EARLIER[form] + BETWEEN;
  return {
    one,
    newest: {
      form: formOf({ free: free - less, kept: kept - less }, writing),
      tall: Math.min(tall, free - less),
      opened: opened - less,
    },
    earlier: { form, tall: EARLIER[form], opened: each.opened },
  };
}

/**
 * The room of a question that waits below the answers. It is short while the
 * newest answer is still being written, or when the end of that would be out
 * of view. The two boxes share one height, which is what counts here. So the
 * size of the question never changes the outcome, nothing goes back and forth,
 * and the answer above it stays where it is.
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
  return useMemo(() => roomsOf(room, writing), [room, writing]);
}
