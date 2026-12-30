import type { ScheduleEventItem } from "@nestor/contracts";
import { Plus } from "lucide-react";
import { useId, type ReactNode } from "react";

import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/cn";

import {
  dayHeading,
  type AgendaModel,
  type ScheduleScope,
} from "../application-detail/schedule-model";
import { ScheduleRow, type ScheduleRowActions } from "./schedule-row";

export const SCHEDULE_CARD_CLASS =
  "surface-panel-shell min-w-0 rounded-(--radius-panel) border border-(--surface-panel-border)";

/**
 * One spine for the agenda: Past due / Awaiting outcome wells and the unified
 * upcoming/past agenda card share the same 1px border and 14px (px-3.5) inset,
 * so every heading, time column and kind dot aligns on one vertical line (S1).
 */
const AGENDA_WELL_CLASS =
  "min-w-0 overflow-hidden rounded-(--radius-panel) border border-(--surface-panel-border) bg-(--surface-well)";

/**
 * The editorial agenda: Past due and Awaiting outcome first (Upcoming only),
 * then all dated days inside one unified surface card separated by calm day
 * header bands, nearest first (latest first on Past). Empty days are skipped.
 */
export function ScheduleAgenda(props: {
  agenda: AgendaModel;
  scope: ScheduleScope;
  now: Date;
  imminentId: number | null;
  selectedDay: string | null;
  selectedEventId: number | null;
  actions: ScheduleRowActions;
}) {
  const { agenda, now } = props;
  const row = (
    item: ScheduleEventItem,
    context: "day" | "section",
    awaiting = false,
  ) => (
    <ScheduleRow
      {...props.actions}
      awaiting={awaiting}
      context={context}
      imminent={item.event.id === props.imminentId}
      item={item}
      key={item.event.id}
      now={now}
      selected={item.event.id === props.selectedEventId}
    />
  );

  return (
    <div className="grid min-w-0 gap-4 pb-4">
      {agenda.pastDue.length > 0 ? (
        <AgendaSection
          count={agenda.pastDue.length}
          kind="past-due"
          title="Past due"
          warn
        >
          {agenda.pastDue.map((item) => row(item, "section"))}
        </AgendaSection>
      ) : null}
      {agenda.awaiting.length > 0 ? (
        <AgendaSection
          count={agenda.awaiting.length}
          kind="awaiting-outcome"
          title="Awaiting outcome"
        >
          {agenda.awaiting.map((item) => row(item, "section", true))}
        </AgendaSection>
      ) : null}
      {agenda.days.length > 0 ? (
        <div
          className={cn(SCHEDULE_CARD_CLASS, "grid min-w-0 overflow-hidden")}
          data-schedule-agenda-card
        >
          {agenda.quietWeek ? (
            <p
              className="border-b border-(--surface-panel-border) px-3.5 py-2.5 text-(length:--text-small) leading-5 text-foreground-soft"
              data-schedule-quiet-week
            >
              Nothing scheduled this week
            </p>
          ) : null}
          {agenda.days.map((day, index) => {
            const heading = dayHeading(day.date, now);
            const selected = day.key === props.selectedDay;
            return (
              <DayGroup
                dayKey={day.key}
                detail={heading.detail}
                first={index === 0 && !agenda.quietWeek}
                key={day.key}
                label={heading.label}
                selected={selected}
              >
                {day.items.map((item) => row(item, "day"))}
              </DayGroup>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

function AgendaSection(props: {
  kind: string;
  title: string;
  count: number;
  /** A 6px warning dot on a neutral surface (C2), never a yellow fill (C1). */
  warn?: boolean;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className={AGENDA_WELL_CLASS}
      data-schedule-section={props.kind}
    >
      <h2
        className="flex items-center gap-2 border-b border-(--surface-panel-border)/70 px-3.5 py-2 text-sm leading-5 font-semibold text-foreground"
        id={headingId}
      >
        {props.warn ? (
          <span
            aria-hidden="true"
            className="size-1.5 shrink-0 rounded-full bg-(--warning-text)"
          />
        ) : null}
        {props.title}
        <span className="text-xs leading-4 font-normal text-foreground-soft tabular-nums">
          {props.count.toLocaleString()}
        </span>
      </h2>
      <ul className="grid min-w-0 divide-y divide-(--surface-panel-border)/60">
        {props.children}
      </ul>
    </section>
  );
}

function DayGroup(props: {
  dayKey: string;
  label: string;
  detail: string;
  first: boolean;
  selected: boolean;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="min-w-0 scroll-mt-2"
      data-schedule-day-group={props.dayKey}
      data-selected={props.selected || undefined}
    >
      <h2
        className={cn(
          "flex min-h-8 items-baseline gap-2 border-b border-(--surface-panel-border)/70 bg-(--surface-well) px-3.5 py-1.5 text-sm leading-5 font-semibold text-foreground transition-colors duration-(--duration-fast)",
          !props.first && "border-t border-(--surface-panel-border)",
          props.selected && "bg-(--accent-tint)",
        )}
        id={headingId}
      >
        {props.label}
        <span className="text-(length:--text-small) leading-5 font-normal text-foreground-soft tabular-nums">
          {props.detail}
        </span>
      </h2>
      <ul className="grid min-w-0 divide-y divide-(--surface-panel-border)/60">
        {props.children}
      </ul>
    </section>
  );
}

/** One calm card for an empty agenda: what shows here, and what to do. */
export function ScheduleEmptyCard(props: {
  title: string;
  body: string;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(SCHEDULE_CARD_CLASS, "grid gap-3 p-5", props.className)}
      data-schedule-empty
    >
      <div className="grid gap-1">
        <h2 className="text-base leading-6 font-semibold text-foreground">
          {props.title}
        </h2>
        <p className="max-w-prose text-(length:--text-small) leading-5 text-foreground-soft">
          {props.body}
        </p>
      </div>
      {props.children ? (
        <div className="flex flex-wrap items-center gap-2">
          {props.children}
        </div>
      ) : null}
    </div>
  );
}

export function AddButton(props: { onClick: () => void }) {
  return (
    <Button
      data-schedule-add
      onClick={props.onClick}
      size="toolbar"
      type="button"
      variant="outline"
    >
      <Plus aria-hidden />
      Add
    </Button>
  );
}
