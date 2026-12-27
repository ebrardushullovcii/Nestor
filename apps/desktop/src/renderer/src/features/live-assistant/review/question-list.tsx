import { ChevronDown, ListOrdered } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { useEffect, useRef } from "react";
import { Button } from "@renderer/components/ui/button";
import { POPOVER_SURFACE_CLASS } from "@renderer/components/ui/popover";
import { cn } from "@renderer/lib/utils";
import { AnswerLabel } from "./answer-label";
import type { CallQuestion } from "./call-questions";
import { SIDE_TITLE } from "./section-titles";

interface ListProps {
  questions: readonly CallQuestion[];
  /** The one being read. */
  current: string | undefined;
  go: (question: CallQuestion) => void;
}

const ROW =
  "grid w-full gap-0.5 rounded-(--radius-button) border-l-2 border-transparent py-1.5 pr-2 pl-3 text-left text-(length:--text-small) leading-5 text-foreground-soft aria-[current]:border-(--row-selected-bar) aria-[current]:bg-accent-tint aria-[current]:text-foreground";

function Row({ title, label, detail }: CallQuestion) {
  return (
    <>
      <span className="line-clamp-2 min-w-0">{title}</span>
      {detail ? (
        <span className="text-xs text-foreground-soft">{detail}</span>
      ) : null}
      {label ? <AnswerLabel label={label} className="text-xs" /> : null}
    </>
  );
}

const marked = (question: CallQuestion, current: string | undefined) =>
  question.id === current ? ("location" as const) : undefined;

/** Every question of the call beside it: where one is, and the way to another. */
export function QuestionList({ questions, current, go }: ListProps) {
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const pane = list.current;
    const row = pane?.querySelector<HTMLElement>("[aria-current]");
    if (!pane || !row) return;
    // Only the list moves, never the page around it.
    const above = row.offsetTop - pane.scrollTop;
    const below = above + row.offsetHeight - pane.clientHeight;
    if (above < 0) pane.scrollTop += above;
    else if (below > 0) pane.scrollTop += below;
  }, [current]);
  return (
    <nav
      aria-label="Questions"
      className="grid min-h-0 grid-rows-[auto_minmax(0,1fr)] gap-2"
    >
      <h2 className={SIDE_TITLE}>Questions</h2>
      <ol
        ref={list}
        data-scroll-gutter="none"
        className="relative min-h-0 *:not-last:mb-0.5 overflow-y-auto scroll-edge-shadow [--scroll-edge-inset:0px]"
      >
        {questions.map((question) => (
          <li key={question.id}>
            <button
              type="button"
              aria-current={marked(question, current)}
              className={cn(
                ROW,
                "transition-colors focus-ring focus-visible:-outline-offset-2 hover:bg-accent hover:text-foreground",
              )}
              onClick={() => go(question)}
            >
              <Row {...question} />
            </button>
          </li>
        ))}
      </ol>
    </nav>
  );
}

/** The same behind one button, where there is no room beside the conversation. */
export function QuestionMenu({ questions, current, go }: ListProps) {
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <Button size="sm" variant="soft">
          <ListOrdered /> Questions
          <span className="tabular-nums text-foreground-soft">
            {questions.length}
          </span>
          <ChevronDown className="size-3.5" />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={4}
          collisionPadding={8}
          // What is picked gets the focus, not this button again.
          onCloseAutoFocus={(event) => event.preventDefault()}
          className={cn(
            POPOVER_SURFACE_CLASS,
            "static grid max-h-[min(28rem,var(--radix-dropdown-menu-content-available-height))] w-88 gap-0.5 p-1",
          )}
        >
          {questions.map((question) => (
            <DropdownMenu.Item
              key={question.id}
              aria-current={marked(question, current)}
              className={cn(
                ROW,
                "cursor-default outline-none data-highlighted:bg-accent data-highlighted:text-foreground",
              )}
              onSelect={() => go(question)}
            >
              <Row {...question} />
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
