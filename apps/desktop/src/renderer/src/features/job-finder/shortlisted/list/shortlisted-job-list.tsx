import type { ReactNode } from "react";
import type { ShortlistedRow } from "@nestor/contracts";
import {
  ActiveFilter,
  EmployerFilter,
  ListSummary,
} from "../../lists/list-tools";
import { shortlistStatusLabels } from "./shortlist-status-filter";
import { formatCount } from "../../lists/job-format";
import { ListPane } from "../../lists";
import { ShortlistedListRow } from "./shortlisted-list-row";
import type { useShortlistBatch } from "../apply/batch/use-shortlist-batch";
import type { useShortlistKeys } from "../use-shortlist-keys";
import type { ShortlistQueue } from "./use-shortlist-queue";

interface ShortlistedJobListProps {
  queue: ShortlistQueue;
  counts: ReturnType<typeof useShortlistBatch>["counts"];
  keys: ReturnType<typeof useShortlistKeys>;
  visualActiveId: number | null;
  rechecking: boolean;
  sendsAutomatically: boolean;
  bulkActions: ReactNode;
  empty: ReactNode;
  toolbar: ReactNode;
  notice: ReactNode;
}

function listEndNote(queue: ShortlistQueue, sendsAutomatically: boolean) {
  if (queue.filters.filtered) return null;
  if (queue.stages.tab === "shortlisted")
    return "Jobs you shortlist next appear here.";
  return sendsAutomatically
    ? "Approved resumes wait here until Apply sends them."
    : "Approved resumes wait here until Apply fills them in for your review.";
}

export function ShortlistedJobList({
  queue,
  counts,
  keys,
  visualActiveId,
  rechecking,
  sendsAutomatically,
  bulkActions,
  empty,
  toolbar,
  notice,
}: ShortlistedJobListProps) {
  const { list, selection, setSelection, pinnedLink, linkedId, settledHere } =
    queue.rows;
  const { tab } = queue.stages;
  const {
    shortlistStatus,
    setShortlistStatus,
    companyFilter,
    setCompanyFilter,
  } = queue.filters;
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      {/* Variable row heights let wrapped titles keep a tight zero-gap list. */}
      <div className="min-h-0 flex-1">
        <ListPane<ShortlistedRow>
          activeId={visualActiveId}
          bulkActions={bulkActions}
          endNote={listEndNote(queue, sendsAutomatically)}
          empty={empty}
          fillStacked
          hasMore={list.nextCursor !== null}
          label={
            tab === "shortlisted" ? "Resumes to review" : "Approved resumes"
          }
          loading={list.loading}
          error={list.error}
          onRetry={() => void list.refresh()}
          pending={rechecking}
          counting={counts.counting}
          onLoadMore={() => void list.loadMore()}
          onSelectionChange={setSelection}
          renderRow={(row, state) => (
            <ShortlistedListRow
              {...state}
              approvedSettled={settledHere?.row.id === row.id}
              pinnedLink={pinnedLink && row.id === linkedId}
              onActivate={keys.openRow}
              onDemand={Boolean(list.statusCounts?.on_demand)}
              onToggle={keys.toggle}
              row={row}
              sheetMode={queue.layout.reading.sheet}
            />
          )}
          rows={list.rows}
          selectedCount={counts.selectedCount}
          selection={selection}
          toolbar={toolbar}
          notice={notice}
          summary={
            <ListSummary
              filters={
                <>
                  {shortlistStatus ? (
                    <ActiveFilter
                      label={shortlistStatusLabels[shortlistStatus]}
                      onClear={() => setShortlistStatus(undefined)}
                    />
                  ) : null}
                  {companyFilter ? (
                    <EmployerFilter
                      company={companyFilter}
                      onClear={() => setCompanyFilter(null)}
                    />
                  ) : null}
                </>
              }
            >
              {formatCount(counts.total)}
              {counts.totalCapped ? "+" : ""}{" "}
              {counts.total === 1 ? "job" : "jobs"}
            </ListSummary>
          }
          total={counts.total}
          totalCapped={counts.totalCapped}
          variableRowHeight
          windowed
        />
      </div>
    </div>
  );
}
