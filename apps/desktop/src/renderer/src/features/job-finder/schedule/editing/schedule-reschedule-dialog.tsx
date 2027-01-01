import { dayNameInSentence } from "@renderer/lib/day-names";
import type { ScheduleEventItem } from "@nestor/contracts";
import { useId, useState } from "react";

import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import { useToast } from "@renderer/components/ui/toast";
import { useTrackerChangeToast } from "../../application-detail/application-detail";
import { describeError } from "../../application-detail/use-application";

import {
  DateTimeFields,
  DEFAULT_TIME,
} from "../../application-detail/timeline/schedule-event-fields";
import {
  addDays,
  dueDate,
  fromDateTimeInputs,
  isDateOnly,
  isScheduleKind,
  moveToDay,
  nextMonday,
  shortDayTime,
  toDateInput,
  toTimeInput,
} from "../../application-detail/timeline/schedule-model";

/**
 * Moves an entry: `+1 day` and `Next Mon` save at once (Undo in the toast);
 * a custom date and time, or a date only, save with Save.
 */
export function RescheduleDialog(props: {
  item: ScheduleEventItem;
  open: boolean;
  onClose: () => void;
  now: Date;
}) {
  const { item, now } = props;
  const event = item.event;
  const due = dueDate(event) ?? now;
  const kind = isScheduleKind(event.kind) ? event.kind : "reminder";
  const [form, setForm] = useState(() => ({
    date: toDateInput(due),
    time: isDateOnly(event) ? DEFAULT_TIME[kind] : toTimeInput(due),
    dateOnly: isDateOnly(event),
  }));
  const [saving, setSaving] = useState(false);
  const { showToast } = useToast();
  const showChange = useTrackerChangeToast();
  const ids = { date: useId(), time: useId(), dateOnly: useId() };
  const customDueAt = fromDateTimeInputs(form.date, form.time, form.dateOnly);
  // A preset keeps the time; one moved into the past starts from today.
  const base = due.getTime() < now.getTime() ? now : due;
  const plusOne = moveToDay(event, addDays(base, 1));
  const monday = moveToDay(event, nextMonday(now));

  const move = async (dueAt: string | null, dateOnly: boolean) => {
    if (!dueAt || saving) return;
    setSaving(true);
    try {
      const result = await window.nestor.tracker.run("update_event", {
        id: event.id,
        dueAt,
        dueAtPrecision: dateOnly ? "day" : null,
      });
      const when = new Date(dueAt);
      showChange(
        `Moved to ${dateOnly ? dayNameInSentence(when, now) : shortDayTime(dueAt, now)}`,
        result,
        `${item.company} · ${event.title}`,
      );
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
      description={`${item.company} · ${event.title}`}
      footer={
        <>
          <Button
            onClick={props.onClose}
            size="sm"
            type="button"
            variant="soft"
          >
            Cancel
          </Button>
          <Button
            disabled={!customDueAt || saving}
            onClick={() => void move(customDueAt, form.dateOnly)}
            pending={saving}
            size="sm"
            type="button"
          >
            Save
          </Button>
        </>
      }
      initialFocus="first-focusable"
      onClose={props.onClose}
      open={props.open}
      size="sm"
      title="Reschedule"
    >
      <form
        className="grid min-w-0 gap-4 p-1"
        data-schedule-reschedule
        onSubmit={(formEvent) => {
          formEvent.preventDefault();
          void move(customDueAt, form.dateOnly);
        }}
      >
        <p className="text-(length:--text-small) leading-5 text-foreground-soft">
          Currently{" "}
          {isDateOnly(event)
            ? `due ${dayNameInSentence(due, now)}`
            : shortDayTime(event.dueAt ?? "", now)}
        </p>
        <div
          className="flex flex-wrap items-center gap-2"
          data-schedule-presets
        >
          <Button
            disabled={!plusOne || saving}
            onClick={() => void move(plusOne, isDateOnly(event))}
            size="sm"
            type="button"
            variant="soft"
          >
            +1 day
          </Button>
          <Button
            disabled={!monday || saving}
            onClick={() => void move(monday, isDateOnly(event))}
            size="sm"
            type="button"
            variant="soft"
          >
            Next Mon
          </Button>
        </div>
        <DateTimeFields
          dateId={ids.date}
          dateOnlyId={ids.dateOnly}
          onChange={(patch) => setForm((current) => ({ ...current, ...patch }))}
          timeId={ids.time}
          value={form}
        />
        <button className="hidden" tabIndex={-1} type="submit" />
      </form>
    </Dialog>
  );
}
