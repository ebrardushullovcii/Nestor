import { Agenda } from "./schedule-agenda";
import { PageHeader } from "@renderer/components/page-header";
import { Button } from "@renderer/components/ui/button";
import { InterviewSearch, type JobNavigation } from "../sidebar/job-list";
import { CalendarPanel } from "./schedule-calendar";
import { LoadingNote } from "../shell/loading-note";

type OverviewProps = JobNavigation & {
  rail: boolean;
};

export function SchedulePage(props: OverviewProps) {
  const { day, setDay: select } = props.schedule;
  const { schedule } = props;
  return (
    <div className="screen-scroll-area min-h-0 flex-1 overflow-y-auto p-4 pr-2 scroll-edge-shadow [--scroll-edge-inset:1rem]">
      <div className="mx-auto grid min-w-0 max-w-472 gap-5">
        <PageHeader
          title="Schedule"
          description="Every interview from Job Finder, by day."
        />
        {props.rail ? <InterviewSearch schedule={schedule} /> : null}
        <div className="grid min-w-0 items-start gap-5 min-[54rem]:grid-cols-[minmax(0,1fr)_17rem] min-[72rem]:grid-cols-[minmax(0,1fr)_21rem]">
          <CalendarPanel schedule={schedule} day={day} select={select} />
          <div className="grid min-w-0 gap-4 min-[54rem]:col-start-1 min-[54rem]:row-start-1">
            {day !== null || schedule.query ? (
              <div className="flex gap-2">
                {day !== null ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => select(null)}
                  >
                    Show all dates
                  </Button>
                ) : null}
                {schedule.query ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => schedule.setQuery("")}
                  >
                    Clear search
                  </Button>
                ) : null}
              </div>
            ) : null}
            {schedule.status === "error" ? (
              <div role="alert" className="flex items-center gap-2 text-sm">
                Couldn’t load interviews.{" "}
                <Button size="sm" variant="outline" onClick={schedule.refresh}>
                  Retry
                </Button>
              </div>
            ) : schedule.status === "loading" ? (
              <LoadingNote>Loading interviews…</LoadingNote>
            ) : (
              <Agenda nav={props} day={day} />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
