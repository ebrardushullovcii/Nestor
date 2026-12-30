import type { ReactNode, Dispatch, SetStateAction } from "react";

import {
  TRACKER_STATUS_LABEL,
  type TrackerStatus,
  type TrackerStatusCounts,
} from "@nestor/contracts";
import { plural, countText } from "../lists";
import { cn } from "@renderer/lib/cn";
import {
  type shownGroups,
  countGroup,
  STAGE_GROUPS,
} from "../application-detail/tracker-format";

import { useRowEndRoom } from "./use-row-end-room";
import type { ApplicationActivityCounts } from "./use-application-side-reads";
import type { Prefs } from "./application-view-preferences";
import { type FilterState, NO_FILTER } from "./application-list-filter";

import { FilterChip } from "./application-filter-chip";
import type { useApplicationsList } from "./use-applications-list";

export function useApplicationStageFilters({
  activityCounts,
  prefs,
  filter,
  groupId,
  setFilter,
}: {
  activityCounts: ApplicationActivityCounts | null;
  prefs: Prefs;
  filter: FilterState;
  groupId: string | null;
  setFilter: Dispatch<SetStateAction<FilterState>>;
}) {
  // Unconfirmed ends the stage row while the row has room for it. When it has
  // not, it moves into the Filters menu beside Recent replies, the other
  // filter that narrows by activity rather than stage. Room is measured, not
  // assumed from the window width: which stages show depends on which hold
  // applications, so a fixed width hid the chip from a row with space to spare.
  const unconfirmedRoom = useRowEndRoom(activityCounts?.unconfirmed ?? "");
  const unconfirmedInMenu = !unconfirmedRoom.fits && prefs.layout !== "board";
  // Saved views can select a single Closed outcome or span several stages.
  const rejectedOnly =
    !filter.archived &&
    filter.statuses.length === 1 &&
    filter.statuses[0] === "rejected";
  const customStages =
    !filter.archived && !groupId && filter.statuses.length > 0
      ? filter.statuses.length > 1
        ? plural(filter.statuses.length, "stage")
        : TRACKER_STATUS_LABEL[filter.statuses[0] as TrackerStatus]
      : null;
  const quickView = (next: Partial<FilterState>) => {
    setFilter({ ...NO_FILTER, ...next });
  };
  const stageDivider = (
    <span
      aria-hidden="true"
      className="mx-1.5 hidden h-3.5 w-px shrink-0 bg-(--surface-panel-border) @min-[44rem]/filters:inline-block"
    />
  );
  const unconfirmedChip = (
    <FilterChip
      label="Unconfirmed"
      active={filter.activity === "unconfirmed"}
      count={activityCounts?.unconfirmed ?? 0}
      countKnown={activityCounts !== null}
      title="Subset of Waiting — sends Apply couldn't confirm went through. Checking never resends."
      toolbar={prefs.layout === "board"}
      onClick={() => quickView({ activity: "unconfirmed" })}
    />
  );
  // Secondary quick filters and modifiers live behind one Filters menu, so
  // the pipeline stages keep a single row and the list keeps its height at
  // 1280×720 with both notices showing. Every filter stays one click away.

  return {
    rejectedOnly,
    unconfirmedInMenu,
    unconfirmedChip,
    quickView,
    customStages,
    stageDivider,
    unconfirmedRoom,
  };
}

