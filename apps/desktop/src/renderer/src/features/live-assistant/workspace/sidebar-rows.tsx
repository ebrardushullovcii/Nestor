import { cva } from "class-variance-authority";
import { useEffect, useRef } from "react";
import { Plus } from "lucide-react";
import type { LiveJobLink } from "@nestor/contracts";
import { cn } from "@renderer/lib/cn";

/**
 * A row in the jobs and rounds sidebar: a job, a round, a saved call or an
 * action. Its focus ring is inside, where the scroll pane can’t cut it.
 */
export const navRowVariants = cva(
  "min-w-0 rounded-(--radius-button) text-left focus-ring focus-visible:-outline-offset-2 hover:bg-accent",
  {
    variants: {
      size: {
        /** A company over its job title. */
        job: "grid px-2.5 py-1.5",
        /** One small line: a round, a saved call or an action. */
        round: "px-2 py-1.5 text-xs",
      },
      selected: {
        // Scrolled to, it clears the shadow at the end of the list.
        true: "scroll-mb-6 bg-(--nav-active-surface) hover:bg-(--nav-active-surface) font-semibold text-primary",
        false: "",
      },
    },
    defaultVariants: { size: "round", selected: false },
  },
);

/** The company line of a job row. */
export const NAV_ROW_TITLE =
  "truncate text-(length:--text-small) font-semibold";
/** The job title under it. */
export const NAV_ROW_DETAIL = "truncate text-xs text-muted-foreground";

const nearest = { block: "nearest" } as const;

/**
 * Each time a round or saved call is opened, brings its row and the company
 * above it into view, once this part of the list is `loaded`. Later scrolling
 * is the person's own.
 */
export function useOpenRowInView(opening: number, loaded: boolean) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const row = loaded && list.current?.querySelector("[aria-current=page]");
    if (!row) return;
    row.closest("[data-company]")?.firstElementChild?.scrollIntoView(nearest);
    row.scrollIntoView(nearest);
  }, [opening, loaded]);
  return list;
}

/** The rounds under a company, upcoming or past. */
export const ROUNDS =
  "grid min-w-0 ml-3 gap-0.5 border-l border-(--surface-panel-border) pl-2";

/** Below them: one more for the same job. */
export function AddRound(props: {
  job: LiveJobLink;
  add: (job: LiveJobLink) => void;
}) {
  return (
    <button
      type="button"
      className={cn(navRowVariants(), "flex items-center gap-1.5 text-primary")}
      onClick={() => props.add(props.job)}
    >
      <Plus className="size-3.5" />
      Add round
    </button>
  );
}
