import { useLayoutEffect, useRef, useState } from "react";
import type { ShortlistStatus, ShortlistedPage } from "@nestor/contracts";
import { FilterGroup, FilterOption, ListFilters } from "../../lists/list-tools";

export const shortlistStatusLabels: Record<ShortlistStatus, string> = {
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

const statuses = Object.keys(shortlistStatusLabels) as ShortlistStatus[];

export function ShortlistStatusFilter({
  counts,
  value,
  onChange,
}: {
  counts: ShortlistedPage["statusCounts"];
  value: ShortlistStatus | undefined;
  onChange: (status: ShortlistStatus | undefined) => void;
}) {
  return (
    <ListFilters active={value ? 1 : 0} title="Filter by status">
      {(close) => (
        <HeldStatusOptions
          counts={counts}
          value={value}
          onChange={(next) => {
            onChange(next);
            close();
          }}
        />
      )}
    </ListFilters>
  );
}

function HeldStatusOptions({
  counts,
  value,
  onChange,
}: Parameters<typeof ShortlistStatusFilter>[0]) {
  const [held] = useState(() => counts);
  const group = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    group.current
      ?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')
      ?.focus();
  }, []);
  const renderOption = (key: ShortlistStatus) => {
    const count = held?.[key] ?? 0;
    if (!count && key !== value) return null;
    return (
      <FilterOption
        key={key}
        data={{
          "data-shortlist-status-value": key,
          "data-shortlist-status-count": count,
        }}
        label={shortlistStatusLabels[key]}
        count={count}
        on={key === value}
        one
        onToggle={() => onChange(key)}
      />
    );
  };
  return (
    <div
      ref={group}
      data-shortlist-status-filter
      data-shortlist-status-held="true"
    >
      <FilterGroup label="Status">
        <FilterOption
          data={{ "data-shortlist-status-value": "" }}
          label="All statuses"
          on={!value}
          one
          onToggle={() => onChange(undefined)}
        />
        {statuses.slice(0, 2).map(renderOption)}
        <div
          aria-label="Current status"
          className="grid gap-1 border-t border-(--surface-panel-border) pt-1 empty:hidden"
          role="group"
        >
          {statuses.slice(2).map(renderOption)}
        </div>
      </FilterGroup>
    </div>
  );
}
