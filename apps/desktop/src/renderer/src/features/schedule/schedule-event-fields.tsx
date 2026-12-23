import type { TrackerRow } from "@nestor/contracts";
import { useEffect, useId, useState } from "react";

import { Button } from "@renderer/components/ui/button";
import { Checkbox } from "@renderer/components/ui/checkbox";
import { Input } from "@renderer/components/ui/input";
import { Label } from "@renderer/components/ui/label";
import { describeStatus } from "@renderer/features/applications/tracker-format";
import { describeError } from "@renderer/features/applications/use-application";

import type { ScheduleKind } from "./schedule-model";

export interface ScheduleApplicationRef {
  jobId: number;
  company: string;
  title: string;
}

/** The time a new entry starts with, before the person picks one. */
export const DEFAULT_TIME: Record<ScheduleKind, string> = {
  interview: "10:00",
  assessment: "18:00",
  reminder: "09:00",
};

export interface DateTimeValue {
  date: string;
  time: string;
  dateOnly: boolean;
}

/** Date, time, and `Date only` (a deadline with no time: never a made-up one). */
export function DateTimeFields(props: {
  value: DateTimeValue;
  onChange: (patch: Partial<DateTimeValue>) => void;
  dateId: string;
  timeId: string;
  dateOnlyId: string;
}) {
  const { value } = props;
  return (
    <div className="grid gap-1.5">
      <div className="flex min-h-6 items-center justify-between gap-2">
        <Label htmlFor={props.dateId}>
          {value.dateOnly ? "Date" : "Date and time"}
        </Label>
        <div className="flex min-h-6 items-center gap-2">
          <Checkbox
            checked={value.dateOnly}
            id={props.dateOnlyId}
            onCheckedChange={(checked) =>
              props.onChange({ dateOnly: checked === true })
            }
          />
          <Label className="text-foreground" htmlFor={props.dateOnlyId}>
            Date only
          </Label>
        </div>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Input
          aria-label="Date"
          className="min-w-0 flex-1"
          id={props.dateId}
          onChange={(event) => props.onChange({ date: event.target.value })}
          required
          size="toolbar"
          type="date"
          value={value.date}
        />
        {value.dateOnly ? null : (
          <Input
            aria-label="Time"
            className="w-36 shrink-0"
            id={props.timeId}
            onChange={(event) => props.onChange({ time: event.target.value })}
            required
            size="toolbar"
            type="time"
            value={value.time}
          />
        )}
      </div>
    </div>
  );
}

const PICKER_LIMIT = 8;
// Every application still in play: the open hiring stages, then each lane
// of one not sent yet.
const ACTIVE_PICKER_STATUSES = [
  "interview",
  "assessment",
  "offer",
  "replied",
  "applied",
  "applying",
  "ready",
  "needs_you",
  "unconfirmed",
  "awaiting_approval",
  "parked",
] as const;

/** Finds the application an entry belongs to, by company or role. */
export function ApplicationPicker(props: {
  value: ScheduleApplicationRef | null;
  onChange: (value: ScheduleApplicationRef | null) => void;
}) {
  const inputId = useId();
  const [text, setText] = useState("");
  const [rows, setRows] = useState<TrackerRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const picked = props.value !== null;

  useEffect(() => {
    if (picked) return undefined;
    let live = true;
    const trimmed = text.trim();
    const timer = window.setTimeout(
      () => {
        const load = async () => {
          if (!trimmed) {
            const active = await window.nestor.tracker.run(
              "list_applications",
              {
                statuses: [...ACTIVE_PICKER_STATUSES],
                limit: PICKER_LIMIT,
              },
            );
            if (active.rows.length > 0) return active.rows;
          }
          const page = await window.nestor.tracker.run("list_applications", {
            text: trimmed,
            limit: PICKER_LIMIT,
          });
          return page.rows;
        };
        load()
          .then((nextRows) => {
            if (!live) return;
            setRows(nextRows);
            setError(null);
          })
          .catch((reason: unknown) => {
            if (live) setError(describeError(reason));
          });
      },
      trimmed ? 150 : 0,
    );
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [picked, text]);

  if (props.value)
    return (
      <div className="grid gap-(--gap-field)">
        <Label>Application</Label>
        <div className="flex min-w-0 items-center gap-2">
          <span
            className="min-w-0 flex-1 truncate text-sm leading-5 text-foreground"
            title={`${props.value.company} · ${props.value.title}`}
          >
            {props.value.company} · {props.value.title}
          </span>
          <Button
            onClick={() => props.onChange(null)}
            size="sm"
            type="button"
            variant="ghost"
          >
            Change
          </Button>
        </div>
      </div>
    );

  return (
    <div className="grid gap-1.5" data-schedule-application-picker>
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={inputId}>Application</Label>
        {rows && rows.length > 2 ? (
          <span className="text-xs leading-4 text-foreground-muted">
            Scroll or search
          </span>
        ) : null}
      </div>
      <Input
        autoComplete="off"
        id={inputId}
        onChange={(event) => setText(event.target.value)}
        placeholder="Search company or role…"
        size="toolbar"
        type="search"
        value={text}
      />
      {error ? (
        <p className="text-xs leading-4 text-(--warning-text)" role="alert">
          {error}
        </p>
      ) : rows === null ? null : rows.length === 0 ? (
        <p className="text-(length:--text-small) leading-5 text-foreground-soft">
          {text.trim()
            ? "No application matches."
            : "No applications yet. Apply to a job first."}
        </p>
      ) : (
        // Exact 2 × 48px viewport (max-h-24 = 96px) inside an outer bordered
        // well so every row clears D2 (>= 48px) and row 3 never peeks or
        // clips above the next field.
        <div className="overflow-hidden rounded-(--radius-field) border border-(--surface-panel-border) bg-(--surface-well)/40">
          <ul
            aria-label="Matching applications"
            className="max-h-24 min-w-0 overflow-y-auto overscroll-contain"
            data-schedule-picker-list
          >
            {rows.map((row) => (
              <li key={row.id}>
                <button
                  className="grid h-12 w-full min-w-0 content-center px-2.5 text-left outline-none focus-ring hover:bg-accent"
                  data-schedule-picker-row
                  onClick={() =>
                    props.onChange({
                      jobId: row.id,
                      company: row.company,
                      title: row.title,
                    })
                  }
                  type="button"
                >
                  <span
                    className="truncate text-sm leading-5 text-foreground"
                    title={`${row.company} · ${row.title}`}
                  >
                    {row.company} · {row.title}
                  </span>
                  <span className="truncate text-xs leading-4 text-foreground-soft">
                    {describeStatus(row).label}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
