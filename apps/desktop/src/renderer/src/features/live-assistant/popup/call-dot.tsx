import { cn } from "@renderer/lib/utils";
import { callLook } from "../readiness/hearing";

const COLOR = {
  heard: "bg-primary",
  quiet: "bg-muted-foreground",
  warning: "bg-(--warning-text)",
} as const;

/** The colour beside the call's status. */
export function CallDot({ status }: { status: string | undefined }) {
  return (
    <span
      aria-hidden
      className={cn("size-2 shrink-0 rounded-full", COLOR[callLook(status)])}
    />
  );
}
