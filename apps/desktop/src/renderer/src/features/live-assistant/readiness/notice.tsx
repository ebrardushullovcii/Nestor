import type { ComponentProps } from "react";
import { Alert } from "@renderer/components/ui/alert";
import { cn } from "@renderer/lib/utils";

/** The bar at its side says how serious it is; the words stay easy to read. */
const WEIGHT = {
  /** The call isn't heard. Nothing matters more. */
  problem: "border-destructive font-medium",
  /** Something doesn't work until they do something. */
  warning: "",
  /** Good to know. Nothing is wrong. */
  quiet: "border-(--border-strong)",
};
export type NoticeWeight = keyof typeof WEIGHT;

/** Its words: as high as a small button, so both stand on one line, and the X beside them. */
export const NOTICE_TEXT =
  "min-w-0 flex-1 basis-40 py-1 text-xs leading-4 [overflow-wrap:anywhere]";

/**
 * The one look of what a call has to say about its sound, its setup, the
 * meeting and the shortcuts: a neutral box with a bar (C2). What helps stands
 * behind the words or below them.
 */
export function Notice({
  weight,
  className,
  children,
  ...props
}: ComponentProps<"div"> & { weight: NoticeWeight }) {
  return (
    <Alert
      variant="warning"
      size="compact"
      data-weight={weight}
      className={cn(
        "block w-auto shrink-0 px-3 py-1.5 popup-small:px-2 popup-short:py-0.5",
        WEIGHT[weight],
        className,
      )}
      {...props}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        {children}
      </div>
    </Alert>
  );
}
