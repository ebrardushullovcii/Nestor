import { type TrackerFilterStatus } from "@nestor/contracts";
import {
  ActiveFilter,
  EmployerFilter,
  FilterGroup,
  FilterOption,
  ListFilters,
  ListSummary,
} from "../lists";
import { countGroup, STAGE_GROUPS } from "../application-detail/tracker-format";
import {
  APPLICATION_STAGE_SECTIONS,
  stageSelectionSort,
  toggleApplicationStages,
} from "./application-stage-filters";
import {
  type FilterState,
  NO_FILTER,
  QUIET_DAYS,
} from "./application-list-filter";
import type { useApplicationsView } from "./application-view-preferences";
import type { useApplicationsSideReads } from "./use-application-side-reads";
import type { useSavedApplicationViews } from "./use-applications-filters";
import type {
  useApplicationsList,
  applicationCounts,
} from "./use-applications-list";

type Chrome = ReturnType<typeof useApplicationsSideReads> &
  ReturnType<typeof useSavedApplicationViews>;
type Model = ReturnType<typeof useApplicationsList> &
  ReturnType<typeof applicationCounts> & { archivedCount: number };

const selectClass =
  "h-8 w-full rounded-(--radius-field) border border-(--field-border) bg-card px-2 text-(length:--text-small) focus-ring";
const rejected = {
  id: "rejected",
  label: "Rejected",
  statuses: ["rejected"] as readonly TrackerFilterStatus[],
  hint: "Applications marked rejected.",
};

function stageOption(groups: readonly string[]) {
  return STAGE_GROUPS.filter((group) => groups.includes(group.id));
}

export function ApplicationFilterMenu({
  view,
  model,
  chrome,
}: {
  view: ReturnType<typeof useApplicationsView>;
  model: Model;
  chrome: Chrome;
}) {
  const { filter, setFilter, setPrefs } = view;
  const { list, stageCounts, archivedCount, total } = model;
  const { activityCounts, dueCount } = chrome;
  const quickView = (next: Partial<FilterState>) =>
    setFilter({ ...NO_FILTER, ...next });
  const renderStage = (group: (typeof STAGE_GROUPS)[number]) => {
    const count = countGroup(stageCounts, group.statuses);
    return (
      <FilterOption
        key={group.id}
        label={
          group.id === "needs_you"
            ? "Waiting for you"
            : group.id === "ready"
              ? "Ready"
              : group.label
        }
        title={group.hint}
        count={count}
        countKnown={list.countsKnown}
        data={{
          "data-stage-count": group.id,
          "data-count": list.countsKnown ? count : undefined,
        }}
        on={group.statuses.every((status) => filter.statuses.includes(status))}
        onToggle={() => toggleApplicationStages(view, group.statuses)}
      />
    );
  };
  const active =
    filter.statuses.length +
    [
      filter.activity,
      filter.due,
      filter.quietForDays !== null,
      filter.archived,
      filter.tag,
      filter.company,
    ].filter(Boolean).length;
  return (
    <ListFilters
      active={active}
      data={{ "data-application-filters-menu": "" }}
      width={320}
      height={660}
      title="More filters: follow-ups, replies, Rejected, Quiet, Archived, tags and saved views"
    >
      {(close) => (
        <div className="grid gap-3">
          {APPLICATION_STAGE_SECTIONS.map((section) => (
            <FilterGroup key={section.id} label={section.label}>
              {stageOption(section.groups).map(renderStage)}
              {section.id === "tab-closed" ? renderStage(rejected) : null}
              {section.id === "tab-awaiting-reply" ? (
                <FilterOption
                  label="Unconfirmed"
                  on={filter.activity === "unconfirmed"}
                  count={activityCounts?.unconfirmed ?? 0}
                  countKnown={activityCounts !== null}
                  title="Subset of Waiting — sends Apply couldn't confirm went through. Checking never resends."
                  onToggle={() => quickView({ activity: "unconfirmed" })}
                />
              ) : null}
            </FilterGroup>
          ))}
          <FilterGroup label="More">
            {stageOption(["applying"]).map(renderStage)}
            <FilterOption
              label="Needs follow-up"
              on={filter.due}
              count={dueCount}
              countKnown={list.countsKnown}
              onToggle={() => quickView({ due: true, sort: "next" })}
            />
            <FilterOption
              label="Recent replies"
              on={filter.activity === "recent_replies"}
              count={activityCounts?.recentReplies ?? 0}
              countKnown={activityCounts !== null}
              title="Applications with replies in the last 7 days"
              onToggle={() => quickView({ activity: "recent_replies" })}
            />
            <FilterOption
              label={`Quiet ${filter.quietForDays ?? QUIET_DAYS}+ days`}
              on={filter.quietForDays !== null}
              {...(filter.quietForDays === null ||
              filter.quietForDays === QUIET_DAYS
                ? {
                    count: activityCounts?.quiet ?? 0,
                    countKnown: activityCounts !== null,
                  }
                : {})}
              onToggle={() =>
                filter.quietForDays === null
                  ? quickView({ quietForDays: QUIET_DAYS })
                  : setFilter((current) => ({ ...current, quietForDays: null }))
              }
            />
            {archivedCount > 0 || filter.archived ? (
              <FilterOption
                label="Archived"
                on={filter.archived}
                count={archivedCount}
                countKnown={list.countsKnown}
                title={`${archivedCount.toLocaleString()} archived applications (kept separate from the ${total.toLocaleString()} active ones — receipts, answers and timeline stay saved).`}
                onToggle={() => {
                  if (!filter.archived && view.prefs.layout === "board") {
                    setPrefs((current) => ({ ...current, layout: "list" }));
                  }
                  setFilter((current) => ({
                    ...current,
                    archived: !current.archived,
                    statuses: !current.archived ? [] : current.statuses,
                    activity: null,
                    due: false,
                    quietForDays: !current.archived
                      ? null
                      : current.quietForDays,
                  }));
                  close();
                }}
              />
            ) : null}
          </FilterGroup>
          <ApplicationFilterSelects view={view} chrome={chrome} close={close} />
        </div>
      )}
    </ListFilters>
  );
}

