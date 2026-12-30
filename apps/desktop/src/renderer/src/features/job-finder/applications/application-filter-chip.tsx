import { HintTip } from "@renderer/components/ui/tooltip";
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
          "relative inline-flex shrink-0 items-center rounded-(--radius-small) leading-5 whitespace-nowrap outline-none hover:bg-accent hover:text-foreground active:bg-pressed focus-visible:z-10 focus-ring",
          props.toolbar
            ? "h-8 gap-1.5 px-2.5 text-(length:--text-small)"
            : "h-6 gap-1 px-1.5 text-xs",
          props.active
            ? "font-medium text-foreground after:absolute after:inset-x-1.5 after:bottom-0 after:h-0.5 after:bg-(--row-selected-bar)"
            : "text-foreground-soft",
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
