import type { ReactElement, ReactNode } from "react";
import { Item } from "@renderer/components/ui/item";
import { cn } from "@renderer/lib/cn";

/** The content of either schedule supplies its own link, actions and time. */
export const SCHEDULE_ROW_CLASS =
  "min-h-14 gap-x-3 border-(--surface-panel-border)/60 px-3.5 py-2.5 first:rounded-t-[calc(var(--radius-panel)-1px)] last:rounded-b-[calc(var(--radius-panel)-1px)]";

export function ScheduleRowFrame({
  children,
  className,
}: {
  children: ReactElement;
  className?: string;
}) {
  return (
    <Item asChild variant="list" className={cn(SCHEDULE_ROW_CLASS, className)}>
      {children}
    </Item>
  );
}

export function ScheduleDayHeading({
  children,
  detail,
  id,
  selected,
}: {
  children: ReactNode;
  detail?: string | undefined;
  id?: string;
  selected?: boolean;
}) {
  return (
    <h2
      id={id}
      className={cn(
        "flex items-baseline gap-2 text-sm leading-5 font-semibold text-foreground",
        selected && "text-primary",
      )}
    >
      {children}
      {detail ? (
        <span className="text-(length:--text-small) leading-5 font-normal text-foreground-soft tabular-nums">
          {detail}
        </span>
      ) : null}
    </h2>
  );
}
