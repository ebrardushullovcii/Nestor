import { PrepareUndatedInterviewButton } from "./prepare-interview-button";
import type { ScheduleUndatedItem } from "@nestor/contracts";
import {
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";

import { Button } from "@renderer/components/ui/button";
import { Popover } from "@renderer/components/ui/popover";
import { useBoundedFloatingSurface } from "../shared/bounded-floating-surface";
import { useJobFinderOverlayOwnership } from "../shared/job-finder-overlay-ownership";
import { isImeComposingEvent } from "../shared/job-finder-shortcuts";
import { cn } from "@renderer/lib/cn";

import {
  addDays,
  addMonths,
  dayKey,
  formatFullDay,
  formatMonthYear,
  KIND_DOT_CLASS,
  KIND_LEGEND_LABEL,
  SCHEDULE_KINDS,
  startOfMonth,
  startOfWeek,
  UNDATED_DOT_CLASS,
  UNDATED_LABEL,
  weekdayShortName,
  type ScheduleKind,
} from "../application-detail/schedule-model";

export interface MiniMonthProps {
  /** First day of the month shown. */
  month: Date;
  onMonthChange: (month: Date) => void;
  selectedDay: string | null;
  onSelectDay: (key: string) => void;
  now: Date;
  kindsByDay: ReadonlyMap<string, ReadonlySet<ScheduleKind>>;
}

const KIND_ORDER = SCHEDULE_KINDS;

/**
 * A compact month: heading, Today and ‹ › to move, a Mon–Sun grid whose days
 * carry up to three dots (one per kind with an entry), and the dots' legend.
 */
export function MiniMonth(props: MiniMonthProps) {
  const { month, now } = props;
  const today = dayKey(now);
  const first = startOfWeek(startOfMonth(month));
  const weeks = Array.from({ length: 6 }, (_, week) =>
    Array.from({ length: 7 }, (_, day) => addDays(first, week * 7 + day)),
  );
  // Trailing weeks wholly in the next month are dropped (5 rows most months).
  const shownWeeks = weeks.filter(
    (week, index) =>
      index < 4 || week.some((day) => day.getMonth() === month.getMonth()),
  );
  const headingId = useId();

  return (
    <div className="grid min-w-0 gap-1.5" data-schedule-mini-month>
      <div className="flex min-w-0 items-center gap-0.5">
        <h2
          className="min-w-0 flex-1 truncate text-sm leading-5 font-semibold text-foreground"
          id={headingId}
          title={formatMonthYear(month)}
        >
          {formatMonthYear(month)}
        </h2>
        <Button
          className="px-1.5"
          onClick={() => {
            props.onMonthChange(startOfMonth(now));
            props.onSelectDay(today);
          }}
          size="xs"
          type="button"
          variant="ghost"
        >
          Today
        </Button>
        <Button
          aria-label="Previous month"
          onClick={() => props.onMonthChange(addMonths(month, -1))}
          size="icon-xs"
          title="Previous month"
          type="button"
          variant="ghost"
        >
          <ChevronLeft aria-hidden />
        </Button>
        <Button
          aria-label="Next month"
          onClick={() => props.onMonthChange(addMonths(month, 1))}
          size="icon-xs"
          title="Next month"
          type="button"
          variant="ghost"
        >
          <ChevronRight aria-hidden />
        </Button>
      </div>
      <div
        aria-labelledby={headingId}
        className="grid grid-cols-7 tabular-nums"
        role="group"
      >
        {(shownWeeks[0] ?? []).map((day) => (
          <span
            aria-hidden="true"
            className="grid h-6 place-items-center text-xs leading-4 text-muted-foreground"
            key={`weekday-${day.getDay()}`}
          >
            {weekdayShortName(day).slice(0, 2)}
          </span>
        ))}
        {shownWeeks.flat().map((day) => {
          const key = dayKey(day);
          const kinds = KIND_ORDER.filter((kind) =>
            props.kindsByDay.get(key)?.has(kind),
          );
          const inMonth = day.getMonth() === month.getMonth();
          const isToday = key === today;
          const selected = key === props.selectedDay;
          return (
            <span className="grid place-items-center" key={key}>
              <button
                aria-current={isToday ? "date" : undefined}
                aria-label={`${formatFullDay(day)}${kinds.length ? ` · ${kinds.map((kind) => KIND_LEGEND_LABEL[kind]).join(", ")}` : ""}`}
                aria-pressed={selected}
                className={cn(
                  "flex h-8 w-full max-w-8 min-w-6 flex-col items-center justify-center gap-0.5 rounded-(--radius-small) border border-transparent text-xs leading-4 outline-none transition-colors duration-(--duration-fast) focus-ring hover:bg-accent",
                  inMonth ? "text-foreground" : "text-muted-foreground",
                  isToday && "border-primary font-semibold text-primary",
                  selected && "bg-(--accent-tint) hover:bg-(--accent-tint)",
                )}
                data-schedule-day={key}
                data-schedule-day-today={isToday || undefined}
                onClick={() => props.onSelectDay(key)}
                type="button"
              >
                {day.getDate()}
                <span aria-hidden="true" className="flex h-1 gap-0.5">
                  {kinds.map((kind) => (
                    <span
                      className={cn(
                        "size-1 rounded-full",
                        KIND_DOT_CLASS[kind],
                      )}
                      key={kind}
                    />
                  ))}
                </span>
              </button>
            </span>
          );
        })}
      </div>
      <ul
        aria-label="Legend"
        className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs leading-4 text-foreground-soft"
      >
        {KIND_ORDER.map((kind) => (
          <li className="flex items-center gap-1" key={kind}>
            <span
              aria-hidden="true"
              className={cn("size-1.5 rounded-full", KIND_DOT_CLASS[kind])}
            />
            {KIND_LEGEND_LABEL[kind]}
          </li>
        ))}
      </ul>
    </div>
  );
}

const UNDATED_PREVIEW = 2;

/**
 * Roles at the interview, assessment or offer stage with nothing dated: a
 * collapsible list with `Set date` on each. Rendered only when there are some.
 */
export function UndatedDisclosure(props: {
  items: readonly ScheduleUndatedItem[];
  defaultOpen: boolean;
  onSetDate: (item: ScheduleUndatedItem) => void;
  className?: string;
}) {
  const [open, setOpen] = useState(props.defaultOpen);
  const [showAll, setShowAll] = useState(false);
  const listId = useId();
  if (props.items.length === 0) return null;
  const shown = showAll ? props.items : props.items.slice(0, UNDATED_PREVIEW);
  return (
    <section
      aria-label="Needs a date"
      className={cn("flex min-h-0 min-w-0 flex-col gap-1", props.className)}
      data-schedule-undated
    >
      <button
        aria-controls={listId}
        aria-expanded={open}
        className="flex min-h-8 w-full shrink-0 items-center gap-1.5 rounded-(--radius-small) px-1 text-left text-sm leading-5 font-semibold text-foreground outline-none focus-ring hover:bg-accent"
        onClick={() => setOpen((value) => !value)}
        type="button"
      >
        <ChevronDown
          aria-hidden
          className={cn(
            "size-4 shrink-0 text-muted-foreground transition-transform duration-(--duration-fast)",
            !open && "-rotate-90",
          )}
        />
        <span className="min-w-0 flex-1 truncate">Needs a date</span>
        <span className="text-xs leading-4 font-normal text-foreground-soft tabular-nums">
          {props.items.length.toLocaleString()}
        </span>
      </button>
      {open ? (
        <div className="flex min-h-0 flex-1 flex-col gap-1" id={listId}>
          <ul className="grid min-h-0 flex-1 min-w-0 gap-0.5 overflow-y-auto overscroll-contain">
            {shown.map((item) => (
              // Company (wrapping up to 2 lines, never clipped) + Set date on top,
              // full-width Stage · Role below so neither company nor stage clips (D2, D3).
              <li
                className="grid min-h-12 min-w-0 content-center gap-0.5 px-1 py-1"
                data-schedule-undated-row
                key={item.jobId}
              >
                <div className="flex min-w-0 flex-wrap items-start gap-x-2 gap-y-1">
                  <span
                    aria-hidden="true"
                    className="flex h-lh shrink-0 items-center text-sm leading-5"
                  >
                    <span
                      className={cn(
                        "size-1.5 rounded-full",
                        UNDATED_DOT_CLASS[item.status],
                      )}
                    />
                  </span>
                  <span
                    className="min-w-0 flex-1 line-clamp-2 break-words text-sm leading-5 font-medium text-foreground"
                    data-schedule-undated-company
                    title={item.company}
                  >
                    {item.company}
                  </span>
                  <div className="ml-auto flex shrink-0 items-center gap-1">
                    {item.status === "interview" ? (
                      <PrepareUndatedInterviewButton
                        jobId={item.jobId}
                        label={item.company}
                      />
                    ) : null}
                    <button
                      aria-label={`Set a date for ${item.company}, ${item.title} (${UNDATED_LABEL[item.status]})`}
                      className="min-h-6 shrink-0 rounded-(--radius-small) px-1.5 text-(length:--text-small) leading-5 font-medium text-primary outline-none focus-ring hover:bg-accent"
                      onClick={() => props.onSetDate(item)}
                      type="button"
                    >
                      Set date
                    </button>
                  </div>
                </div>
                <span
                  className="line-clamp-2 break-words pl-3.5 text-(length:--text-small) leading-5 text-foreground-soft"
                  title={`${UNDATED_LABEL[item.status]} · ${item.title}`}
                >
                  <span
                    className="font-medium text-foreground-soft"
                    data-schedule-undated-stage
                  >
                    {UNDATED_LABEL[item.status]}
                  </span>
                  {" · "}
                  {item.title}
                </span>
              </li>
            ))}
          </ul>
          {props.items.length > UNDATED_PREVIEW ? (
            <button
              className="min-h-6 shrink-0 self-start rounded-(--radius-small) px-1 text-(length:--text-small) leading-5 text-foreground-soft outline-none focus-ring hover:bg-accent hover:text-foreground"
              onClick={() => setShowAll((value) => !value)}
              type="button"
            >
              {showAll
                ? "Show fewer"
                : `Show all ${props.items.length.toLocaleString()}`}
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

const CALENDAR_POPOVER_WIDTH_PX = 272;

/**
 * Below the side-by-side width the rail is hidden; this toolbar button opens
 * the same mini-month over the agenda, with the rail's "Needs a date" list
 * under it so a role still waiting for a date is one click away here too.
 */
export function CalendarPopoverButton(
  props: MiniMonthProps & {
    className?: string;
    undated: readonly ScheduleUndatedItem[];
    onSetDate: (item: ScheduleUndatedItem) => void;
  },
) {
  const { onSelectDay, onSetDate, undated, className, ...miniMonth } = props;
  const surfaceId = useId();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);
  const { isTopmost } = useJobFinderOverlayOwnership({
    active: open,
    close: () => close(true),
  });
  const placement = useBoundedFloatingSurface({
    alignment: "end",
    open,
    preferredWidth: CALENDAR_POPOVER_WIDTH_PX,
    triggerRef,
  });

  useEffect(() => {
    if (!open) return undefined;
    const onPointer = (event: PointerEvent) => {
      const target = event.target;
      if (
        target instanceof Node &&
        !triggerRef.current?.contains(target) &&
        !surfaceRef.current?.contains(target)
      )
        close(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isImeComposingEvent(event)) return;
      if (event.key !== "Escape" || !isTopmost()) return;
      event.preventDefault();
      event.stopPropagation();
      close(true);
    };
    document.addEventListener("pointerdown", onPointer);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [close, isTopmost, open]);

  return (
    <>
      <Button
        aria-controls={open ? surfaceId : undefined}
        aria-expanded={open}
        aria-haspopup="dialog"
        className={className}
        data-schedule-calendar-button
        onClick={() => (open ? close(false) : setOpen(true))}
        ref={triggerRef}
        size="toolbar"
        type="button"
        variant="ghost"
      >
        <CalendarDays aria-hidden />
        Calendar
      </Button>
      {placement ? (
        <Popover
          className="p-3"
          id={surfaceId}
          label="Calendar"
          open={open}
          placement={{
            left: placement.left,
            maxHeight: placement.maxHeight,
            top: placement.top,
            width: placement.width,
          }}
          ref={surfaceRef}
        >
          <MiniMonth
            {...miniMonth}
            onSelectDay={(key) => {
              close(false);
              onSelectDay(key);
            }}
          />
          <UndatedDisclosure
            className="mt-3 border-t border-(--surface-panel-border) pt-3"
            defaultOpen={false}
            items={undated}
            onSetDate={(item) => {
              close(false);
              onSetDate(item);
            }}
          />
        </Popover>
      ) : null}
    </>
  );
}
