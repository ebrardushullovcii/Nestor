import { HintTip } from "@renderer/components/ui/tooltip";
import {
  FILTER_CHIP_ACTIVE_CLASS,
  FILTER_CHIP_CLASS,
  FILTER_CHIP_XS_CLASS,
} from "@renderer/components/ui/chip";
import { CountFigure } from "../lists";
import { cn } from "@renderer/lib/cn";

export function FilterChip(props: {
  label: string;
  title?: string;
  count?: number;
  /** False while the count is unread (a failed first read): "–", not 0. */
  countKnown?: boolean;
  active: boolean;
  onClick: () => void;
  /** Beside 32px toolbar fields, the chip takes the same tier (K2). */
  toolbar?: boolean;
  /** Pipeline stage this chip counts, exposed with `data-count` for checks. */
  stageCount?: string;
}) {
  return (
    <HintTip content={props.title}>
      <button
        aria-pressed={props.active}
        data-count={
          props.stageCount !== undefined && (props.countKnown ?? true)
            ? props.count
            : undefined
        }
        data-stage-count={props.stageCount}
        className={cn(
          props.toolbar ? FILTER_CHIP_CLASS : FILTER_CHIP_XS_CLASS,
          !props.toolbar &&
            "@max-[62rem]/filters:gap-1 @max-[62rem]/filters:px-1.5",
          props.active && FILTER_CHIP_ACTIVE_CLASS,
        )}
        onClick={props.onClick}
        type="button"
      >
        {props.label}
        {props.count !== undefined ? (
          <CountFigure
            className="text-muted-foreground"
            count={props.count}
            known={props.countKnown ?? true}
            slot={`applications:${props.label}`}
          />
        ) : null}
      </button>
    </HintTip>
  );
}
