import { Button } from "@renderer/components/ui/button";
import { plural } from "../lists";
import { NO_FILTER } from "./list/application-list-filter";
import { ApplicationStageTabs } from "./list/application-stage-filters";
import {
  ApplicationFilterMenu,
  ApplicationFilterSummary,
} from "./list/application-filter-tools";

import { useRef, type ReactNode, type RefObject } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useToast } from "@renderer/components/ui/toast";
import { LockedScreenLayout } from "../shared/layout/locked-screen-layout";
import {
  useSetArchived,
  useSetStatus,
  useTrackerChangeToast,
} from "../application-detail/application-detail";

import { useApplicationsSideReads } from "./use-application-side-reads";
import {
  useApplicationsList,
  applicationCounts,
} from "./list/use-applications-list";

import {
  applicationExport,
  useCompanyFilter,
} from "./list/application-list-commands";

import { useApplicationsReplyTracking } from "./use-applications-reply-tracking";
import {
  useFirstApplicationStep,
  applicationListDetails,
} from "./list/application-list-details";

import { ApplicationsBoardView } from "./board/applications-board-view";

import { ApplicationsHeader } from "./applications-header";
import { ApplicationsListView } from "./list/applications-list-view";
import {
  useApplicationsView,
  useSaveApplicationsPreferences,
  FILTER_ID,
} from "./list/application-view-preferences";
import {
  useApplicationsSelection,
  useApplicationsSelectionEffects,
} from "./list/use-applications-selection";
import { useApplicationsListInteractions } from "./list/use-applications-list-interactions";
import { useSavedApplicationViews } from "./list/use-applications-filters";
import { ListSearch, ListSort, ListTools } from "../lists/index";
import { useEffectWhileKeptRouteShown } from "../shared/layout/kept-route-visibility";

/** Applications in the list or board, with the same details beside either view. */
export function ApplicationsScreen() {
  const { showToast } = useToast();
  const navigate = useNavigate();
  const setStatus = useSetStatus();
  const setArchived = useSetArchived();
  const showChange = useTrackerChangeToast();
  const view = useApplicationsView();
  const [searchParams] = useSearchParams();
  const { key: navigationKey } = useLocation();
  const selection = useApplicationsSelection(searchParams);
  const model = useApplicationsList({ filter: view.filter });
  const archivedCount = model.list.archivedCount ?? 0;

  useSaveApplicationsPreferences(view.prefs);
  const headerRef = useRef<HTMLDivElement>(null);
  useLockedFrameUnscrolled(headerRef);
  const side = useApplicationsSideReads(model.list);
  const selectionEffects = useApplicationsSelectionEffects(
    selection,
    view,
    model,
    { searchParams, navigationKey },
  );
  const saved = useSavedApplicationViews(view, model.query, side, {
    showChange,
    showToast,
  });
  const counts = applicationCounts({ list: model.list, archivedCount });
  const replies = useApplicationsReplyTracking({
    hasSentApplications: counts.hasSentApplications,
    searchParams,
    navigationKey,
  });
  const firstStep = useFirstApplicationStep(
    model.list.countsKnown && counts.total === 0,
  );
  const selectionState = { ...selection, ...selectionEffects };
  const list = { ...model, ...counts, archivedCount };
  const interactions = useApplicationsListInteractions(
    view,
    list,
    selectionState,
    setStatus,
  );
  const chrome = { ...side, ...saved };
  const toolbar = (
    <ApplicationsListToolbar
      view={view}
      filters={
        <ApplicationFilterMenu view={view} model={list} chrome={chrome} />
      }
    />
  );
  const summary = (
    <ApplicationFilterSummary view={view} model={list} chrome={chrome} />
  );
  const { handleFilterCompany } = useCompanyFilter({
    setFilter: view.setFilter,
  });
  const details = applicationListDetails({
    ...selection,
    list: model.list,
    firstStep,
    navigate,
    handleFilterCompany,
  });
  const { exportCsv } = applicationExport({ query: model.query, showToast });
  const followUp = followUpNotice(view, side.dueCount);
  const board = view.prefs.layout === "board";

  return (
    <LockedScreenLayout
      contentClassName={
        board ? "split:overflow-hidden" : "flex flex-col overflow-hidden"
      }
      lockContentHeight
      lockStacked={!board}
      // The board's columns get 8px clear of the toolbar; the list keeps its height.
      topClassName={board ? "pb-2" : "pb-1.5"}
      topContent={
        <ApplicationsHeader
          view={view}
          replies={replies}
          selectionState={selectionState}
          rows={interactions.rows}
          // Most people have sent some; the button holds its place until known.
          hasSentApplications={
            counts.hasSentApplications || !model.list.countsKnown
          }
          headerRef={headerRef}
          tabs={
            <ApplicationStageTabs
              view={view}
              counts={counts.stageCounts}
              known={model.list.countsKnown}
              total={counts.total}
              archivedCount={archivedCount}
            />
          }
          saved={saved}
          below={
            board ? (
              <>
                {toolbar}
                {summary}
                {followUp}
              </>
            ) : null
          }
          exportCsv={exportCsv}
        />
      }
    >
      {board ? (
        <ApplicationsBoardView
          query={model.query}
          prefs={view.prefs}
          selection={selection.selection}
          sheetOpen={selection.sheetOpen}
          activeId={selection.activeId}
          counts={counts.counts}
          list={model.list}
          emptyApplications={details.emptyApplications}
          setActiveId={selection.setActiveId}
          setSheetOpen={selection.setSheetOpen}
          detail={details.detail}
        />
      ) : (
        <ApplicationsListView
          view={view}
          selectionState={selectionState}
          model={list}
          interactions={interactions}
          tracker={{ setArchived, setStatus }}
          details={details}
          toolbar={toolbar}
          summary={summary}
          followUp={followUp}
          followUpPending={side.dueCount === null}
        />
      )}
    </LockedScreenLayout>
  );
}

