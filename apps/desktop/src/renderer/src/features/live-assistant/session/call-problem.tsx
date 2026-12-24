import { X } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/utils";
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
      <HintTip content="Dismiss">
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Dismiss"
          onClick={dismiss}
        >
          <X />
        </Button>
      </HintTip>
    </div>
  );
}
