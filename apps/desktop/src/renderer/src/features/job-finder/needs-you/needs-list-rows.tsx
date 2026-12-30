import { Input } from "@renderer/components/ui/input";
import { ListPane } from "../lists";
import { describeFailure } from "../shared/describe-failure";
import { refreshNeedsYouCounts } from "../shared/use-needs-you-count";
import { EmployerAnswersSection } from "./employer-answers";
import { NeedsListBulkActions } from "./needs-list-bulk-actions";
import { NeedsListEmpty } from "./needs-list-empty";
import type { Item } from "./needs-list-items";
import { isSite } from "./needs-list-items";
import { ReadyListSection } from "./needs-list-sections";
import { NeedsSiteListRow } from "./needs-site-list-row";
import { NeedsTaskListRow } from "./needs-task-list-row";

import type { NeedsListModel } from "./use-needs-list-model";
export function NeedsListRows({ model }: { model: NeedsListModel }) {
  const {
    filters,
    focus,
    sites: siteData,
    selection,
    tasks,
    walking,
    actions,
    applications,
    presentation,
    alerts,
    employers,
    walkState,
    opening,
  } = model;
  const { tab, text, setText } = filters;
  const { activeId, editing, setSelection } = focus;
  const { list } = tasks;
  const {
    sites,
    rows,
    siteRows,
    sitesOpen,
    sitesPending,
    sitesFailed,
    sitesUnresolved,
    showSites,
  } = siteData;
  const { total, visibleSelection, selectedCount, toggle } = selection;
  const { readyRow } = applications;
  const { openRow } = opening;
  const { checks } = walkState;
  const { sitesHeader, showGroups, summary, readyCount } = presentation;
  const footer = <NeedsRowsFooter model={model} />;

  return (
    <ListPane<Item>
      activeId={readyRow ? null : activeId}
      fillStacked
      // The first read paints its rows' placeholders at once; later
      // tab and filter switches keep the short wait.
      immediatePlaceholder={!list.countsKnown}
      label={tab === "tasks" ? "Things needing you" : "Saved form answers"}
      noun={tab === "tasks" ? "item" : "answer"}
      rows={rows}
      total={total}
      // Until every site page is read the merged count is unknown:
      // "Select all matching", never the raw sign-in count.
      totalCapped={list.totalCapped || sites.totalCapped || sitesUnresolved}
      loading={list.loading}
      error={list.error ? describeFailure(list.error).sentence : null}
      onRetry={() => {
        // List, site rows and counts recover together: the summary
        // and tabs never stay behind the rows they describe.
        void list.refresh();
        void sites.refresh();
        void refreshNeedsYouCounts();
      }}
      hasMore={
        !editing &&
        (list.nextCursor !== null || (sitesOpen && sites.nextCursor !== null))
      }
      onLoadMore={() =>
        void (list.nextCursor !== null || !showSites
          ? list.loadMore()
          : sites.loadMore())
      }
      footer={footer}
      selection={visibleSelection}
      selectedCount={selectedCount}
      counting={visibleSelection.all && sitesPending}
      countText={
        visibleSelection.all && sitesFailed ? "Couldn’t count" : undefined
      }
      onSelectionChange={setSelection}
      summary={summary}
      toolbar={
        <Input
          id="needs-you-filter"
          aria-label="Filter Needs you"
          className="min-w-0 flex-1"
          data-list-search
          size="toolbar"
          type="search"
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder="Find a question  /"
        />
      }
      bulkActions={
        <NeedsListBulkActions
          {...selection}
          {...siteData}
          {...focus}
          {...walking}
          {...actions}
          tab={tab}
          list={list}
        />
      }
      empty={
        <NeedsListEmpty
          {...filters}
          {...applications}
          {...focus}
          {...presentation}
          {...alerts}
          {...employers}
          readyLabel={readyCount.toLocaleString()}
        />
      }
      renderRow={(row, state) =>
        isSite(row) ? (
          <NeedsSiteListRow
            row={row}
            siteRows={siteRows}
            sitesHeader={sitesHeader}
            state={state}
            checks={checks}
            openRow={openRow}
            toggle={toggle}
          />
        ) : (
          <NeedsTaskListRow
            row={row}
            showGroups={showGroups}
            siteRows={siteRows}
            list={list}
            state={state}
            openRow={openRow}
            toggle={toggle}
          />
        )
      }
    />
  );
}

function NeedsRowsFooter({ model }: { model: NeedsListModel }) {
  const { tab, text } = model.filters;
  const { employerAnswers } = model.employers;
  const { appsLoaded, sitesOpen, siteRows } = model.sites;
  const { sitesHeader, readyCount } = model.presentation;
  const { visibleReadyRows, selectReady, readyRow } = model.applications;
  return tab !== "tasks" ? (
    <div className="border-t border-(--surface-panel-border) px-4 py-5">
      <EmployerAnswersSection
        answers={employerAnswers}
        filtered={!!text}
        headingLevel={2}
      />
    </div>
  ) : (
    <>
      {appsLoaded && !sitesOpen && siteRows.length > 0
        ? sitesHeader(false)
        : null}
      {readyCount > 0 ? (
        <ReadyListSection
          readyCount={readyCount}
          visibleReadyRows={visibleReadyRows}
          selectReady={selectReady}
          readyRow={readyRow}
        />
      ) : null}
    </>
  );
}
