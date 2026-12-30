import type { useApplicationTrackerActions } from "./use-application-tracker-actions";
import { type TrackerRow } from "@nestor/contracts";

import { ArchiveRestore } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { formatDay } from "./tracker-format";

export function ArchivedApplicationBanner({
  row,
  tracking,
}: {
  row: TrackerRow;
  tracking: ReturnType<typeof useApplicationTrackerActions>;
}) {
  const { archiving, archive } = tracking;
  return row.archivedAt ? (
    <div
      className="flex flex-wrap items-center justify-between gap-2 rounded-(--radius-field) border border-(--surface-panel-border) bg-(--surface-muted) px-3 py-2 text-sm"
      data-archived-banner
    >
      <span className="min-w-0 text-foreground-soft">
        Archived {formatDay(row.archivedAt)} · Receipts, answers, and timeline
        are preserved.
      </span>
      <Button
        data-restore-application
        disabled={archiving}
        onClick={() => archive(row.id, false)}
        size="toolbar"
        type="button"
        variant="outline"
      >
        <ArchiveRestore aria-hidden />
        Restore
      </Button>
    </div>
  ) : null;
}
