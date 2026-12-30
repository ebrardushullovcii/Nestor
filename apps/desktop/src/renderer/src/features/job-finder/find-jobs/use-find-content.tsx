import { useFindEmptyState } from "./find-empty-state";
import { useFindHeader, useFindTabs } from "./find-header";
import { useFindBulkActions, useFindToolbar } from "./find-list-actions";
import {
  renderFindDetail,
  renderFindList,
  useFindLayout,
} from "./find-results-layout";
import { useDisplayedFindSummary, useFindSummary } from "./find-summary";
import { useFindDetailPosition } from "./use-find-detail-position";
import { useFindDetailActions } from "./use-find-moves";
import type { useFindRoute } from "./use-find-route";
import { useFindRows, useFindScoreOverrides } from "./use-find-rows";
import { useFindTopActions } from "./use-find-top-actions";
import type { useFindCommands, useFindWorkspace } from "./use-find-workspace";

export function useFindContent(
  route: ReturnType<typeof useFindRoute>,
  workspace: ReturnType<typeof useFindWorkspace>,
  commands: ReturnType<typeof useFindCommands>,
) {
  const {
    preferences,
    scope,
    fit,
    selection,
    searchControls,
    width,
    searchError,
    results,
    viewport,
    prioritizedFit,
  } = workspace;
  const { currentView, moves, search, keys, actions } = commands;
  const emptyState = useFindEmptyState({
    route,
    preferences,
    scope,
    fit,
    searchControls,
    results,
    search,
  });
  const summary = useFindSummary({
    route,
    preferences,
    scope,
    fit,
    results,
    emptyState,
  });
  const displayedSummary = useDisplayedFindSummary({
    fit,
    selection,
    results,
    emptyState,
    summary,
  });
  const topActions = useFindTopActions({
    route,
    preferences,
    scope,
    selection,
    search,
  });
  const detailPosition = useFindDetailPosition({
    route,
    selection,
    results,
    viewport,
  });
  const scores = useFindScoreOverrides();
  const detailActions = useFindDetailActions({
    route,
    preferences,
    currentView,
    moves,
  });
  const rows = useFindRows({ currentView, keys, scores });
  const header = useFindHeader({
    route,
    preferences,
    scope,
    searchControls,
    width,
    searchError,
    results,
    search,
    emptyState,
    topActions,
  });
  const tabs = useFindTabs({
    route,
    scope,
    searchControls,
    width,
    searchError,
    results,
    search,
    emptyState,
    topActions,
  });
  const layout = useFindLayout({ scope, fit, selection, results });
  const bulk = useFindBulkActions({
    preferences,
    scope,
    results,
    currentView,
    moves,
    displayedSummary,
    actions,
  });
  const toolbar = useFindToolbar({
    route,
    preferences,
    scope,
    fit,
    selection,
    results,
    emptyState,
    displayedSummary,
  });
  const detail = renderFindDetail({
    preferences,
    scope,
    selection,
    results,
    emptyState,
    displayedSummary,
    detailPosition,
    scores,
    detailActions,
    layout,
    actions,
  });
  const list = renderFindList({
    scope,
    selection,
    results,
    viewport,
    prioritizedFit,
    emptyState,
    displayedSummary,
    detailPosition,
    rows,
    bulk,
    toolbar,
  });
  return {
    header,
    tabs,
    detail,
    list,
    layout,
    noJobsYet: emptyState.noJobsYet,
  };
}
