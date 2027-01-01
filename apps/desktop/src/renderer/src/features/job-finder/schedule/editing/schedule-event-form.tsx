import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import { Input } from "@renderer/components/ui/input";
import { Label } from "@renderer/components/ui/label";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { Textarea } from "@renderer/components/ui/textarea";
import {
  EventStatusSelect,
  isTrackedRoundKind,
} from "../../application-detail/timeline/event-outcome";
import {
  ApplicationPicker,
  DateTimeFields,
  DEFAULT_TIME,
} from "../../application-detail/tracking/schedule-event-fields";
import {
  KIND_LABEL,
  SCHEDULE_KINDS,
  type ScheduleKind,
} from "../../application-detail/tracking/schedule-model";
import type { ScheduleDialogRequest } from "./schedule-dialog-request";
import { useScheduleEventForm } from "./use-schedule-event-form";

const TITLE_HINT: Record<ScheduleKind, string> = {
  interview: "Phone screen with the recruiter",
  assessment: "Take-home exercise",
  reminder: "Follow up if no news",
};

export function EventFormDialog(props: {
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

  const editor = useScheduleEventForm(props);
  const { form, saving, canSave, save } = editor;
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
            variant="soft"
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
      <ScheduleEventFields
        editor={editor}
        editing={editing}
        chooseApplication={request.mode === "add" && !request.application}
      />
    </Dialog>
  );
}

function ScheduleEventFields({
  editor,
  editing,
  chooseApplication,
}: {
  editor: ReturnType<typeof useScheduleEventForm>;
  editing: boolean;
  chooseApplication: boolean;
}) {
  const { form, edit, ids, placeHint, showDetails, setShowDetails, save } =
    editor;
  return (
    <form
      className="grid min-w-0 gap-3 py-0.5"
      data-schedule-event-form
      onSubmit={(event) => void save(event)}
    >
      {chooseApplication ? (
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
  );
}
