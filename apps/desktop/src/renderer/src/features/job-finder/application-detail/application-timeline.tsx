import {
  TRACKER_STATUS_LABEL,
  type TrackedApplication,
} from "@nestor/contracts";
import { cn } from "@renderer/lib/cn";
import { SECTION_RULE_CLASS } from "./application-detail-style";
import { ApplicationEventComposer } from "./application-event-composer";
import { ApplicationTimelineHistory } from "./application-timeline-history";
import type { useTimelineFocus } from "./use-timeline-focus";
import type { useApplicationDraft } from "./application-event-draft";
import {
  applicationTimelineEdit,
  type applicationTrackerCommand,
} from "./application-detail-commands";

export function ApplicationTimeline({
  shown,
  timeline,
  current,
  run,
  timelineHeadingId,
}: {
  shown: TrackedApplication;
  timeline: ReturnType<typeof useTimelineFocus>;
  current: ReturnType<typeof useApplicationDraft>;
  run: ReturnType<typeof applicationTrackerCommand>["run"];
  timelineHeadingId: string;
}) {
  const { job, row, events } = shown;
  const {
    timelineHeadingRef,
    historyRef,
    editingEventId,
    refocusAt,
    setEditingEventId,
    setOutcomeTarget,
  } = timeline;
  const { composerDraft, setComposer } = current;
  const { add, canAdd } = applicationTimelineEdit(job, current, run);
  return (
    <section
      aria-labelledby={timelineHeadingId}
      className={cn(SECTION_RULE_CLASS, "grid gap-3")}
      data-record-section="timeline"
    >
      <h3
        className="font-display text-(length:--text-heading-3) font-semibold text-(--text-headline) outline-none"
        id={timelineHeadingId}
        ref={timelineHeadingRef}
        tabIndex={-1}
      >
        Timeline
      </h3>
      {events.some((event) => event.atPrecision === "unknown") ? (
        <p className="text-sm text-foreground-muted">
          The tracker currently shows {TRACKER_STATUS_LABEL[row.status]}. A
          “Recorded” date shows when Nestor saw the update. The actual order may
          differ.
        </p>
      ) : null}

      <ApplicationEventComposer current={current} add={add} canAdd={canAdd} />
      <ApplicationTimelineHistory
        events={events}
        historyRef={historyRef}
        editingEventId={editingEventId}
        refocusAt={refocusAt}
        setEditingEventId={setEditingEventId}
        composerDraft={composerDraft}
        setComposer={setComposer}
        row={row}
        setOutcomeTarget={setOutcomeTarget}
        job={job}
      />
    </section>
  );
}
