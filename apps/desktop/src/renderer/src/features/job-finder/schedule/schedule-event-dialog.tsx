import type { ScheduleEventItem, TrackerEventStatus } from "@nestor/contracts";
import { useId, useState, type FormEvent } from "react";

import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import { Input } from "@renderer/components/ui/input";
import { Label } from "@renderer/components/ui/label";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { Textarea } from "@renderer/components/ui/textarea";
import { useToast } from "@renderer/components/ui/toast";
import { useTrackerChangeToast } from "../application-detail/application-detail";
import {
  effectiveEventStatus,
  EventOutcomeDialog,
  EventStatusSelect,
  isTrackedRoundKind,
} from "../application-detail/event-outcome";
import { describeError } from "../application-detail/use-application";

import {
  ApplicationPicker,
  DateTimeFields,
  DEFAULT_TIME,
  type ScheduleApplicationRef,
} from "../application-detail/schedule-event-fields";
import {
  addDays,
  dayKey,
  dueDate,
  fromDateTimeInputs,
  isDateOnly,
  isScheduleKind,
  KIND_LABEL,
  SCHEDULE_KINDS,
  shortDayTime,
  toDateInput,
  toTimeInput,
  type ScheduleKind,
} from "../application-detail/schedule-model";
import { RescheduleDialog } from "./schedule-reschedule-dialog";

export type ScheduleDialogRequest =
  | {
      mode: "add";
      application: ScheduleApplicationRef | null;
      kind: ScheduleKind;
      /** `YYYY-MM-DD`, or null for tomorrow. */
      day: string | null;
      eventTitle: string;
    }
  | { mode: "edit"; item: ScheduleEventItem }
  | { mode: "reschedule"; item: ScheduleEventItem }
  | { mode: "outcome"; item: ScheduleEventItem };

const TITLE_HINT: Record<ScheduleKind, string> = {
  interview: "Phone screen with the recruiter",
  assessment: "Take-home exercise",
  reminder: "Follow up if no news",
};

const PLACE_HINT: Partial<Record<ScheduleKind, string>> = {
  interview: "Where, or the meeting link",
  assessment: "Submission link (optional)",
};

/**
 * `+ Add`, `Set date` and `Edit` share one form; `Reschedule` has its own
 * quick moves. Every save goes through the tracker's commands and offers Undo.
 */
export function ScheduleEventDialog(props: {
  request: ScheduleDialogRequest;
  open: boolean;
  onClose: () => void;
  now: Date;
}) {
  const showChange = useTrackerChangeToast();
  if (props.request.mode === "reschedule")
    return (
      <RescheduleDialog
        item={props.request.item}
        now={props.now}
        onClose={props.onClose}
        open={props.open}
      />
    );
  if (props.request.mode === "outcome") {
    const { item } = props.request;
    const roundKind = isTrackedRoundKind(item.event.kind)
      ? item.event.kind
      : "interview";
    return (
      <EventOutcomeDialog
        onClose={props.onClose}
        onSaved={(summary, result) =>
          showChange(summary, result, `${item.company} · ${item.event.title}`)
        }
        open={props.open}
        target={{
          jobId: item.jobId,
          company: item.company,
          jobTitle: item.title,
          applicationStatus: item.status,
          kind: roundKind,
          event: item.event,
        }}
      />
    );
  }
  return (
    <EventFormDialog
      now={props.now}
      onClose={props.onClose}
      open={props.open}
      request={props.request}
    />
  );
}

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

function EventFormDialog(props: {
  request: Exclude<
    ScheduleDialogRequest,
    { mode: "reschedule" } | { mode: "outcome" }
  >;
  open: boolean;
  onClose: () => void;
  now: Date;
}) {
  const { request } = props;
  const editing = request.mode === "edit";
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

  return (
    <Dialog
      closeLabel="Cancel"
      description={
        form.application
          ? `${form.application.company} · ${form.application.title}`
          : "Pick the application it belongs to."
      }
      footer={
        <>
          <Button
            onClick={props.onClose}
            size="sm"
            type="button"
            variant="outline"
          >
            Cancel
          </Button>
          <Button
            disabled={!canSave}
            onClick={() => void save()}
            pending={saving}
            size="sm"
            type="button"
          >
            {editing ? "Save" : `Add ${KIND_LABEL[form.kind].toLowerCase()}`}
          </Button>
        </>
      }
      initialFocus="first-focusable"
      onClose={props.onClose}
      open={props.open}
      size="md"
      title={
        editing
          ? `Edit ${KIND_LABEL[form.kind].toLowerCase()}`
          : request.application
            ? "Set a date"
            : "Add to schedule"
      }
    >
      <form
        className="grid min-w-0 gap-3 py-0.5"
        data-schedule-event-form
        onSubmit={(event) => void save(event)}
      >
        {request.mode === "add" && !request.application ? (
          <ApplicationPicker
            onChange={(application) => edit({ application })}
            value={form.application}
          />
        ) : null}
        {editing ? null : (
          <div className="grid gap-1">
            <Label>What</Label>
            <SegmentedControl<ScheduleKind>
              label="What to add"
              onValueChange={(kind) =>
                edit({
                  kind,
                  ...(form.dateOnly === (form.kind !== "interview")
                    ? {
                        dateOnly: kind !== "interview",
                        time: DEFAULT_TIME[kind],
                      }
                    : {}),
                })
              }
              options={SCHEDULE_KINDS.map((value) => ({
                value,
                label: KIND_LABEL[value],
              }))}
              size="toolbar"
              value={form.kind}
            />
          </div>
        )}
        <div className="grid gap-1">
          <Label htmlFor={ids.title}>Title</Label>
          <Input
            id={ids.title}
            maxLength={200}
            onChange={(event) => edit({ title: event.target.value })}
            placeholder={TITLE_HINT[form.kind]}
            size="toolbar"
            value={form.title}
          />
        </div>
        <DateTimeFields
          dateId={ids.date}
          dateOnlyId={ids.dateOnly}
          onChange={edit}
          timeId={ids.time}
          value={form}
        />
        {placeHint ? (
          <div className="grid gap-1">
            <Label htmlFor={ids.place}>
              {form.kind === "interview" ? "Where" : "Link"}
            </Label>
            <Input
              id={ids.place}
              maxLength={500}
              onChange={(event) => edit({ place: event.target.value })}
              placeholder={placeHint}
              size="toolbar"
              value={form.place}
            />
          </div>
        ) : null}
        {editing && isTrackedRoundKind(form.kind) ? (
          <div className="grid gap-1">
            <Label htmlFor={ids.status}>Status</Label>
            <EventStatusSelect
              id={ids.status}
              kind={form.kind}
              onChange={(eventStatus) => edit({ eventStatus })}
              value={form.eventStatus}
            />
          </div>
        ) : null}
        {showDetails ? (
          <div className="grid gap-1">
            <Label htmlFor={ids.body}>Notes (optional)</Label>
            <Textarea
              className="min-h-16"
              id={ids.body}
              maxLength={5000}
              onChange={(event) => edit({ body: event.target.value })}
              rows={2}
              value={form.body}
            />
          </div>
        ) : (
          <div className="flex items-center">
            <Button
              onClick={() => setShowDetails(true)}
              size="xs"
              type="button"
              variant="ghost"
            >
              + Add notes
            </Button>
          </div>
        )}
        {/* Enter in a field saves. */}
        <button className="hidden" tabIndex={-1} type="submit" />
      </form>
    </Dialog>
  );
}