function ApplicationFilterSelects({
  view,
  chrome,
  close,
}: {
  view: ReturnType<typeof useApplicationsView>;
  chrome: Chrome;
  close: () => void;
}) {
  const { filter, setFilter } = view;
  const { tags, views, applyView, singleView } = chrome;
  return (
    <>
      {tags.length ? (
        <FilterGroup label="Tag">
          <select
            className={selectClass}
            aria-label="Tag"
            value={filter.tag ?? ""}
            onChange={(event) => {
              const tag = event.target.value || null;
              setFilter((current) => ({ ...current, tag }));
            }}
          >
            <option value="">Any tag</option>
            {tags.map(({ tag, count }) => (
              <option key={tag} value={tag}>
                {tag} ({count})
              </option>
            ))}
          </select>
        </FilterGroup>
      ) : null}
      {views.length ? (
        <FilterGroup label="Saved views">
          {singleView ? (
            <FilterOption
              label={singleView.name}
              on={chrome.activeView?.id === singleView.id}
              one
              title={singleView.name}
              data={{ "data-saved-view": String(singleView.id) }}
              onToggle={() => {
                applyView(singleView);
                close();
              }}
            />
          ) : (
            <select
              className={selectClass}
              aria-label="Saved views"
              value={chrome.activeView?.id ?? ""}
              onChange={(event) => {
                const saved = views.find(
                  (item) => String(item.id) === event.target.value,
                );
                if (saved) {
                  applyView(saved);
                  close();
                }
              }}
            >
              <option value="">Saved views…</option>
              {views.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          )}
        </FilterGroup>
      ) : null}
    </>
  );
}

export function ApplicationFilterSummary({
  view,
  model,
  chrome,
}: {
  view: ReturnType<typeof useApplicationsView>;
  model: Model;
  chrome: Chrome;
}) {
  const { filter, setFilter } = view;
  const { list, sentTrackedCount } = model;
  const clear = (patch: Partial<FilterState>) => () =>
    setFilter((current) => ({ ...current, ...patch }));
  const remaining = new Set(filter.statuses);
  const stages = [...STAGE_GROUPS, rejected].flatMap((group) => {
    const selected = group.statuses.filter((status) => remaining.has(status));
    if (
      !selected.length ||
      (group.id === "closed" &&
        selected.length === 1 &&
        selected[0] === "rejected")
    )
      return [];
    selected.forEach((status) => remaining.delete(status));
    return [{ ...group, selected }];
  });
  return (
    <ListSummary
      filters={
        <>
          {stages.map((group) => (
            <ActiveFilter
              key={group.id}
              label={group.label}
              onClear={() =>
                setFilter((current) => {
                  const statuses = current.statuses.filter(
                    (status) => !group.selected.includes(status),
                  );
                  return {
                    ...current,
                    statuses,
                    sort: stageSelectionSort(statuses, current.sort),
                  };
                })
              }
            />
          ))}
          {filter.activity ? (
            <ActiveFilter
              label={
                filter.activity === "unconfirmed"
                  ? "Unconfirmed"
                  : "Recent replies"
              }
              onClear={clear({ activity: null })}
            />
          ) : null}
          {filter.due ? (
            <ActiveFilter
              label="Needs follow-up"
              onClear={clear({ due: false })}
            />
          ) : null}
          {filter.tag ? (
            <ActiveFilter
              label={`Tag: ${filter.tag}`}
              onClear={clear({ tag: null })}
            />
          ) : null}
          {filter.company ? (
            <EmployerFilter
              company={filter.company}
              onClear={clear({ company: null })}
            />
          ) : null}
          {filter.quietForDays !== null ? (
            <ActiveFilter
              label={`Quiet ${filter.quietForDays}+ days`}
              onClear={clear({ quietForDays: null })}
            />
          ) : null}
          {filter.archived ? (
            <ActiveFilter
              label="Archived"
              onClear={clear({ archived: false })}
            />
          ) : null}
          {chrome.activeView ? (
            <ActiveFilter
              label={chrome.activeView.name}
              onClear={() => setFilter(NO_FILTER)}
            />
          ) : null}
        </>
      }
    >
      <span className="tabular-nums">
        {list.countsKnown
          ? `${list.total.toLocaleString()}${list.totalCapped ? "+" : ""} ${list.total === 1 ? "application" : "applications"}`
          : "Loading applications…"}
        {list.countsKnown && chrome.showSentCount && sentTrackedCount > 0
          ? ` · ${sentTrackedCount.toLocaleString()} sent`
          : null}
      </span>
    </ListSummary>
  );
}
