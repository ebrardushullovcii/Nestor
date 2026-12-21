import type { ReactNode } from "react";
import { Spinner } from "@renderer/components/ui/spinner";
import { cn } from "@renderer/lib/utils";

/** A "Loading …" line with a spinner; the text is what assistive tech reads. */
export function LoadingNote(props: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <p role="status" className={cn("flex items-center gap-2", props.className)}>
      <Spinner aria-hidden />
      {props.children}
    </p>
  );
}
