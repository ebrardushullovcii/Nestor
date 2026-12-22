import type { ShortlistStatus, ShortlistedPage } from "@nestor/contracts";
import { useState } from "react";

const labels: Record<ShortlistStatus, string> = {
  can_apply: "Available to Apply",
  apply_now: "Ready to apply now",
  needs_approval: "Needs approval",
  approved_ready: "Approved, not started",
  needs_you: "Needs you",
  ready: "Ready to send",
  uncertain: "Check the site",
  checking_receipt: "Checking for a receipt",
  applying: "Applying",
  apply_paused: "Waiting for AI access",
  apply_failed: "Could not apply",
  not_sent: "Marked as not sent",
  stopped: "Stopped or skipped",
  resume_ready: "Resume ready",
  on_demand: "Write on demand",
  waiting: "Waiting to write",
  writing: "Writing",
  paused: "Writing paused",
  ai_access: "AI access paused",
  write_failed: "Writing failed",
  unverified: "Posting unverified",
  place: "Location restriction",
  person_exclusion: "Eligibility restriction",
  not_a_listing: "Intake closed",
  closed: "Posting closed",
  mismatch: "Different role",
};

const statuses = Object.keys(labels) as ShortlistStatus[];

export function ShortlistStatusFilter({
  counts,
  value,
  onChange,
}: {
  counts: ShortlistedPage["statusCounts"];
  value: ShortlistStatus | undefined;
  onChange: (status: ShortlistStatus | undefined) => void;
}) {
  // Rewriting an option's text (or adding or dropping one) while the native
  // popup is open closes it on Chromium, so background search and writing
  // shut the list under the person's pointer. While the picker is in use the
  // counts it opened with stay put; they catch up once it closes.
  const [held, setHeld] = useState<{
    counts: ShortlistedPage["statusCounts"];
  } | null>(null);
  const hold = () => setHeld((current) => current ?? { counts });
  const release = () => setHeld(null);
  const shown = held ? held.counts : counts;
  const option = (key: ShortlistStatus) => {
    const count = shown?.[key] ?? 0;
    if (!count && value !== key) return null;
    return (
      <option key={key} value={key}>
        {labels[key]} ({count.toLocaleString()})
      </option>
    );
  };
  return (
    <select
      aria-label="Filter by status"
      className="h-8 w-40 min-w-0 max-w-full shrink truncate rounded-(--radius-button) border border-(--field-border) bg-transparent px-2 text-xs text-foreground"
      data-shortlist-status
      data-shortlist-status-held={held ? "true" : undefined}
      onBlur={release}
      onChange={(event) => {
        release();
        onChange(statuses.find((key) => key === event.target.value));
      }}
      onFocus={hold}
      onKeyDown={(event) => {
        // Escape, Enter and Tab close the popup; any other key may open it.
        if (["Escape", "Enter", "Tab"].includes(event.key)) release();
        else hold();
      }}
      onPointerDown={hold}
      value={value ?? ""}
    >
      <option value="">All statuses</option>
      {option("can_apply")}
      {/* What "Apply to all" takes: available, and not at an employer with
          an open Needs you item. */}
      {option("apply_now")}
      <optgroup label="Current status">
        {statuses
          .filter((key) => key !== "can_apply" && key !== "apply_now")
          .map(option)}
      </optgroup>
    </select>
  );
}
