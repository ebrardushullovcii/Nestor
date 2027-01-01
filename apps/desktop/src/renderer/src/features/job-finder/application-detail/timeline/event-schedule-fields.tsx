import { type TrackerEvent } from "@nestor/contracts";
import { useId } from "react";
import { Input } from "@renderer/components/ui/input";
import { cn } from "@renderer/lib/cn";
import { DateTimeFields } from "../tracking/schedule-event-fields";
import type { DateTimeValue } from "../tracking/schedule-date-input";
import { type ScheduleKind } from "../tracking/schedule-model";

/**
 * The place field takes the rest of the When line only while it still has
 * room for a meeting link; narrower, it wraps under When at full width
 * rather than shrinking to a sliver.
 */
const PLACE_FIELD_CLASS = "min-w-0 flex-[1_1_14rem]";

type ScheduleFields = DateTimeValue & { place: string };

export function EventScheduleFields(props: {
  kind: ScheduleKind;
  draft: ScheduleFields;
  original?: TrackerEvent;
  onChange: (patch: Partial<ScheduleFields>) => void;
}) {
  const { kind, draft, onChange } = props;
  const id = useId();
  // Schedule can also supply a day-only interview. Preserve its date on edits.
  const allowDateOnly =
    kind !== "interview" || props.original?.dueAtPrecision === "day";
  const where =
    kind === "interview" ? "Where or meeting link" : "Location or link";
  return (
    <div
      className={cn(
        "min-w-0 gap-2 tabular-nums",
        allowDateOnly ? "grid" : "flex flex-wrap",
      )}
    >
      {allowDateOnly ? (
        <DateTimeFields
          dateId={`${id}-date`}
          dateOnlyId={`${id}-date-only`}
          onChange={onChange}
          timeId={`${id}-time`}
          value={draft}
        />
      ) : (
        <Input
          aria-label="When"
          className="w-56 max-w-full"
          onChange={({ target }) =>
            onChange({
              date: target.value.slice(0, 10),
              time: target.value.slice(11),
            })
          }
          type="datetime-local"
          value={draft.date && draft.time ? `${draft.date}T${draft.time}` : ""}
        />
      )}
      <Input
        aria-label={where}
        className={allowDateOnly ? undefined : PLACE_FIELD_CLASS}
        onChange={({ target }) => onChange({ place: target.value })}
        placeholder={where}
        value={draft.place}
      />
    </div>
  );
}
