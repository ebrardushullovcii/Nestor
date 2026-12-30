import type { RefObject } from "react";
import {
  type JobDetail,
  type TrackerEvent,
  type TrackerRow,
} from "@nestor/contracts";

import { isTrackedRoundKind, type EventOutcomeTarget } from "./event-outcome";
import { TimelineItem } from "./timeline-item";

export function ApplicationTimelineHistory({
  events,
  historyRef,
  editingEventId,
  refocusAt,
  setEditingEventId,
  composerDraft,
  setComposer,
  row,
  setOutcomeTarget,
  job,
}: {
  events: readonly TrackerEvent[];
  historyRef: RefObject<HTMLOListElement | null>;
  editingEventId: number | null;
  refocusAt: RefObject<number | null>;
  setEditingEventId: (id: number | null) => void;
  composerDraft: boolean;
  setComposer: (value: boolean) => void;
  row: TrackerRow;
  setOutcomeTarget: (target: EventOutcomeTarget | null) => void;
  job: JobDetail;
}) {
  return events.length > 0 ? (
    <ol
      aria-label="History"
      className="grid divide-y divide-(--surface-panel-border)"
      ref={historyRef}
    >
      {events.map((event, index) => (
        <TimelineItem
          editing={editingEventId === event.id}
          event={event}
          key={event.id}
          onLeaveWithFocus={() => {
            refocusAt.current = index;
          }}
          onEditingChange={(open) => {
            setEditingEventId(open ? event.id : null);
            // An empty add form would read as a second editor.
            if (open && !composerDraft) setComposer(false);
          }}
          onUpdateStatus={
            isTrackedRoundKind(event.kind) && !row.archivedAt
              ? () =>
                  setOutcomeTarget({
                    jobId: job.id,
                    company: row.company,
                    jobTitle: row.title,
                    applicationStatus: row.status,
                    kind: event.kind as "assessment" | "interview",
                    event,
                  })
              : undefined
          }
        />
      ))}
    </ol>
  ) : (
    <p className="text-sm text-foreground-soft">Nothing logged yet.</p>
  );
}
