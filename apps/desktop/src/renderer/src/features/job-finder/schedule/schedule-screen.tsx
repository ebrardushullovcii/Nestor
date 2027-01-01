import { LockedScreenLayout } from "../shared/layout/locked-screen-layout";
import { PageHeader } from "../shared/layout/page-header";
import { ScheduleEventDialog } from "./editing/schedule-event-dialog";
import { ScheduleScreenBody } from "./agenda/schedule-screen-body";
import { ScheduleTabs, ScheduleToolbar } from "./agenda/schedule-toolbar";
import { useSchedule } from "./use-schedule";
import {
  useScheduleAgendaScroll,
  useScheduleAgendaView,
} from "./agenda/use-schedule-agenda-view";
import { useScheduleDialogs } from "./editing/use-schedule-dialogs";

/**
 * Schedule: every dated interview, assessment and reminder across active
 * applications, as a calm day-by-day agenda with a mini-month beside it.
 * A row opens its application over the agenda; the agenda keeps its place.
 */
export function ScheduleScreen() {
  const schedule = useSchedule();
  const { data, now } = schedule;

  const view = useScheduleAgendaView(schedule);
  const dialogs = useScheduleDialogs(
    now,
    view.miniMonth.selectedDay,
    data?.open ?? null,
  );
  useScheduleAgendaScroll(view, now);
  const { agenda, dayOne, miniMonth, undated } = view;
  const { kind, setKind, scope, setScope, text, setText } = view.filters;
  const { dialog, closeDialog, addEvent, setDate } = dialogs;
  // Already in place while the schedule is read, so the agenda lands where it
  // stays. A first day has nothing to search.
  const showsTools = data ? !dayOne : !schedule.error;
  const toolbar = (
    <ScheduleToolbar
      kind={kind}
      miniMonth={miniMonth}
      onAdd={() => addEvent()}
      onKindChange={setKind}
      onSetDate={setDate}
      onTextChange={setText}
      text={text}
      // On narrow empty Schedule, Needs a date is already expanded right
      // beneath the empty card; keep it out of the Calendar popover to avoid
      // duplicating it on screen.
      undated={agenda && agenda.total > 0 ? undated : []}
    />
  );

  return (
    <div className="h-full min-h-0" data-schedule-screen>
      <LockedScreenLayout
        contentClassName="flex flex-col overflow-hidden"
        lockContentHeight
        lockStacked
        // A hairline under the toolbar: scrolled rows pass under a crisp
        // edge, never sliced mid-letter in open space (S5).
        topClassName={
          showsTools ? "border-b border-(--surface-panel-border) pb-3" : "pb-3"
        }
        topContent={
          <div className="flex min-w-0 flex-col gap-3" data-schedule-header>
            <PageHeader
              description="Interviews, assignments and follow-ups"
              title="Schedule"
              {...(showsTools
                ? {
                    tabs: (
                      <ScheduleTabs onScopeChange={setScope} scope={scope} />
                    ),
                  }
                : {})}
            />
            {showsTools ? toolbar : null}
          </div>
        }
      >
        <ScheduleScreenBody schedule={schedule} view={view} dialogs={dialogs} />
        {dialog ? (
          <ScheduleEventDialog
            key={dialog.key}
            now={now}
            onClose={closeDialog}
            open={dialog.open}
            request={dialog.request}
          />
        ) : null}
      </LockedScreenLayout>
    </div>
  );
}