export function applicationStageFilterBar({
  prefs,
  archivedCount,
  total,
  filter,
  list,
  setFilter,
  searchInput,
  groupId,
  customStages,
  visibleGroups,
  stageCounts,
  rejectedOnly,
  stageDivider,
  unconfirmedRoom,
  unconfirmedInMenu,
  unconfirmedChip,
  filterTools,
}: {
  prefs: Prefs;
  archivedCount: number;
  total: number;
  filter: FilterState;
  list: ReturnType<typeof useApplicationsList>["list"];
  setFilter: Dispatch<SetStateAction<FilterState>>;
  searchInput: ReactNode;
  groupId: string | null;
  customStages: string | null;
  visibleGroups: ReturnType<typeof shownGroups>;
  stageCounts: TrackerStatusCounts;
  rejectedOnly: boolean;
  stageDivider: ReactNode;
  unconfirmedRoom: ReturnType<typeof useRowEndRoom>;
  unconfirmedInMenu: boolean;
  unconfirmedChip: ReactNode;
  filterTools: ReactNode;
}) {
  const filters = (
    <div
      // One row: the pipeline in order, All then every stage. In the list,
      // Filters and Save view live in the list's tool row; on the board they
      // end this row.
      className={cn(
        "@container/filters flex min-w-0 flex-wrap items-center",
        prefs.layout === "board" ? "gap-2" : "gap-1",
      )}
      data-application-filters
    >
      <AllApplicationsFilter
        archivedCount={archivedCount}
        total={total}
        prefs={prefs}
        filter={filter}
        list={list}
        setFilter={setFilter}
      />
      {prefs.layout === "board" ? (
        <div className="min-w-40">{searchInput}</div>
      ) : null}
      <BoardStageFilter
        prefs={prefs}
        setFilter={setFilter}
        filter={filter}
        groupId={groupId}
        customStages={customStages}
        visibleGroups={visibleGroups}
        stageCounts={stageCounts}
        list={list}
      />
      <ListStageFilters
        prefs={prefs}
        customStages={customStages}
        rejectedOnly={rejectedOnly}
        setFilter={setFilter}
        visibleGroups={visibleGroups}
        stageCounts={stageCounts}
        list={list}
        groupId={groupId}
        stageDivider={stageDivider}
        filter={filter}
        unconfirmedRoom={unconfirmedRoom}
        unconfirmedInMenu={unconfirmedInMenu}
        unconfirmedChip={unconfirmedChip}
      />
      {prefs.layout === "board" ? filterTools : null}
    </div>
  );

  return { filters };
}

function AllApplicationsFilter({
  archivedCount,
  total,
  prefs,
  filter,
  list,
  setFilter,
}: {
  archivedCount: number;
  total: number;
  prefs: Prefs;
  filter: FilterState;
  list: ReturnType<typeof useApplicationsList>["list"];
  setFilter: Dispatch<SetStateAction<FilterState>>;
}) {
  return (
    <div className="contents" role="group" aria-label="Quick filters">
      <FilterChip
        label="All"
        stageCount="all"
        title={
          archivedCount > 0
            ? `${total.toLocaleString()} in this view · ${archivedCount.toLocaleString()} archived`
            : "Show applications across all stages and clear filters."
        }
        toolbar={prefs.layout === "board"}
        active={
          !filter.archived &&
          !filter.statuses.length &&
          !filter.activity &&
          !filter.due &&
          !filter.quietForDays &&
          !filter.tag &&
          !filter.company &&
          !filter.text
        }
        count={total}
        countKnown={list.countsKnown}
        onClick={() => setFilter(NO_FILTER)}
      />
    </div>
  );
}

function BoardStageFilter({
  prefs,
  setFilter,
  filter,
  groupId,
  customStages,
  visibleGroups,
  stageCounts,
  list,
}: {
  prefs: Prefs;
  setFilter: Dispatch<SetStateAction<FilterState>>;
  filter: FilterState;
  groupId: string | null;
  customStages: string | null;
  visibleGroups: ReturnType<typeof shownGroups>;
  stageCounts: TrackerStatusCounts;
  list: ReturnType<typeof useApplicationsList>["list"];
}) {
  return prefs.layout === "board" ? (
    <select
      aria-label="Stage"
      // On the board the columns are the stages, so the stage filter is
      // this one compact menu at every width, never a second row of the
      // same stages as chips above the columns. The list shows every stage
      // as a chip instead.
      className="h-8 shrink-0 rounded-(--radius-field) border border-(--field-border) bg-card px-2.5 text-(length:--text-small) outline-none focus-visible:border-(--field-focus-border) focus-visible:shadow-(--field-focus-shadow)"
      onChange={(event) => {
        const group = STAGE_GROUPS.find((g) => g.id === event.target.value);
        setFilter((f) => ({
          ...f,
          archived: false,
          activity: null,
          due: false,
          quietForDays: null,
          statuses: group ? [...group.statuses] : [],
        }));
      }}
      value={filter.archived ? "" : (groupId ?? (customStages ? "custom" : ""))}
    >
      <option value="">All stages</option>
      {customStages ? (
        <option disabled value="custom">
          {customStages}
        </option>
      ) : null}
      {visibleGroups.map((group) => (
        <option key={group.id} value={group.id}>
          {group.label} (
          {countText(countGroup(stageCounts, group.statuses), list.countsKnown)}
          )
        </option>
      ))}
    </select>
  ) : null;
}

