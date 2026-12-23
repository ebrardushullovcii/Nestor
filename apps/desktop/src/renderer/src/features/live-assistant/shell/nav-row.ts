import { cva } from "class-variance-authority";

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
        true: "scroll-mb-6 bg-(--nav-active-surface) font-semibold text-primary",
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
