import { type TrackerStatusCounts, type TrackerView } from "@nestor/contracts";
import { Save } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { type FilterState, QUIET_DAYS } from "./application-list-filter";
import type {
  Prefs,
  useApplicationsView,
} from "./application-view-preferences";
import { ApplicationFiltersMenu } from "./application-filters-menu";
import { FilterChip } from "./application-filter-chip";

function applicationFilterCount({
  filter,
  rejectedOnly,
  unconfirmedInMenu,
}: {
  filter: FilterState;
  rejectedOnly: boolean;
  unconfirmedInMenu: boolean;
}) {
  const secondaryActiveCount = [
    filter.due,
    rejectedOnly,
    filter.activity === "recent_replies",
    unconfirmedInMenu && filter.activity === "unconfirmed",
    filter.quietForDays !== null,
    filter.archived,
    Boolean(filter.tag),
    Boolean(filter.company),
  ].filter(Boolean).length;

  return { secondaryActiveCount };
}

import type { useApplicationStageFilters } from "./application-stage-filters";
import type { useApplicationsSideReads } from "./use-application-side-reads";

interface SavedApplicationViews {
  views: TrackerView[];
  singleView: TrackerView | null;
  applyView: (view: TrackerView) => void;
  naming: string | null;
  setNaming: (name: string | null) => void;
  saveView: (name: string) => Promise<void>;
}
export function applicationFilterTools(
  view: ReturnType<typeof useApplicationsView>,
  stages: ReturnType<typeof useApplicationStageFilters>,
  model: {
    counts: TrackerStatusCounts;
    countsKnown: boolean;
    archivedCount: number;
    total: number;
  },
  chrome: ReturnType<typeof useApplicationsSideReads> & SavedApplicationViews,
) {
  const { prefs, setPrefs, filter, setFilter } = view;
  const { unconfirmedInMenu, unconfirmedChip, rejectedOnly, quickView } =
    stages;
  const { counts, countsKnown, archivedCount, total } = model;
  const {
    tags,
    dueCount,
    activityCounts,
    views,
    singleView,
    applyView,
    naming,
    setNaming,
    saveView,
  } = chrome;
  const { secondaryActiveCount } = applicationFilterCount({
    filter,
    rejectedOnly,
    unconfirmedInMenu,
  });
  // The Filters menu and Save view sit in the list's own tool row beside
  // search, sort and columns, so the stage chips above keep a single row at
  // 1280×720 instead of spilling these two onto a mostly-empty second row.
  // The board has no list bar: there they end its one filter row.
  const filterTools = (
    <>
      <ApplicationFiltersMenu activeCount={secondaryActiveCount} toolbar>
        <div
          className="flex min-w-0 flex-wrap items-center gap-1"
          role="group"
          aria-label="More filters"
        >
          {unconfirmedInMenu ? unconfirmedChip : null}
          <FilterChip
            label="Needs follow-up"
            active={filter.due}
            count={dueCount}
            countKnown={countsKnown}
            onClick={() => quickView({ due: true, sort: "next" })}
          />
          <FilterChip
            label="Recent replies"
            active={filter.activity === "recent_replies"}
            count={activityCounts?.recentReplies ?? 0}
            countKnown={activityCounts !== null}
            title="Applications with replies in the last 7 days"
            onClick={() => quickView({ activity: "recent_replies" })}
          />
          <FilterChip
            label="Rejected"
            active={rejectedOnly}
            count={counts.rejected}
            countKnown={countsKnown}
            stageCount="rejected"
            onClick={() => quickView({ statuses: ["rejected"] })}
          />
          <FilterChip
            active={filter.quietForDays !== null}
            // The count is for the default window; a saved view's own window
            // shows its count in the list summary instead.
            {...(filter.quietForDays === null ||
            filter.quietForDays === QUIET_DAYS
              ? {
                  count: activityCounts?.quiet ?? 0,
                  countKnown: activityCounts !== null,
                }
              : {})}
            label={`Quiet ${filter.quietForDays ?? QUIET_DAYS}+ days`}
            // Like the other quick filters, turning it on opens the list its
            // count is of: every application, whatever was being searched.
            onClick={() =>
              filter.quietForDays === null
                ? quickView({ quietForDays: QUIET_DAYS })
                : setFilter((f) => ({ ...f, quietForDays: null }))
            }
          />
          {archivedCount > 0 || filter.archived ? (
            <FilterChip
              active={filter.archived}
              count={archivedCount}
              countKnown={countsKnown}
              label="Archived"
              title={`${archivedCount.toLocaleString()} archived applications (kept separate from the ${total.toLocaleString()} active ones — receipts, answers and timeline stay saved).`}
              onClick={() => {
                if (!filter.archived && prefs.layout === "board") {
                  setPrefs((p) => ({ ...p, layout: "list" }));
                }
                setFilter((f) => ({
                  ...f,
                  archived: !f.archived,
                  activity: null,
                  due: false,
                  statuses: !f.archived ? [] : f.statuses,
                  quietForDays: !f.archived ? null : f.quietForDays,
                }));
              }}
            />
          ) : null}
          {tags.length > 0 ? (
            <select
              aria-label="Tag"
              className="h-8 max-w-52 shrink-0 rounded-(--radius-field) border border-(--field-border) bg-card px-2.5 text-(length:--text-small) outline-none focus-visible:border-(--field-focus-border) focus-visible:shadow-(--field-focus-shadow)"
              onChange={(event) =>
                setFilter((f) => ({ ...f, tag: event.target.value || null }))
              }
              value={filter.tag ?? ""}
            >
              <option value="">Any tag</option>
              {tags.map(({ tag, count }) => (
                <option key={tag} value={tag}>
                  {tag} ({count})
                </option>
              ))}
            </select>
          ) : null}
          <SavedApplicationViews
            singleView={singleView}
            applyView={applyView}
            views={views}
          />
        </div>
      </ApplicationFiltersMenu>
      <SaveApplicationView
        naming={naming}
        setNaming={setNaming}
        prefs={prefs}
        saveView={saveView}
      />
    </>
  );

  return { filterTools };
}

