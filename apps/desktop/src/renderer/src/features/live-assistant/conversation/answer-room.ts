import type { LiveTurn } from "@nestor/contracts";
import { useLayoutEffect, useState, type RefObject } from "react";

type Box = RefObject<HTMLDivElement | null>;
/** As tall as a waiting question gets: its label, three lines and its buttons. */
const QUESTION = 148;

/**
 * Whether the newest answer needs the room of a question that waits below it:
 * it is still being written, or its end would be out of view. The two boxes
 * share one height, which is what counts here. So the size of the question
 * never changes the outcome, and nothing goes back and forth.
 */
export function useAnswerNeedsRoom(
  list: Box,
  waiting: Box,
  newest: LiveTurn | undefined,
) {
  const [full, setFull] = useState(false);
  const id = newest?.id;
  useLayoutEffect(() => {
    const pane = list.current;
    const below = waiting.current;
    const answer = id
      ? pane?.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(id)}"]`)
      : null;
    if (!pane || !below || !answer) return setFull(false);
    const measure = () => {
      const both = pane.clientHeight + below.offsetHeight;
      setFull(answer.offsetHeight > both - QUESTION);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(pane);
    observer.observe(answer);
    return () => observer.disconnect();
  }, [list, waiting, id]);
  return newest?.status === "streaming" || full;
}