function followUpNotice(
  view: ReturnType<typeof useApplicationsView>,
  dueCount: number | null,
) {
  if (!dueCount || view.filter.due) return null;
  const applications = plural(dueCount, "application");
  return (
    <div className="flex items-center gap-2 text-(length:--text-small)">
      <span
        aria-hidden
        className="size-1.5 shrink-0 rounded-full bg-(--warning-text)"
      />
      <span className="min-w-0 flex-1">
        {applications} {dueCount === 1 ? "is" : "are"} due a follow-up
      </span>
      <Button
        onClick={() =>
          view.setFilter({ ...NO_FILTER, due: true, sort: "next" })
        }
        size="toolbar"
        title={`Follow up on ${applications}`}
        variant="ghost"
      >
        Follow up
      </Button>
    </div>
  );
}

function ApplicationsListToolbar({
  view,
  filters,
}: {
  view: ReturnType<typeof useApplicationsView>;
  filters: ReactNode;
}) {
  const { filter, setFilter } = view;
  return (
    <ListTools>
      <ListSearch
        id={FILTER_ID}
        label="Find an application"
        placeholder="Filter applications"
        title="Filter by company or role"
        onChange={(text) => setFilter((current) => ({ ...current, text }))}
        value={filter.text}
      />
      {filters}
      <ListSort
        label="Sort"
        onChange={(sort) => setFilter((current) => ({ ...current, sort }))}
        options={[
          { value: "recent", label: "Latest change" },
          { value: "applied", label: "Newest applied" },
          { value: "next", label: "Next up" },
        ]}
        value={filter.sort}
      />
    </ListTools>
  );
}

/**
 * Applications is a locked screen: its list and its details scroll inside
 * their own panes, and the boxes around them (the shell's `main`, the
 * locked content box) are `overflow: hidden` frames that must never move.
 * A frame that is hidden can still be scrolled from script or by the
 * browser revealing something (`scrollIntoView` with `block: "start"`, a
 * find, the assistant pointing at a section): the panes then slid up out
 * of the window and left ~450px of empty page under them, with no
 * scrollbar to bring them back. Any scroll of such a frame is undone as
 * it happens. The panes and the screen's own scroll owner (`overflow:
 * auto`) are untouched.
 *
 * `anchor` is an element in the screen's header, inside every frame.
 */
function useLockedFrameUnscrolled(
  anchor: RefObject<HTMLElement | null>,
): void {
  // Only while Applications is the screen shown: a kept, hidden screen
  // leaves the shared frames to the screen in front.
  useEffectWhileKeptRouteShown(() => {
    const onScroll = (event: Event) => {
      const frame = event.target;
      const node = anchor.current;
      if (!(frame instanceof HTMLElement) || !node) return;
      if (frame.scrollTop === 0 && frame.scrollLeft === 0) return;
      // The frames around the header, and the content box right after it.
      const around = frame !== node && frame.contains(node);
      const content = frame.previousElementSibling?.contains(node) ?? false;
      if (!around && !content) return;
      const style = getComputedStyle(frame);
      const overflowY = style.overflowY || style.overflow;
      if (overflowY !== "hidden" && overflowY !== "clip") return;
      frame.scrollTop = 0;
      frame.scrollLeft = 0;
    };
    // Scroll events do not bubble; the capture phase sees every one.
    document.addEventListener("scroll", onScroll, true);
    return () => document.removeEventListener("scroll", onScroll, true);
  }, [anchor]);
}
