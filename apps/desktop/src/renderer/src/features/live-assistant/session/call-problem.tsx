import { X } from "lucide-react";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/utils";
import { SightFix } from "../meeting/sight-fix";
import { useLiveValue } from "../state/live-store";

/** A failed button, shortcut or screenshot, with the way out when there is one. */
export function CallProblem(props: {
  /** What this window's own buttons ran into. */
  own?: { text: string; dismiss: () => void };
  className?: string;
}) {
  const { own } = props;
  const problem = useLiveValue((view) => view.problem);
  const [dismissed, dismiss] = useState(problem);
  const shown = problem && problem !== dismissed ? problem : null;
  if (!own?.text && !shown) return null;
  return (
    <div
      role="alert"
      className={cn(
        "flex shrink-0 items-start gap-1 border-l-2 border-l-destructive pl-2 text-xs",
        props.className,
      )}
    >
      <div className="min-w-0 flex-1 py-1 [overflow-wrap:anywhere]">
        {shown ? (
          <SightFix
            problem={shown}
            wholeTab={() =>
              window.nestor.liveAssistant.screenshotWholeTab(shown.question)
            }
          />
        ) : (
          own?.text
        )}
      </div>
      <HintTip content="Dismiss">
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Dismiss"
          onClick={() => {
            dismiss(problem);
            own?.dismiss();
          }}
        >
          <X />
        </Button>
      </HintTip>
    </div>
  );
}
