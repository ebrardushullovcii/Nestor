import { LoadingPlaceholder } from "@renderer/components/ui/loading-placeholder";
import { cn } from "@renderer/lib/cn";
import { type ReactNode } from "react";
import { ListReadError } from "../../lists";
import { SCHEDULE_CARD_CLASS, ScheduleAgenda } from "./schedule-agenda";
import { MiniMonth, UndatedDisclosure } from "./schedule-mini-month";
import {
  ScheduleAgendaEmpty,
  ScheduleDayOne,
  ScheduleDetailSheet,
} from "./schedule-states";
import type { useSchedule } from "../use-schedule";
import type { useScheduleAgendaView } from "./use-schedule-agenda-view";
import type { useScheduleDialogs } from "../editing/use-schedule-dialogs";

export function ScheduleScreenBody({
  schedule,
  view,
  dialogs,
}: {
  schedule: ReturnType<typeof useSchedule>;
  view: ReturnType<typeof useScheduleAgendaView>;
  dialogs: ReturnType<typeof useScheduleDialogs>;
}) {
  const { data, now } = schedule;
  const { agenda, agendaRef, dayOne, imminentId, undated, miniMonth } = view;
  const { scope, filtered, clearFilters } = view.filters;
  const { selectedDay } = miniMonth;
  const { actions, sheet, setDate, closeSheet } = dialogs;
  const empty =
    agenda && agenda.total === 0 ? (
      <ScheduleAgendaEmpty
        filtered={filtered}
        onClearFilters={clearFilters}
        scope={scope}
        undatedCount={undated.length}
      />
    ) : null;

  let body: ReactNode;
  if (!data) {
    body = schedule.error ? (
      <ListReadError
        error={schedule.error}
        onRetry={schedule.reload}
        what="Schedule"
      />
    ) : (
      <LoadingPlaceholder>
        <p className="px-2 text-sm text-foreground-soft" role="status">
          Loading schedule…
        </p>
      </LoadingPlaceholder>
    );
  } else if (dayOne) {
    body = <ScheduleDayOne />;
  } else {
    body = (
      <div className="relative flex min-h-0 min-w-0 flex-1">
        {/* The open sheet takes the calendar's place, and the agenda keeps
            clear of it, so no row action sits half under its edge. */}
        <div
          className={cn(
            "grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)] gap-4",
            sheet
              ? "lg:pr-[29rem]"
              : "xl:grid-cols-[minmax(0,1fr)_18rem] min-[1400px]:grid-cols-[minmax(0,1fr)_19.5rem]",
          )}
        >
          {/* pt-2 inside each scroller: rows scroll away right at the
              header's hairline, 8px clear of it at rest (S3, S5), and a soft
              fade inside the final 24px of bottom padding. Both tabs
              reserve the same scrollbar gutter, even when one is short. */}
          <div
            className="@container min-h-0 min-w-0 overflow-y-auto overscroll-contain pt-2 pb-6 xl:pr-1 [mask-image:linear-gradient(to_bottom,black_calc(100%-1.5rem),transparent)]"
            data-locked-pane-scroll-region
            data-schedule-agenda
            ref={agendaRef}
          >
            {schedule.error ? (
              <ListReadError
                error={schedule.error}
                inline
                onRetry={schedule.reload}
                what="Schedule"
              />
            ) : null}
            {empty ??
              (agenda ? (
                <ScheduleAgenda
                  actions={actions}
                  agenda={agenda}
                  imminentId={imminentId}
                  now={now}
                  scope={scope}
                  selectedDay={selectedDay}
                  selectedEventId={sheet?.eventId ?? null}
                />
              ) : null)}
            {/* Narrow: after the dated entries, never above them; open
                when the agenda is empty so it is never missed. */}
            <UndatedDisclosure
              className={cn(SCHEDULE_CARD_CLASS, "mt-4 mb-4 p-3 xl:hidden")}
              defaultOpen={agenda?.total === 0}
              items={undated}
              onSetDate={setDate}
            />
          </div>
          <aside
            aria-label="Calendar"
            className={cn(
              "hidden min-h-0 min-w-0 flex-col gap-3 pt-2 pb-3",
              !sheet && "xl:flex",
            )}
            data-schedule-rail
          >
            <div className={cn(SCHEDULE_CARD_CLASS, "shrink-0 p-3")}>
              <MiniMonth {...miniMonth} />
            </div>
            <UndatedDisclosure
              className={cn(SCHEDULE_CARD_CLASS, "min-h-0 p-3")}
              defaultOpen
              items={undated}
              onSetDate={setDate}
            />
          </aside>
        </div>
        {sheet ? (
          <ScheduleDetailSheet jobId={sheet.jobId} onClose={closeSheet} />
        ) : null}
      </div>
    );
  }
  return body;
}
