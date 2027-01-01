import type { Dispatch, SetStateAction } from "react";
import {
  TRACKER_STATUS_LABEL,
  type TrackerStatus,
  type TrackerSelectionInput,
} from "@nestor/contracts";
import { Archive, ArchiveRestore } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { NO_SELECTION, plural, type ListSelection } from "../../lists";
import type {
  useSetArchived,
  useSetStatus,
} from "../../application-detail/application-detail";
import { OPEN_STATUSES } from "../../application-detail/tracking/tracker-format";
import type { FilterState } from "./application-list-filter";

export function ApplicationBulkActions({
  filter,
  moving,
  target,
  setMoving,
  setArchived,
  setSelection,
  showBulkMarkNoReply,
  setStatus,
  showBulkArchive,
  showBulkMove,
  selectedCount,
}: {
  filter: FilterState;
  moving: boolean;
  target: () => TrackerSelectionInput | null;
  setMoving: (moving: boolean) => void;
  setArchived: ReturnType<typeof useSetArchived>;
  setSelection: Dispatch<SetStateAction<ListSelection>>;
  showBulkMarkNoReply: boolean;
  setStatus: ReturnType<typeof useSetStatus>;
  showBulkArchive: boolean;
  showBulkMove: boolean;
  selectedCount: number;
}) {
  return (
    <>
      {filter.archived ? (
        <Button
          data-bulk-restore
          disabled={moving}
          onClick={() => {
            const sel = target();
            if (!sel) return;
            setMoving(true);
            void setArchived(sel, false)
              .then(() => setSelection(NO_SELECTION))
              .finally(() => setMoving(false));
          }}
          size="toolbar"
          type="button"
          variant="ghost"
        >
          <ArchiveRestore aria-hidden />
          Restore
        </Button>
      ) : null}
      {showBulkMarkNoReply ? (
        <Button
          data-bulk-mark-no-reply
          disabled={moving}
          onClick={() => {
            const sel = target();
            if (!sel) return;
            setMoving(true);
            void setStatus(sel, "no_reply")
              .then(() => setSelection(NO_SELECTION))
              .finally(() => setMoving(false));
          }}
          size="toolbar"
          title="Close selected applications as No reply (receipts kept)"
          type="button"
          variant="ghost"
        >
          Mark no reply
        </Button>
      ) : null}
      {showBulkArchive ? (
        <Button
          data-bulk-archive
          disabled={moving}
          onClick={() => {
            const sel = target();
            if (!sel) return;
            setMoving(true);
            void setArchived(sel, true)
              .then(() => setSelection(NO_SELECTION))
              .finally(() => setMoving(false));
          }}
          size="toolbar"
          title="Archive inactive or closed applications (receipts and history are preserved)"
          type="button"
          variant="ghost"
        >
          <Archive aria-hidden />
          Archive
        </Button>
      ) : null}
      {showBulkMove ? (
        <select
          aria-busy={moving || undefined}
          aria-label={`Move ${plural(selectedCount, "selected application")} to`}
          className="h-8 rounded-(--radius-button) border border-(--control-border) bg-card px-2 text-(length:--text-small) font-medium outline-none focus-visible:border-(--field-focus-border) focus-visible:shadow-(--field-focus-shadow) disabled:cursor-not-allowed disabled:opacity-60"
          disabled={moving}
          onChange={(event) => {
            const status = event.target.value as Exclude<
              TrackerStatus,
              "applying" | "not_sent"
            >;
            if (!status) return;
            const selection = target();
            if (!selection) return;
            setMoving(true);
            void setStatus(selection, status)
              .then(() => setSelection(NO_SELECTION))
              .finally(() => setMoving(false));
          }}
          value=""
        >
          <option value="">Move to…</option>
          {[...OPEN_STATUSES, "rejected", "withdrawn", "no_reply"].map(
            (status) => (
              <option key={status} value={status}>
                {TRACKER_STATUS_LABEL[status as TrackerStatus]}
              </option>
            ),
          )}
        </select>
      ) : null}
    </>
  );
}