function SavedApplicationViews({
  singleView,
  applyView,
  views,
}: {
  singleView: {
    id: number;
    name: string;
    sort: "applied" | "recent" | "next";
    filter: {
      statuses: (
        | "applying"
        | "ready"
        | "needs_you"
        | "unconfirmed"
        | "awaiting_approval"
        | "parked"
        | "not_sent"
        | "applied"
        | "replied"
        | "assessment"
        | "interview"
        | "offer"
        | "rejected"
        | "withdrawn"
        | "no_reply"
      )[];
      tag: string | null;
      text: string;
      due: boolean;
      quietForDays: number | null;
      archived: boolean;
      company?: string | null | undefined;
      activity?: "unconfirmed" | "recent_replies" | null | undefined;
    };
  } | null;
  applyView: (view: TrackerView) => void;
  views: {
    id: number;
    name: string;
    sort: "applied" | "recent" | "next";
    filter: {
      statuses: (
        | "applying"
        | "ready"
        | "needs_you"
        | "unconfirmed"
        | "awaiting_approval"
        | "parked"
        | "not_sent"
        | "applied"
        | "replied"
        | "assessment"
        | "interview"
        | "offer"
        | "rejected"
        | "withdrawn"
        | "no_reply"
      )[];
      tag: string | null;
      text: string;
      due: boolean;
      quietForDays: number | null;
      archived: boolean;
      company?: string | null | undefined;
      activity?: "unconfirmed" | "recent_replies" | null | undefined;
    };
  }[];
}) {
  return singleView ? (
    <Button
      aria-label={`Open view ${singleView.name}`}
      className="max-w-56 min-w-0 shrink"
      onClick={() => applyView(singleView)}
      size="toolbar"
      title={singleView.name}
      variant="outline"
    >
      <span className="truncate">{singleView.name}</span>
    </Button>
  ) : views.length > 1 ? (
    <select
      aria-label="Saved views"
      className="h-8 max-w-52 shrink-0 rounded-(--radius-field) border border-(--field-border) bg-card px-2.5 text-(length:--text-small) outline-none focus-visible:border-(--field-focus-border) focus-visible:shadow-(--field-focus-shadow)"
      onChange={(event) => {
        const view = views.find((v) => String(v.id) === event.target.value);
        if (view) applyView(view);
      }}
      value=""
    >
      <option value="">Saved views…</option>
      {views.map((view) => (
        <option key={view.id} value={view.id}>
          {view.name}
        </option>
      ))}
    </select>
  ) : null;
}

function SaveApplicationView({
  naming,
  setNaming,
  prefs,
  saveView,
}: {
  naming: string | null;
  setNaming: (name: string | null) => void;
  prefs: Prefs;
  saveView: (name: string) => Promise<void>;
}) {
  return naming === null ? (
    <Button
      aria-label="Save view"
      className="ml-auto shrink-0"
      data-save-view
      onClick={() => setNaming("")}
      size="toolbar"
      title="Save these filters as a view"
      variant="ghost"
    >
      <Save aria-hidden />
      {/* A narrow list bar keeps the icon (named by its label). */}
      <span
        className={
          prefs.layout === "board"
            ? undefined
            : "hidden @[34rem]/apptools:inline"
        }
      >
        Save view
      </span>
    </Button>
  ) : (
    <form
      className="ml-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-1"
      onSubmit={(event) => {
        event.preventDefault();
        if (naming.trim()) void saveView(naming.trim());
      }}
    >
      <Input
        aria-label="Name this view"
        autoFocus
        className="w-40"
        onChange={(event) => setNaming(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") setNaming(null);
        }}
        placeholder="Name this view"
        size="toolbar"
        value={naming}
      />
      <Button disabled={!naming.trim()} size="toolbar" type="submit">
        Save
      </Button>
      <Button
        onClick={() => setNaming(null)}
        size="toolbar"
        type="button"
        variant="ghost"
      >
        Cancel
      </Button>
    </form>
  );
}
