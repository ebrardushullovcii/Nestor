import { type JobDetail, type TrackerChange } from "@nestor/contracts";

import { type FormEvent } from "react";
import type { useToast } from "@renderer/components/ui/toast";
import { type eventScheduleInput, eventDateFields } from "../tracking/tracker-format";

import { describeError } from "../use-application";
import type { useTrackerChangeToast } from "../tracking/tracker-change-toast";
import {
  type useApplicationDraft,
  type ApplicationDraft,
  ADD_LABEL,
  applicationDraftSchedule,
} from "../timeline/application-event-draft";

export function applicationTrackerCommand({
  showChange,
  showToast,
}: {
  showChange: ReturnType<typeof useTrackerChangeToast>;
  showToast: ReturnType<typeof useToast>["showToast"];
}) {
  const run = async (work: () => Promise<TrackerChange>, done: string) => {
    try {
      const result = await work();
      showChange(done, result);
      return true;
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
      return false;
    }
  };

  return { run };
}

function applicationAddEvent({
  canAdd,
  run,
  job,
  kind,
  title,
  body,
  schedule,
  place,
  trackedRound,
  eventStatus,
  editDraft,
  setComposer,
}: {
  canAdd: boolean;
  run: (work: () => Promise<TrackerChange>, done: string) => Promise<boolean>;
  job: JobDetail;
  kind: "assessment" | "interview" | "reply" | "reminder" | "note";
  title: string;
  body: string;
  schedule: ReturnType<typeof eventScheduleInput>;
  place: string;
  trackedRound: boolean;
  eventStatus:
    | "failed"
    | "open"
    | "in_progress"
    | "submitted"
    | "completed"
    | "passed"
    | "cancelled";
  editDraft: (patch: Partial<ApplicationDraft>) => void;
  setComposer: (value: boolean) => void;
}) {
  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (!canAdd) return;
    const ok = await run(
      () =>
        window.nestor.tracker.run("add_event", {
          jobId: job.id,
          kind,
          title: title.trim(),
          body: body.trim() || null,
          ...(schedule ?? { dueAt: null, place: place.trim() || null }),
          ...(trackedRound ? { eventStatus } : {}),
        }),
      `${ADD_LABEL[kind]} added`,
    );
    if (ok) {
      // Done: the form closes (keeping the kind for the next one), so the
      // new entry is the only thing that reads as open below.
      editDraft({
        title: "",
        body: "",
        ...eventDateFields(null),
        place: "",
        eventStatus: "open",
      });
      setComposer(false);
    }
  };

  return { add };
}

export function applicationAddTag({
  tag,
  run,
  job,
  editDraft,
}: {
  tag: string;
  run: (work: () => Promise<TrackerChange>, done: string) => Promise<boolean>;
  job: JobDetail;
  editDraft: (patch: Partial<ApplicationDraft>) => void;
}) {
  const addTag = async (event: FormEvent) => {
    event.preventDefault();
    const value = tag.trim();
    if (!value) return;
    const ok = await run(
      () =>
        window.nestor.tracker.run("set_tags", {
          selection: { ids: [job.id] },
          add: [value],
        }),
      `Tagged ${value}`,
    );
    if (ok) editDraft({ tag: "" });
  };

  return { addTag };
}

export function applicationTimelineEdit(
  job: JobDetail,
  current: ReturnType<typeof useApplicationDraft>,
  run: ReturnType<typeof applicationTrackerCommand>["run"],
) {
  const { draft, editDraft, setComposer } = current;
  const schedule = applicationDraftSchedule(draft);
  const { add } = applicationAddEvent({
    ...draft,
    ...schedule,
    job,
    run,
    editDraft,
    setComposer,
  });
  return { add, canAdd: schedule.canAdd };
}
