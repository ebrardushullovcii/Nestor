import { type TrackerEvent, type TrackerEventStatus } from "@nestor/contracts";
import { StatusBadge } from "../../shared/notices/status-badge";
import type { BadgeTone } from "../../shared/job-finder-types";

export type TrackedRoundKind = "assessment" | "interview";

export function isTrackedRoundKind(kind: string): kind is TrackedRoundKind {
  return kind === "assessment" || kind === "interview";
}

interface EventStatusOption {
  value: TrackerEventStatus;
  label: string;
}

const ASSESSMENT_STATUS_OPTIONS: readonly EventStatusOption[] = [
  { value: "open", label: "To do" },
  { value: "in_progress", label: "In progress" },
  { value: "submitted", label: "Submitted" },
  { value: "passed", label: "Passed" },
  { value: "failed", label: "Didn’t pass" },
  { value: "cancelled", label: "Skipped" },
];

const INTERVIEW_STATUS_OPTIONS: readonly EventStatusOption[] = [
  { value: "open", label: "Scheduled" },
  { value: "completed", label: "Completed" },
  { value: "passed", label: "Passed" },
  { value: "failed", label: "Didn’t pass" },
  { value: "cancelled", label: "Cancelled" },
];

function eventStatusOptionsForKind(
  kind: TrackedRoundKind,
): readonly EventStatusOption[] {
  return kind === "assessment"
    ? ASSESSMENT_STATUS_OPTIONS
    : INTERVIEW_STATUS_OPTIONS;
}

export function effectiveEventStatus(
  event: Pick<TrackerEvent, "kind" | "doneAt" | "eventStatus">,
): TrackerEventStatus {
  if (event.eventStatus) return event.eventStatus;
  if (event.doneAt !== null) {
    return event.kind === "assessment" ? "submitted" : "completed";
  }
  return "open";
}

export function eventStatusLabel(
  kind: TrackedRoundKind,
  status: TrackerEventStatus,
): string {
  const match = eventStatusOptionsForKind(kind).find(
    (option) => option.value === status,
  );
  if (match) return match.label;
  if (status === "submitted") return "Submitted";
  if (status === "completed") return "Completed";
  if (status === "in_progress") return "In progress";
  if (status === "passed") return "Passed";
  if (status === "failed") return "Didn’t pass";
  if (status === "cancelled")
    return kind === "assessment" ? "Skipped" : "Cancelled";
  return kind === "assessment" ? "To do" : "Scheduled";
}

function eventStatusTone(status: TrackerEventStatus): BadgeTone {
  if (status === "passed") return "positive";
  if (
    status === "submitted" ||
    status === "completed" ||
    status === "in_progress"
  )
    return "active";
  if (status === "failed") return "warning";
  return "muted";
}

/** Quiet pill shown on timeline items when an assessment or interview has a non-default status. */
export function EventStatusBadge(props: {
  kind: TrackedRoundKind;
  status: TrackerEventStatus;
}) {
  if (props.status === "open") return null;
  return (
    <StatusBadge
      className="ml-2 align-middle font-normal no-underline"
      data-event-status={props.status}
      tone={eventStatusTone(props.status)}
    >
      {eventStatusLabel(props.kind, props.status)}
    </StatusBadge>
  );
}

/** Compact native select matching `size="toolbar"` (32px, K1/K2) for event status. */
export function EventStatusSelect(props: {
  id?: string;
  kind: TrackedRoundKind;
  value: TrackerEventStatus;
  onChange: (value: TrackerEventStatus) => void;
  ariaLabel?: string;
}) {
  return (
    <select
      aria-label={props.ariaLabel ?? "Status"}
      className="h-8 w-44 max-w-full rounded-(--radius-button) border border-(--field-border) bg-(--field) px-2.5 text-(length:--text-small) font-medium text-foreground transition-[border-color] duration-(--duration-fast) outline-none hover:border-(--field-border-hover) focus-visible:border-(--field-focus-border) focus-visible:shadow-(--field-focus-shadow)"
      id={props.id}
      onChange={(event) =>
        props.onChange(event.target.value as TrackerEventStatus)
      }
      value={props.value}
    >
      {eventStatusOptionsForKind(props.kind).map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}
