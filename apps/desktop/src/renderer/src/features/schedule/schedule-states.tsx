import { useNavigate } from "react-router-dom";

import { Button } from "@renderer/components/ui/button";
import { ApplicationDetail } from "@renderer/features/applications/application-detail";
import { BoardDetailSheet } from "@renderer/features/applications/applications-board";
import { JOB_FINDER_ROUTE_PATHS } from "@renderer/features/job-finder/lib/job-finder-route-hrefs";

import { ScheduleEmptyCard } from "./schedule-agenda";
import type { ScheduleScope } from "./schedule-model";

/** Day 1: no application yet, so no calendar grid either; where to start. */
export function ScheduleDayOne() {
  const navigate = useNavigate();
  return (
    <ScheduleEmptyCard
      body="Once you apply, Nestor adds them from invites in your mailbox, or you add them to an application yourself."
      className="self-start"
      title="Your interviews, take-home deadlines and follow-ups appear here"
    >
      <Button
        onClick={() => void navigate(JOB_FINDER_ROUTE_PATHS.discovery)}
        size="toolbar"
        type="button"
        variant="outline"
      >
        Find jobs
      </Button>
      <Button
        onClick={() => void navigate(JOB_FINDER_ROUTE_PATHS.applications)}
        size="toolbar"
        type="button"
        variant="ghost"
      >
        Applications
      </Button>
    </ScheduleEmptyCard>
  );
}

/**
 * An agenda with nothing in it: no matches, nothing past, or nothing yet.
 * `+ Add` already sits in the toolbar right above it, so it is not repeated.
 */
export function ScheduleAgendaEmpty(props: {
  scope: ScheduleScope;
  filtered: boolean;
  onClearFilters: () => void;
  /** Active interview, assessment and offer roles with nothing dated. */
  undatedCount?: number;
}) {
  const navigate = useNavigate();
  if (props.filtered)
    return (
      <ScheduleEmptyCard
        body="Nothing on the schedule matches this type and search."
        title="No matches"
      >
        <Button
          onClick={props.onClearFilters}
          size="toolbar"
          type="button"
          variant="outline"
        >
          Clear filters
        </Button>
      </ScheduleEmptyCard>
    );
  if (props.scope === "past")
    return (
      <ScheduleEmptyCard
        body="Interviews, assessments and reminders you mark done show here."
        title="Nothing in the past yet"
      />
    );
  const undated = props.undatedCount ?? 0;
  const undatedNote =
    undated > 0
      ? ` ${undated.toLocaleString()} active ${
          undated === 1 ? "role still needs" : "roles still need"
        } a date — use Set date to put ${
          undated === 1 ? "it" : "them"
        } on your calendar.`
      : "";
  return (
    <ScheduleEmptyCard
      body={`Add an interview, a take-home deadline or a follow-up to an application. Checking replies adds invites from your mailbox.${undatedNote}`}
      title="Nothing scheduled yet"
    >
      <Button
        onClick={() => void navigate(JOB_FINDER_ROUTE_PATHS.applications)}
        size="toolbar"
        type="button"
        variant="outline"
      >
        Open Applications
      </Button>
    </ScheduleEmptyCard>
  );
}

/**
 * A row's application in the same sheet the board uses, over the agenda so
 * the agenda keeps its scroll position underneath.
 */
export function ScheduleDetailSheet(props: {
  jobId: number;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  return (
    <BoardDetailSheet onClose={props.onClose}>
      <div className="flex shrink-0 pb-2">
        <Button
          className="-ml-2 text-primary hover:text-primary"
          data-schedule-open-in-applications
          onClick={() =>
            void navigate(
              `${JOB_FINDER_ROUTE_PATHS.applications}?jobId=${props.jobId}`,
            )
          }
          size="xs"
          type="button"
          variant="ghost"
        >
          Open in Applications
        </Button>
      </div>
      <ApplicationDetail
        framed={false}
        id="schedule-detail"
        jobId={props.jobId}
      />
    </BoardDetailSheet>
  );
}
