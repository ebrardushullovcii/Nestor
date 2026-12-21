import type { LiveTurn } from "@nestor/contracts";
import { useEffect, useState, type RefObject } from "react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@renderer/components/ui/tooltip";
import { useMessageScroller } from "@renderer/components/ui/message-scroller";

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

/**
 * Brings a question to the top. One the list cannot lift that far goes to the
 * end instead, which resumes following and leaves no blank space below it.
 */
function useJump(list: Pane) {
  const { scrollToEnd, scrollToMessage } = useMessageScroller();
  return (id: string) => {
    const pane = list.current;
    const item = pane?.querySelector<HTMLElement>(
      `[data-message-id="${CSS.escape(id)}"]`,
    );
    if (!pane || !item) return;
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const behavior: ScrollBehavior = reduce ? "auto" : "smooth";
    const options = { behavior, scrollMargin: 4 };
    const content = getComputedStyle(item.parentElement ?? pane);
    const top =
      item.getBoundingClientRect().top -
      pane.getBoundingClientRect().top +
      pane.scrollTop -
      (parseFloat(content.paddingTop) || 0) -
      options.scrollMargin;
    if (top >= pane.scrollHeight - pane.clientHeight - 1) scrollToEnd(options);
    else scrollToMessage(id, { ...options, align: "start" });
  };
}

const title = (turn: LiveTurn) =>
  turn.question || turn.heard || "Image question";

/** Questions this rail lists; it shows from two on. */
export const railTurns = (turns: readonly LiveTurn[]) =>
  turns.filter((turn) => turn.status !== "skipped");

/** One line per question on the chat's edge: hover to read it, click to go there. */
export function QuestionRail({
  turns,
  list,
}: {
  turns: readonly LiveTurn[];
  list: Pane;
}) {
  const asked = railTurns(turns);
  const active = useActiveTurn(list, asked.length);
  const jump = useJump(list);
  if (asked.length < 2) return null;
  return (
    <nav
      aria-label="Questions"
      className="absolute inset-y-2 right-0 flex w-5 flex-col items-end justify-center overflow-hidden"
    >
      {asked.map((turn, index) => (
        <Tooltip key={turn.id} delayDuration={150}>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={`Question ${index + 1}: ${title(turn)}`}
              aria-current={active === turn.id ? "location" : undefined}
              onClick={() => jump(turn.id)}
              className="group/rail flex max-h-3 min-h-1 w-5 flex-1 items-center justify-end rounded-sm focus-ring"
            >
              <span className="h-0.5 w-2.5 rounded-full bg-muted-foreground/45 transition-[width,background-color] duration-150 group-hover/rail:w-4 group-hover/rail:bg-foreground-soft group-aria-[current]/rail:w-4 group-aria-[current]/rail:bg-primary" />
            </button>
          </TooltipTrigger>
          <TooltipContent
            side="left"
            className="max-w-64 [overflow-wrap:anywhere]"
          >
            <span className="line-clamp-3">{title(turn)}</span>
          </TooltipContent>
        </Tooltip>
      ))}
    </nav>
  );
}
