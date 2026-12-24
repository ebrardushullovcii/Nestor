import { HintTip } from "@renderer/components/ui/tooltip";
import type { AiReasoningEffort, LiveModelChoice } from "@nestor/contracts";
import { Check } from "lucide-react";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@renderer/components/ui/toggle-group";
import { EFFORT_LEVELS, effortLevels } from "./model-choices";

/**
 * How hard the chosen model thinks, beside the list as in T3 Code; in a
 * narrow window it sits under the list. Models that do not reason have none.
 */
export function EffortLevels(props: {
  /** Null while none is chosen. */
  model: string | null;
  reasoning: boolean;
  /** Those it accepts, when only some are known to work. */
  accepted: LiveModelChoice["efforts"];
  value: AiReasoningEffort;
  pick: (value: AiReasoningEffort) => void;
}) {
  const pick = (value: string) => {
    const level = EFFORT_LEVELS.find((each) => each.value === value);
    if (level) props.pick(level.value);
  };
  return (
    <div className="flex min-h-0 min-w-0 flex-col border-t border-border/70 [grid-area:effort] @min-[28rem]:border-t-0 @min-[28rem]:border-l">
      <div className="flex shrink-0 items-center gap-2 px-3 pt-2 text-sm @min-[28rem]:h-12 @min-[28rem]:border-b @min-[28rem]:border-border/70 @min-[28rem]:pt-0">
        <span className="text-muted-foreground">Effort</span>
        {props.model ? (
          <HintTip content={props.model}>
            <span className="ms-auto min-w-0 truncate text-xs text-muted-foreground">
              {props.model}
            </span>
          </HintTip>
        ) : null}
      </div>
      {props.reasoning ? (
        <ToggleGroup
          type="single"
          variant="row"
          size="row"
          spacing={0.5}
          role="radiogroup"
          aria-label="Reasoning effort"
          value={props.value}
          onValueChange={pick}
          className="grid w-full grid-cols-[repeat(3,auto)] items-stretch overflow-y-auto overscroll-contain p-1 @min-[28rem]:flex @min-[28rem]:flex-col"
        >
          {effortLevels(props.accepted).map((level) => (
            <ToggleGroupItem
              key={level.value}
              value={level.value}
              // Wide, the check alone marks the level.
              className="@min-[28rem]:aria-checked:bg-transparent @min-[28rem]:aria-checked:hover:bg-accent"
            >
              <span className="min-w-0 flex-1 truncate">{level.label}</span>
              {level.value === props.value ? (
                <Check aria-hidden className="size-3.5 shrink-0" />
              ) : null}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      ) : (
        <p className="px-3 py-2 text-xs text-muted-foreground">
          This model has no effort levels.
        </p>
      )}
    </div>
  );
}
