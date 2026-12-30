import { NeedsListProgress } from "../progress/needs-list-progress";
import { NeedsEmployerFilters } from "./needs-employer-filters";
import { NeedsListHeader } from "./needs-list-header";
import { NeedsListNotices } from "./needs-list-notices";
import type { NeedsViewProps } from "../needs-view-props";
import { NeedsWalkNotice } from "../workbench/needs-walk-notice";
import type { useTriage } from "../workbench/use-triage";

import type { NeedsListModel } from "./use-needs-list-model";
export function NeedsListTop({
  model,
  props,
}: {
  model: NeedsListModel;
  props: NeedsViewProps & { workbench: ReturnType<typeof useTriage> };
}) {
  const {
    filters,
    focus,
    selection,
    opening,
    presentation,
    applications,
    heading,
    alerts,
    actions,
    tasks,
    employers,
    walkState,
  } = model;
  const { tab, text, kind, employer } = filters;
  const { editing, activeId, selection: picked } = focus;
  const { readyRow } = applications;
  const { visibleSelection } = selection;
  const { sheet } = opening;
  const { uncertainCount, showingSheet } = presentation;
  return (
    <div
      className="grid gap-2 pb-3"
      data-needs-editing={editing ? "true" : "false"}
      data-needs-employer={employer || undefined}
      data-needs-list-state={JSON.stringify({
        tab,
        text,
        kind,
        focusId: readyRow ? undefined : (activeId ?? undefined),
        selectedIds: [...visibleSelection.ids],
        all: picked.all,
      })}
    >
      <NeedsListHeader
        {...filters}
        {...focus}
        {...heading}
        sheet={sheet}
        progress={
          <NeedsListProgress
            followUp={props.followUp}
            applications={applications}
            alerts={alerts}
          />
        }
        props={props}
      />
      <NeedsListNotices
        {...applications}
        {...alerts}
        {...actions}
        tab={tab}
        navigateTo={focus.navigateTo}
        uncertainCount={uncertainCount}
        showingSheet={showingSheet}
        searchParams={filters.searchParams}
        list={tasks.list}
      />
      <NeedsEmployerFilters
        {...filters}
        {...employers}
        showingSheet={showingSheet}
      />
      <NeedsWalkNotice
        {...walkState}
        resolvedSelection={selection.resolvedSelection}
      />
    </div>
  );
}
