import { X } from "lucide-react";
import { cn } from "@renderer/lib/utils";
import { QuietButton } from "../shell/quiet-button";
import { SightFix } from "../meeting/sight-fix";
import type { CallNotice } from "./use-call-problem";

/** A failed button, shortcut or screenshot, with the way out when there is one. */
export function CallProblem(props: { notice: CallNotice; className?: string }) {
  const { problem, question, choosing, dismiss } = props.notice;
  if (!problem.message) return null;
  return (
    <div
      role="alert"
      className={cn(
        "flex shrink-0 items-start gap-1 border-l-2 border-l-destructive pl-2 text-xs",
        props.className,
      )}
    >
      <div className="min-w-0 flex-1 py-1 [overflow-wrap:anywhere]">
        <SightFix
          problem={problem}
          choosing={choosing}
          wholeTab={() =>
            window.nestor.liveAssistant.screenshotWholeTab(question)
          }
        />
      </div>
      <QuietButton icon={X} aria-label="Dismiss" onClick={dismiss} />
    </div>
  );
}
