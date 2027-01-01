import type { ScheduleEventItem } from "@nestor/contracts";
import { Plus } from "lucide-react";
import { useId, type ReactNode } from "react";

import { dayHeading } from "@renderer/lib/day-names";
import { ScheduleDayHeading } from "@renderer/components/schedule-row";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/cn";

import {
  type AgendaModel,
  type ScheduleScope,
} from "../../application-detail/tracking/schedule-model";
import { ScheduleRow, type ScheduleRowActions } from "./schedule-row";

export const SCHEDULE_CARD_CLASS =
  "surface-panel-shell min-w-0 rounded-(--radius-panel) border border-(--surface-panel-border)";

/** Past due and Awaiting outcome come first, then the dated groups. */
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
        <div className="grid min-w-0 gap-4" data-schedule-agenda-card>
          {agenda.quietWeek ? (
            <p
              className="text-(length:--text-small) leading-5 text-foreground-soft"
              data-schedule-quiet-week
            >
              Nothing scheduled this week
            </p>
          ) : null}
          {agenda.days.map((day) => {
            const heading = dayHeading(day.date, now);
            const selected = day.key === props.selectedDay;
            return (
              <DayGroup
                dayKey={day.key}
                detail={heading.detail}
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
      className="grid min-w-0 gap-2"
      data-schedule-section={props.kind}
    >
      <ScheduleDayHeading id={headingId} detail={props.count.toLocaleString()}>
        {props.warn ? (
          <span
            aria-hidden="true"
            className="size-1.5 shrink-0 rounded-full bg-(--warning-text)"
          />
        ) : null}
        {props.title}
      </ScheduleDayHeading>
      <ul className={cn(SCHEDULE_CARD_CLASS, "grid overflow-hidden")}>
        {props.children}
      </ul>
    </section>
  );
}

function DayGroup(props: {
  dayKey: string;
  label: string;
  detail: string;
  selected: boolean;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="grid min-w-0 scroll-mt-2 gap-2"
      data-schedule-day-group={props.dayKey}
      data-selected={props.selected || undefined}
    >
      <ScheduleDayHeading
        id={headingId}
        detail={props.detail}
        selected={props.selected}
      >
        {props.label}
      </ScheduleDayHeading>
      <ul className={cn(SCHEDULE_CARD_CLASS, "grid overflow-hidden")}>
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
      variant="soft"
    >
      <Plus aria-hidden />
      Add
    </Button>
  );
}
