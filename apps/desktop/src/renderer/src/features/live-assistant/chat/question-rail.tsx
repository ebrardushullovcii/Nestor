import type { LiveTurn } from "@nestor/contracts";
import { titleOf } from "./asked-by";
import { memo, useEffect, useState, type RefObject } from "react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@renderer/components/ui/tooltip";

type Pane = RefObject<HTMLDivElement | null>;

const articles = (pane: HTMLElement) =>
  pane.querySelectorAll<HTMLElement>("[data-turn-id]");

/** The question at the top third of the chat, or the last one at the bottom. */
function useActiveTurn(list: Pane, count: number) {
  const [active, setActive] = useState<string>();
  useEffect(() => {
    const pane = list.current;
    if (!pane || count < 2) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const top = pane.getBoundingClientRect().top + pane.clientHeight / 3;
      const atEnd = pane.scrollHeight - pane.clientHeight - pane.scrollTop < 24;
      let current: string | undefined;
      for (const article of articles(pane)) {
        if (!atEnd && article.getBoundingClientRect().top > top) break;
        current = article.dataset.turnId;
      }
      setActive(current);
    };
    const schedule = () => {
      frame ||= requestAnimationFrame(measure);
    };
    measure();
    pane.addEventListener("scroll", schedule, { passive: true });
    return () => {
      pane.removeEventListener("scroll", schedule);
      cancelAnimationFrame(frame);
    };
  }, [list, count]);
  return active;
}

/** Brings a question to the top of the chat; the end is as far as it goes. */
function jump(list: Pane, id: string) {
  const pane = list.current;
  const item = pane?.querySelector(`[data-message-id="${CSS.escape(id)}"]`);
  if (!pane || !item) return;
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const from = pane.getBoundingClientRect().top + 8;
  const top = item.getBoundingClientRect().top - from;
  // Animate nearby moves, but don't scroll through minutes of unrelated answers.
  const nearby = Math.abs(top) <= pane.clientHeight;
  pane.scrollBy({
    top,
    behavior: nearby && !reduce ? "smooth" : "instant",
  });
}

/**
 * One line per question in a lane of its own past the scrollbar: point at it to
 * read the question, click to go there. A small popup keeps the width for text.
 */
export function QuestionRail({
  turns,
  list,
}: {
  turns: readonly LiveTurn[];
  list: Pane;
}) {
  const asked = turns.filter((turn) => turn.status !== "skipped");
  const active = useActiveTurn(list, asked.length);
  if (asked.length < 2) return null;
  return (
    <nav
      aria-label="Questions"
      className="group/rail absolute inset-y-2 -right-3 flex w-3 flex-col justify-center popup-small:hidden"
    >
      {asked.map((turn, index) => (
        <QuestionLink
          key={turn.id}
          list={list}
          id={turn.id}
          title={titleOf(turn)}
          index={index}
          active={active === turn.id}
        />
      ))}
    </nav>
  );
}

// Streaming changes the answer, but almost never the question or its shortcut.
const QuestionLink = memo(function QuestionLink({
  list,
  id,
  title,
  index,
  active,
}: {
  list: Pane;
  id: string;
  title: string;
  index: number;
  active: boolean;
}) {
  return (
    <Tooltip delayDuration={150}>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={`Question ${index + 1}: ${title}`}
          aria-current={active ? "location" : undefined}
          onClick={() => jump(list, id)}
          className="group/line flex max-h-6 min-h-1 w-3 flex-1 items-center justify-end rounded-sm focus-ring"
        >
          <span // Beside the words it would read as a dash, so it shows once the mouse is over the answers.
            className="mr-1 h-0.5 w-1.5 rounded-full bg-transparent transition-[width,background-color] duration-150 group-hover/chat:bg-muted-foreground/60 group-focus-within/rail:bg-muted-foreground/60 group-aria-[current]/line:w-2 group-hover/chat:group-aria-[current]/line:bg-muted-foreground group-hover/line:w-2 group-hover/line:bg-foreground-soft"
          />
        </button>
      </TooltipTrigger>
      <TooltipContent side="left" className="max-w-64 [overflow-wrap:anywhere]">
        <span className="line-clamp-3">{title}</span>
      </TooltipContent>
    </Tooltip>
  );
});
