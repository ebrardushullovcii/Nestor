import type { ApplyEmployerNeedsYouNotice } from "@nestor/contracts";
import type { NavigateFunction } from "react-router-dom";
import { Button } from "@renderer/components/ui/button";

export function ShortlistApplyEmployerNotices({
  applyEmployerNotices,
  navigate,
  setApplyEmployerNotices,
}: {
  applyEmployerNotices: ApplyEmployerNeedsYouNotice[];
  navigate: NavigateFunction;
  setApplyEmployerNotices: (value: ApplyEmployerNeedsYouNotice[]) => void;
}) {
  return applyEmployerNotices.length > 0 ? (
    <div
      className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 rounded-(--radius-field) border border-(--surface-panel-border) py-1.5 pr-1 pl-2.5 text-xs leading-4 text-foreground-soft"
      data-shortlisted-apply-employer-notices
      role="status"
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
        <span>
          Queued sibling roles for employers with open Needs you items:
        </span>
        {applyEmployerNotices.map((notice) => (
          <button
            key={notice.employerKey}
            className="inline-flex min-h-6 max-w-full items-center py-0.5 text-left font-medium text-foreground underline decoration-current/50 underline-offset-2 hover:decoration-current"
            onClick={() =>
              void navigate(
                `/job-finder/actions?employer=${encodeURIComponent(notice.company)}`,
              )
            }
            type="button"
          >
            {`${notice.company} (${notice.openTaskCount} open)`}
          </button>
        ))}
      </div>
      <Button
        onClick={() => setApplyEmployerNotices([])}
        size="xs"
        variant="ghost"
      >
        Dismiss
      </Button>
    </div>
  ) : null;
}
