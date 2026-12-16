import type { ShortlistStatus, ShortlistedPage } from "@nestor/contracts";

const labels: Record<ShortlistStatus, string> = {
  can_apply: "Available to Apply",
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
  const option = (key: ShortlistStatus) => {
    const count = counts?.[key] ?? 0;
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
      className="h-8 min-w-0 max-w-full rounded-(--radius-button) border border-(--field-border) bg-transparent px-2 text-xs text-foreground"
      data-shortlist-status
      onChange={(event) => onChange(statuses.find((key) => key === event.target.value))}
      value={value ?? ""}
    >
      <option value="">All statuses</option>
      {option("can_apply")}
      <optgroup label="Current status">
        {statuses.filter((key) => key !== "can_apply").map(option)}
      </optgroup>
    </select>
  );
}