function ListStageFilters({
  prefs,
  customStages,
  rejectedOnly,
  setFilter,
  visibleGroups,
  stageCounts,
  list,
  groupId,
  stageDivider,
  filter,
  unconfirmedRoom,
  unconfirmedInMenu,
  unconfirmedChip,
}: {
  prefs: Prefs;
  customStages: string | null;
  rejectedOnly: boolean;
  setFilter: Dispatch<SetStateAction<FilterState>>;
  visibleGroups: ReturnType<typeof shownGroups>;
  stageCounts: TrackerStatusCounts;
  list: ReturnType<typeof useApplicationsList>["list"];
  groupId: string | null;
  stageDivider: ReactNode;
  filter: FilterState;
  unconfirmedRoom: ReturnType<typeof useRowEndRoom>;
  unconfirmedInMenu: boolean;
  unconfirmedChip: ReactNode;
}) {
  return prefs.layout !== "board" ? (
    <div aria-label="Which applications" className="contents" role="group">
      {customStages && !rejectedOnly ? (
        <FilterChip
          active
          label={customStages}
          title="Clear the selected stage filters."
          onClick={() => setFilter((f) => ({ ...f, statuses: [] }))}
        />
      ) : null}
      {visibleGroups
        .filter((group) => {
          const groupCount = countGroup(stageCounts, group.statuses);
          return (
            !list.countsKnown ||
            group.id === "applied" ||
            groupCount > 0 ||
            groupId === group.id
          );
        })
        .map((group, index) => (
          <span
            key={group.id}
            className="inline-flex shrink-0 items-center gap-1"
          >
            {/* Awaiting reply always starts the sent stages. Only a visible
            pre-send chip can precede it in this filtered list. */}
            {group.id === "applied" && index > 0 ? stageDivider : null}
            <FilterChip
              active={!filter.archived && groupId === group.id}
              count={countGroup(stageCounts, group.statuses)}
              countKnown={list.countsKnown}
              label={group.label}
              stageCount={group.id}
              title={group.hint}
              onClick={() =>
                setFilter((f) => {
                  const leaving = !f.archived && groupId === group.id;
                  return {
                    ...f,
                    archived: false,
                    activity: null,
                    due: false,
                    quietForDays: null,
                    statuses: leaving ? [] : [...group.statuses],
                    // Interviews read best soonest first.
                    ...(group.id === "interview" && !leaving
                      ? { sort: "next" as const }
                      : {}),
                  };
                })
              }
            />
          </span>
        ))}
      {/* Unconfirmed is a subset of Waiting, separate from additive
      stages. Without room here it lives in the Filters menu. */}
      <span
        // Whatever the last line of the row has left over. The negative
        // margin cancels the row gap, so this never starts its own line.
        className="-ml-1 flex h-6 min-w-0 flex-1 items-center overflow-x-clip"
        data-unconfirmed-slot
        ref={unconfirmedRoom.slotRef}
      >
        {unconfirmedInMenu ? null : (
          <span
            className="inline-flex shrink-0 items-center gap-1 pl-1"
            ref={unconfirmedRoom.itemRef}
          >
            {stageDivider}
            {unconfirmedChip}
          </span>
        )}
      </span>
    </div>
  ) : (
    unconfirmedChip
  );
}
