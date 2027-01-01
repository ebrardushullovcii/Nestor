import type { TrackerEventStatus } from "@nestor/contracts";
import { useToast } from "@renderer/components/ui/toast";
import { useId, useState, type FormEvent } from "react";
import { useTrackerChangeToast } from "../../application-detail/application-detail";
import {
  effectiveEventStatus,
  isTrackedRoundKind,
} from "../../application-detail/timeline/event-outcome";
import {
  DEFAULT_TIME,
  type ScheduleApplicationRef,
} from "../../application-detail/tracking/schedule-event-fields";
import {
  addDays,
  dayKey,
  dueDate,
  fromDateTimeInputs,
  isDateOnly,
  isScheduleKind,
  KIND_LABEL,
  shortDayTime,
  toDateInput,
  toTimeInput,
  type ScheduleKind,
} from "../../application-detail/tracking/schedule-model";
import { describeError } from "../../application-detail/use-application";
import type { ScheduleDialogRequest } from "./schedule-dialog-request";

const PLACE_HINT: Partial<Record<ScheduleKind, string>> = {
  interview: "Where, or the meeting link",
  assessment: "Submission link (optional)",
};

interface FormState {
  application: ScheduleApplicationRef | null;
  kind: ScheduleKind;
  title: string;
  date: string;
  time: string;
  dateOnly: boolean;
  place: string;
  body: string;
  eventStatus: TrackerEventStatus;
}

function initialForm(
  request: Exclude<
    ScheduleDialogRequest,
    { mode: "reschedule" } | { mode: "outcome" }
  >,
  now: Date,
): FormState {
  if (request.mode === "edit") {
    const { item } = request;
    const event = item.event;
    const kind = isScheduleKind(event.kind) ? event.kind : "reminder";
    const due = dueDate(event) ?? addDays(now, 1);
    const dateOnly = isDateOnly(event);
    return {
      application: {
        jobId: item.jobId,
        company: item.company,
        title: item.title,
      },
      kind,
      title: event.title,
      date: toDateInput(due),
      time: dateOnly ? DEFAULT_TIME[kind] : toTimeInput(due),
      dateOnly,
      place: event.place ?? "",
      body: event.body ?? "",
      eventStatus: effectiveEventStatus(event),
    };
  }
  const kind = request.kind;
  return {
    application: request.application,
    kind,
    title: request.eventTitle,
    date: request.day ?? dayKey(addDays(now, 1)),
    time: DEFAULT_TIME[kind],
    dateOnly: kind !== "interview",
    place: "",
    body: "",
    eventStatus: "open",
  };
}

export function useScheduleEventForm(props: {
  request: Extract<ScheduleDialogRequest, { mode: "add" | "edit" }>;
  now: Date;
  onClose: () => void;
}) {
  const { request } = props;
  const [form, setForm] = useState<FormState>(() =>
    initialForm(request, props.now),
  );
  const [showDetails, setShowDetails] = useState(
    () => request.mode === "edit" && Boolean(request.item.event.body?.trim()),
  );
  const [saving, setSaving] = useState(false);
  const { showToast } = useToast();
  const showChange = useTrackerChangeToast();
  const ids = {
    title: useId(),
    date: useId(),
    time: useId(),
    place: useId(),
    body: useId(),
    dateOnly: useId(),
    status: useId(),
  };
  const edit = (patch: Partial<FormState>) =>
    setForm((current) => ({ ...current, ...patch }));
  const dueAt = fromDateTimeInputs(form.date, form.time, form.dateOnly);
  const canSave =
    !saving &&
    form.application !== null &&
    form.title.trim().length > 0 &&
    dueAt !== null;
  const placeHint = PLACE_HINT[form.kind];

  const save = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!canSave || !form.application || !dueAt) return;
    setSaving(true);
    const place = placeHint ? form.place.trim() || null : null;
    try {
      if (request.mode === "edit") {
        const result = await window.nestor.tracker.run("update_event", {
          id: request.item.event.id,
          title: form.title.trim(),
          body: form.body.trim() || null,
          dueAt,
          dueAtPrecision: form.dateOnly ? "day" : null,
          ...(isTrackedRoundKind(form.kind)
            ? { eventStatus: form.eventStatus }
            : {}),
          ...(placeHint ? { place } : {}),
        });
        showChange("Saved your change", result);
      } else {
        const result = await window.nestor.tracker.run("add_event", {
          jobId: form.application.jobId,
          kind: form.kind,
          title: form.title.trim(),
          body: form.body.trim() || null,
          dueAt,
          dueAtPrecision: form.dateOnly ? "day" : null,
          place,
          ...(isTrackedRoundKind(form.kind) && form.eventStatus !== "open"
            ? { eventStatus: form.eventStatus }
            : {}),
        });
        showChange(
          `${KIND_LABEL[form.kind]} added`,
          result,
          `${form.application.company} · ${shortDayTime(dueAt, props.now)}`,
        );
      }
      props.onClose();
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
    } finally {
      setSaving(false);
    }
  };

  return {
    form,
    edit,
    ids,
    placeHint,
    showDetails,
    setShowDetails,
    save,
    saving,
    canSave,
  };
}
