import { cva } from "class-variance-authority";

/** A model or effort row in the model switch: quiet until hovered or focused. */
export const PICKER_ROW =
  "flex items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none";

/** A one-line status inside a pane: loading, empty, failed or not offered. */
export const paneNoteVariants = cva("px-3 py-2 text-xs", {
  variants: {
    tone: {
      muted: "text-muted-foreground",
      destructive: "text-destructive",
    },
  },
  defaultVariants: { tone: "muted" },
});
