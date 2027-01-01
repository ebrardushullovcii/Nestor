import { ListPane, toggleSelection } from "../../lists";

import { ListEmpty } from "../../lists/status/list-empty";

import { type SiteDebugActions } from "../details/profile-discovery-target-row";

import {
  ProfileSiteFilters,
  ProfileSiteBulkButtons,
} from "./profile-site-list-controls";
import { ProfileSiteListRow } from "./profile-site-list-row";
import type { useProfileSiteList } from "./use-profile-site-list";
import type { useProfileSiteSelection } from "./use-profile-site-selection";
import type { useProfileSiteBulkActions } from "./use-profile-site-bulk-actions";

export function ProfileSiteListPane({
  results,
  selected,
  bulk,
  debug,
}: {
  results: ReturnType<typeof useProfileSiteList>;
  selected: ReturnType<typeof useProfileSiteSelection>;
  bulk: ReturnType<typeof useProfileSiteBulkActions>;
  debug: SiteDebugActions;
}) {
  const {
    list,
    requestKey,
    shownKey,
    query: { text, filter },
    setText,
    setFilter,
  } = results;
  const {
    activeId,
    setActiveId,
    selection,
    setSelection,
    selectedCount,
    widespreadOutage,
    yieldBySiteId,
  } = selected;
  return (
    <ListPane
      label="Job sites"
      listKey={shownKey}
      noun="site"
      rows={list.rows}
      stale={shownKey !== requestKey || list.stale}
      summary={
        <span className="tabular-nums">
          {`${list.total.toLocaleString()} ${list.total === 1 ? "site" : "sites"}`}
          {filter === "all" &&
          list.total === list.counts.all &&
          list.total > list.counts.enabled
            ? ` · ${list.counts.enabled.toLocaleString()} enabled`
            : ""}
        </span>
      }
      total={list.total}
      totalCapped={false}
      loading={list.loading}
      // The tab's first read paints placeholder rows at once; a new
      // search or filter keeps the short wait.
      immediatePlaceholder={!list.countsKnown}
      hasMore={list.nextCursor !== null}
      onLoadMore={() => void list.loadMore()}
      variableRowHeight
      windowed
      activeId={activeId}
      selection={selection}
      selectedCount={selectedCount}
      onSelectionChange={setSelection}
      toolbar={<ProfileSiteFilters controls={results} />}
      bulkActions={
        <ProfileSiteBulkButtons
          bulk={bulk}
          selectedCount={selectedCount}
          canCheck={!!debug.onCheckSites}
          isSiteCheckRunning={debug.isSiteCheckRunning}
        />
      }
      renderRow={(row, state) => (
        <ProfileSiteListRow
          row={row}
          state={state}
          yieldMetrics={yieldBySiteId[String(row.id)]}
          widespreadOutage={widespreadOutage}
          onActivate={setActiveId}
          onToggle={(id, shift) =>
            setSelection((current) =>
              toggleSelection(current, id, shift, list.rows),
            )
          }
        />
      )}
      empty={
        text ? (
          <ListEmpty
            action={{
              label: "Clear filter",
              onClick: () => setText(""),
            }}
            title={`No site matches “${text.trim()}”`}
          />
        ) : filter !== "all" ? (
          <ListEmpty
            action={{
              label: "Show all sites",
              onClick: () => setFilter("all"),
            }}
            title="No site fits this filter"
          />
        ) : (
          <ListEmpty
            detail="Searches look at the job sites you add above."
            title="No job sites yet"
          />
        )
      }
    />
  );
}
