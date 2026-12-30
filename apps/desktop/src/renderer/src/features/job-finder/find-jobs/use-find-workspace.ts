import { TRIAGE_ACTIONS } from "./triage-actions";
import { useAutoOpenedJob, useTrackMissingJob } from "./use-find-active-job";
import {
  useAssistantFindContext,
  useAssistantFindView,
  useLinkedFindJob,
} from "./use-find-assistant";
import { useFindContinuity } from "./use-find-continuity";
import { useFindKeys, useFindMoves } from "./use-find-moves";
import {
  useFindFloor,
  useFindPreferences,
  useSourceView,
} from "./use-find-preferences";
import { useFindResults, usePrefetchAdjacentJobs } from "./use-find-results";
import type { useFindRoute } from "./use-find-route";
import { useFindScreenWidth } from "./use-find-screen-width";
import {
  useFindSearch,
  useFindSearchError,
  useSearchStartControls,
} from "./use-find-search";
import { useFindSelection, useSelectionScope } from "./use-find-selection";
import { useFindViewport } from "./use-find-viewport";
import { usePrioritizedFit } from "./use-prioritized-fit";

export function useFindWorkspace(route: ReturnType<typeof useFindRoute>) {
  const preferences = useFindPreferences();
  const scope = useSourceView({ route, preferences });
  const fit = useFindFloor({ route, scope });
  const selection = useFindSelection({ route, scope });
  const searchControls = useSearchStartControls();
  const width = useFindScreenWidth();
  const searchError = useFindSearchError();
  const results = useFindResults({ route, preferences, scope, fit, selection });
  const viewport = useFindViewport({ scope });
  const openJob = useAutoOpenedJob({
    scope,
    selection,
    width,
    results,
    viewport,
  });
  const prioritizedFit = usePrioritizedFit({
    scope,
    selection,
    results,
    viewport,
    openJob,
  });
  useSelectionScope({ preferences, scope, fit, selection });
  useTrackMissingJob({ scope, selection, results, viewport });
  usePrefetchAdjacentJobs({ selection, results, viewport });
  useAssistantFindView({ route, preferences, scope, fit, selection });
  useLinkedFindJob({ route, preferences, fit, selection, viewport });
  useFindContinuity({
    route,
    preferences,
    scope,
    fit,
    selection,
    width,
    results,
  });
  return {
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
  };
}

export function useFindCommands(
  route: ReturnType<typeof useFindRoute>,
  workspace: ReturnType<typeof useFindWorkspace>,
) {
  const {
    preferences,
    scope,
    fit,
    selection,
    searchControls,
    searchError,
    results,
  } = workspace;
  const actions = TRIAGE_ACTIONS[scope.stage];
  const currentView = useAssistantFindContext({ scope, selection, results });
  const moves = useFindMoves({ route, scope, selection, currentView });
  const search = useFindSearch({
    route,
    preferences,
    scope,
    fit,
    searchControls,
    searchError,
  });
  const keys = useFindKeys({ selection, results, currentView, moves, actions });
  return { currentView, moves, search, keys, actions };
}
