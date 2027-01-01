import type {
  TrackerFilterStatus,
  TrackerStatusCounts,
} from "@nestor/contracts";
import { CountFigure } from "../../lists";
import { PageTabs } from "../../shared/layout/page-tabs";
import {
  countGroup,
  STAGE_GROUPS,
} from "../../application-detail/tracking/tracker-format";
import { NO_FILTER } from "./application-list-filter";
import type { useApplicationsView } from "./application-view-preferences";

export const APPLICATION_STAGE_SECTIONS = [
  {
    id: "tab-not-sent",
    // Not "Not sent": that is the group of ended attempts inside it.
    label: "Before sending",
    groups: ["ready", "needs_you", "not_sent"],
  },
  {
    id: "tab-awaiting-reply",
    label: "Waiting for a reply",
    groups: ["applied"],
  },
  {
    id: "tab-in-progress",
    label: "In progress",
    groups: ["replied", "assessment", "interview", "offer"],
  },
  { id: "tab-closed", label: "Closed", groups: ["closed"] },
].map((section) => ({
  ...section,
  statuses: STAGE_GROUPS.filter((group) =>
    section.groups.includes(group.id),
  ).flatMap((group) => group.statuses),
}));

export function stageSelectionSort(
  statuses: readonly TrackerFilterStatus[],
  sort: ReturnType<typeof useApplicationsView>["filter"]["sort"],
) {
  return statuses.length === 1 && statuses[0] === "interview" ? "next" : sort;
}

export function toggleApplicationStages(
  view: ReturnType<typeof useApplicationsView>,
  option: readonly TrackerFilterStatus[],
) {
  view.setFilter((filter) => {
    const selected = option.every((status) => filter.statuses.includes(status));
    const statuses = selected
      ? filter.statuses.filter((status) => !option.includes(status))
      : [...new Set([...filter.statuses, ...option])];
    return {
      ...filter,
      statuses,
      archived: false,
      activity: null,
      due: false,
      quietForDays: null,
      sort: stageSelectionSort(statuses, filter.sort),
    };
  });
}

export function ApplicationStageTabs({
  view,
  counts,
  known,
  total,
  archivedCount,
}: {
  view: ReturnType<typeof useApplicationsView>;
  counts: TrackerStatusCounts;
  known: boolean;
  total: number;
  archivedCount: number;
}) {
  const { filter, setFilter } = view;
  const selected = filter.statuses.length
    ? (APPLICATION_STAGE_SECTIONS.find((section) =>
        filter.statuses.every((status) => section.statuses.includes(status)),
      )?.id ?? null)
    : filter.archived ||
        filter.activity ||
        filter.due ||
        filter.quietForDays !== null ||
        filter.tag ||
        filter.company ||
        filter.text
      ? null
      : "all";
  const tabs = [
    {
      id: "all",
      label: "All",
      count: total,
      title:
        archivedCount > 0
          ? `${total.toLocaleString()} in this view · ${archivedCount.toLocaleString()} archived`
          : "Show applications across all stages and clear filters.",
    },
    ...APPLICATION_STAGE_SECTIONS.map((section) => ({
      ...section,
      count: countGroup(counts, section.statuses),
      title: section.label,
    })),
  ];
  const selectTab = (id: string) => {
    const section = APPLICATION_STAGE_SECTIONS.find((item) => item.id === id);
    if (!section) {
      setFilter(NO_FILTER);
      return;
    }
    setFilter((current) => ({
      ...current,
      statuses: [...section.statuses],
      archived: false,
      activity: null,
      due: false,
      quietForDays: null,
    }));
  };
  return (
    <div
      className="min-w-0 max-w-full overflow-x-auto"
      data-application-filters
    >
      <PageTabs
        label="Which applications"
        value={selected}
        tabs={tabs.map((tab) => ({
          value: tab.id,
          label: tab.label,
          title: tab.title,
          dividerBefore: tab.id === "tab-awaiting-reply",
          data: {
            "data-stage-count": tab.id,
            "data-count": known ? tab.count : undefined,
          },
          count: (
            <CountFigure
              count={tab.count}
              known={known}
              slot={`stage:${tab.id}`}
            />
          ),
        }))}
        onChange={selectTab}
        onSelectedClick={selectTab}
      />
    </div>
  );
}
