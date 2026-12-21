import { Agenda } from "./schedule-agenda";
import { CalendarDays } from "lucide-react";
import { useState } from "react";

import { PageHeader } from "@renderer/components/page-header";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/utils";
import { InterviewSearch, type JobNavigation } from "../shell/job-list";
import { CalendarPanel } from "./schedule-calendar";
import { LoadingNote } from "../shell/loading-note";

type OverviewProps = JobNavigation & {
  rail: boolean;
};

export function InterviewOverview(props: OverviewProps) {
  const { day, setDay: select } = props.schedule;
  const [calendar, show] = useState(false);
  const { schedule } = props;
  return (
    <div className="screen-scroll-area min-h-0 flex-1 overflow-y-auto p-4 pr-2">
      <div className="mx-auto grid min-w-0 max-w-472 gap-5">
        <ScheduleHeader calendar={calendar} show={show} />
        {props.rail ? <InterviewSearch schedule={schedule} /> : null}
        <div
          className={cn(
            "grid min-w-0",
            calendar &&
              "items-start gap-5 min-[54rem]:grid-cols-[minmax(0,1fr)_21rem]",
          )}
        >
          {calendar ? (
            <CalendarPanel
              schedule={schedule}
              day={day}
              select={(value) => {
                select(value);
                if (value !== null) show(false);
              }}
            />
          ) : null}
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

function ScheduleHeader({
  calendar,
  show,
}: {
  calendar: boolean;
  show: (next: boolean) => void;
}) {
  return (
    <PageHeader
      title="Interviews"
      description="Your interview schedule from Job Finder."
      actions={
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="outline"
            aria-expanded={calendar}
            onClick={() => show(!calendar)}
          >
            <CalendarDays />
            Calendar
          </Button>
        </div>
      }
    />
  );
}
