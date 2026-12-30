import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/cn";
import { Clock } from "lucide-react";
import type { dailyRunDisplay } from "./daily-run-display";
import type { dailyPopoverTrigger, useDailyPopover } from "./use-daily-popover";

export function renderDailyTrigger(input: {
  popover: ReturnType<typeof useDailyPopover>;
  display: ReturnType<typeof dailyRunDisplay>;
  trigger: ReturnType<typeof dailyPopoverTrigger>;
}) {
  const { triggerRef, open } = input.popover;
  const { schedule, isActive, isPaused, inlineSummary, hint } = input.display;
  const { togglePopover } = input.trigger;
  return (
    <HintTip
      content={`${hint ? `${hint} · ` : ""}Set a daily search time and choose which matches to shortlist or apply to.`}
    >
      <Button
        aria-expanded={open}
        aria-haspopup="dialog"
        className={cn(
          "gap-1.5 tabular-nums",
          isActive &&
            !isPaused &&
            "border-(--primary-fill) bg-(--info-surface) text-(--headline-primary)",
          schedule?.enabled &&
            !isActive &&
            "border-(--control-border) text-(--headline-primary)",
        )}
        data-daily-run-trigger
        onClick={togglePopover}
        ref={triggerRef}
        size="sm"
        type="button"
        variant="outline"
      >
        {isActive ? (
          <span
            aria-hidden="true"
            className={cn(
              "size-2 shrink-0 rounded-full",
              isPaused
                ? "bg-(--warning-text)"
                : "animate-pulse bg-(--primary-fill)",
            )}
          />
        ) : schedule?.enabled ? (
          <span
            aria-hidden="true"
            className="size-2 shrink-0 rounded-full bg-(--primary-fill)"
          />
        ) : (
          <Clock aria-hidden="true" className="size-3.5 text-foreground-soft" />
        )}
        <span>Daily search</span>
        {inlineSummary ? (
          <span className="hidden max-w-44 truncate font-normal text-foreground-soft xl:inline">
            · {inlineSummary}
          </span>
        ) : null}
      </Button>
    </HintTip>
  );
}
