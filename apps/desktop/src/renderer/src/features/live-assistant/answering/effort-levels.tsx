import type { AiReasoningEffort } from "@nestor/contracts";
import { Check } from "lucide-react";
import { cn } from "@renderer/lib/utils";
import { EFFORT_LEVELS } from "./model-choices";
import { PICKER_ROW, paneNoteVariants } from "./model-styles";

/**
 * How hard the chosen model thinks, beside the list as in T3 Code; in a
 * narrow window it sits under the list. Models that do not reason have none.
 */
export function EffortLevels(props: {
  model: string;
  reasoning: boolean;
  value: AiReasoningEffort;
  pick: (value: AiReasoningEffort) => void;
}) {
  return (
    <div className="flex min-h-0 min-w-0 flex-col border-t border-border/70 [grid-area:effort] @min-[28rem]:border-t-0 @min-[28rem]:border-l">
      <div className="flex shrink-0 items-center gap-2 px-3 pt-2 text-sm @min-[28rem]:h-12 @min-[28rem]:border-b @min-[28rem]:border-border/70 @min-[28rem]:pt-0">
        <span className="text-muted-foreground">Effort</span>
        <span
          className="ms-auto min-w-0 truncate text-xs text-muted-foreground"
          title={props.model}
        >
          {props.model}
        </span>
      </div>
      {props.reasoning ? (
        <div
          role="radiogroup"
          aria-label="Reasoning effort"
          className="grid grid-cols-3 gap-0.5 overflow-y-auto overscroll-contain p-1 @min-[28rem]:flex @min-[28rem]:flex-col"
        >
          {EFFORT_LEVELS.map((level) => (
            <button
              key={level.value}
              type="button"
              role="radio"
              aria-checked={level.value === props.value}
              onClick={() => props.pick(level.value)}
              className={cn(
                PICKER_ROW,
                "text-sm aria-checked:bg-accent/60 @min-[28rem]:aria-checked:bg-transparent",
              )}
            >
              <span className="min-w-0 flex-1 truncate">{level.label}</span>
              {level.value === props.value ? (
                <Check
                  aria-hidden
                  className="hidden size-3.5 shrink-0 @min-[28rem]:block"
                />
              ) : null}
            </button>
          ))}
        </div>
      ) : (
        <p className={paneNoteVariants()}>This model has no effort levels.</p>
      )}
    </div>
  );
}
