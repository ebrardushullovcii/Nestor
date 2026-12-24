import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { CallQuestion } from "./call-questions";

type Root = RefObject<HTMLElement | null>;

/** Shows for a moment where a jump ended, with some room around the text. */
const LANDED = {
  backgroundColor: "var(--accent-tint)",
  boxShadow: "0 0 0 0.625rem var(--accent-tint)",
};

/** The part of the page that scrolls. */
export const scrollPane = (inside: Element | null) =>
  inside?.closest<HTMLElement>("[data-review-pane]") ?? null;

function placeOf(root: HTMLElement | null, { line, turn }: CallQuestion) {
  for (const id of [line, turn]) {
    const place =
      id && root?.querySelector(`[data-place~="${CSS.escape(id)}"]`);
    if (place instanceof HTMLElement) return place;
  }
  return null;
}

/** The last question that starts above the upper third, or the first one. */
function inView(
  pane: HTMLElement,
  root: HTMLElement | null,
  questions: readonly CallQuestion[],
) {
  const { top } = pane.getBoundingClientRect();
  const atEnd = pane.scrollHeight - pane.clientHeight - pane.scrollTop < 2;
  const line = atEnd ? Infinity : top + pane.clientHeight / 3;
  let current = questions[0]?.id;
  for (const question of questions) {
    const place = placeOf(root, question);
    if (!place) continue;
    if (place.getBoundingClientRect().top > line) break;
    current = question.id;
  }
  return current;
}

/** Which question is being read, and how to go to another. */
export function useQuestionInView(
  root: Root,
  questions: readonly CallQuestion[],
  view: string,
) {
  const [current, setCurrent] = useState<string>();
  /** The one that was chosen, as long as the page stays where that brought it. */
  const chosen = useRef<{ id: string; top: number } | null>(null);
  useEffect(() => {
    const pane = scrollPane(root.current);
    if (!pane) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const { id, top } = chosen.current ?? {};
      if (id && top !== undefined && Math.abs(top - pane.scrollTop) < 2)
        return setCurrent(id);
      chosen.current = null;
      setCurrent(inView(pane, root.current, questions));
    };
    const schedule = () => {
      frame ||= requestAnimationFrame(measure);
    };
    schedule();
    pane.addEventListener("scroll", schedule, { passive: true });
    return () => {
      pane.removeEventListener("scroll", schedule);
      cancelAnimationFrame(frame);
    };
  }, [root, questions, view]);
  const go = useCallback(
    (question: CallQuestion) => {
      const place = placeOf(root.current, question);
      const pane = scrollPane(place);
      if (!place || !pane) return;
      place.scrollIntoView();
      chosen.current = { id: question.id, top: pane.scrollTop };
      setCurrent(question.id);
      place.tabIndex = -1;
      place.focus({ preventScroll: true });
      place.animate([LANDED, {}], { duration: 1600, easing: "ease-in" });
    },
    [root],
  );
  return { current, go };
}
