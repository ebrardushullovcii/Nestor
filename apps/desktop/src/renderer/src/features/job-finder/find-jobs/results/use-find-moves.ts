import { type TriageStage } from "@nestor/contracts";
import { useCallback, useMemo } from "react";
import {
  NO_SELECTION,
  isSelecting,
  isStackedLayout,
  plural,
  prepareListRowTransition,
  stepSelectAll,
  toSelectionInput,
  toggleSelection,
  useListKeys,
} from "../../lists";
import { openUrlInJobFinderBrowser } from "../../shared/navigation/open-outside-links";
import { FIND_JOBS_FILTER_SELECTOR } from "./find-jobs-list";
import { TRIAGE_ACTIONS, type TriageAction } from "../fit/triage-actions";
import type { useAssistantFindContext } from "../use-find-assistant";
import { describeFindError } from "../use-find-assistant";
import type { useFindPreferences, useSourceView } from "./use-find-preferences";
import type { useFindResults } from "./use-find-results";
import type { useFindRoute } from "../use-find-route";
import type { useFindSelection } from "./use-find-selection";

/** Recent moves for Undo, kept across the same remount. */
const rememberedMoves: { current: { moveId: number; label: string }[] } = {
  current: [],
};
export function useFindMoves(input: {
  route: ReturnType<typeof useFindRoute>;
  scope: ReturnType<typeof useSourceView>;
  selection: ReturnType<typeof useFindSelection>;
  currentView: ReturnType<typeof useAssistantFindContext>;
}) {
  const { showToast } = input.route;
  const { setText } = input.scope;
  const { setSelection, setActiveId } = input.selection;
  const { latest } = input.currentView;

  const undoStack = rememberedMoves;
  const undo = useCallback(
    async (entry?: { moveId: number; label: string }) => {
      const target = entry ?? undoStack.current.pop();
      if (!target) {
        showToast({ id: "find-jobs-undo", title: "Nothing to undo" });
        return;
      }
      undoStack.current = undoStack.current.filter(
        (item) => item.moveId !== target.moveId,
      );
      try {
        const result = await window.nestor.jobs.run("undo_move", {
          moveId: target.moveId,
        });
        showToast({
          id: "find-jobs-move",
          title:
            result.moved > 0
              ? `Put ${plural(result.moved, "job")} back`
              : "Those jobs had already moved",
          ...(result.moved > 0 ? { tone: "success" as const } : {}),
        });
      } catch (error) {
        showToast({ title: describeFindError(error), tone: "warning" });
      }
      void latest.current.list.refresh();
    },
    [showToast],
  );

  const move = useCallback(
    async (action: TriageAction, onlyActive = false) => {
      const { list, selection, activeId, filter } = latest.current;
      const ticked = onlyActive ? null : toSelectionInput(selection, filter);
      const input = ticked ?? (activeId !== null ? { ids: [activeId] } : null);
      if (!input) return;
      const moved =
        "filter" in input
          ? (id: number) => !(input.except ?? []).includes(id)
          : (id: number) => input.ids.includes(id);
      // The next job to open is the first one after the last that leaves.
      const rows = list.rows;
      const lastIndex = rows.reduce(
        (found, row, index) => (moved(row.id) ? index : found),
        -1,
      );
      const next =
        rows.slice(lastIndex + 1).find((row) => !moved(row.id)) ??
        [...rows].reverse().find((row) => !moved(row.id));
      prepareListRowTransition(next?.id ?? null, { skipScroll: true });
      list.removeRows(moved);
      setActiveId(next?.id ?? null);
      if (ticked) setSelection(NO_SELECTION);
      // A move that empties a filtered list takes the filter away too, so
      // the person is not left on "No jobs match" with jobs still waiting.
      if (
        (latest.current.filter.text ?? "").trim() !== "" &&
        !list.rows.some((row) => !moved(row.id)) &&
        list.nextCursor === null
      )
        setText("");
      try {
        const result = await window.nestor.jobs.run("move_jobs", {
          selection: input,
          to: action.to,
        });
        if (result.moveId === null) {
          void list.refresh();
          return;
        }
        const entry = {
          moveId: result.moveId,
          label: `${action.done} ${plural(result.moved, "job")}`,
        };
        undoStack.current = [...undoStack.current.slice(-19), entry];
        showToast({
          id: "find-jobs-move",
          title: entry.label,
          tone: "success",
          action: { label: "Undo", onClick: () => void undo(entry) },
        });
      } catch (error) {
        showToast({ title: describeFindError(error), tone: "warning" });
        void list.refresh();
      }
    },
    [showToast, undo, setText],
  );
  return { undo, move };
}

export function useFindKeys(input: {
  selection: ReturnType<typeof useFindSelection>;
  results: ReturnType<typeof useFindResults>;
  currentView: ReturnType<typeof useAssistantFindContext>;
  moves: ReturnType<typeof useFindMoves>;
  actions: readonly TriageAction[];
}) {
  const { setSelection, activeId, setActiveId, setOpenFirst, setSheetOpen } =
    input.selection;
  const { list } = input.results;
  const { latest } = input.currentView;
  const { undo, move } = input.moves;
  const { actions } = input;
  const activate = useCallback((id: number) => {
    // A row picked while the next filter's rows load stays open.
    setOpenFirst(false);
    setActiveId(id);
    // Only a stacked layout covers the list with the details, and a press in
    // select mode ticks rows instead.
    if (!isSelecting(latest.current.selection) && isStackedLayout())
      setSheetOpen(true);
  }, []);
  const toggle = useCallback((id: number, shiftKey: boolean) => {
    setSelection((current) =>
      toggleSelection(current, id, shiftKey, latest.current.list.rows),
    );
  }, []);

  const listKeyActions = useMemo(
    () =>
      Object.fromEntries(
        actions.map((action) => [action.key, () => void move(action)]),
      ),
    [actions, move],
  );
  useListKeys({
    rows: list.rows,
    activeId,
    setActiveId,
    toggle,
    selectAll: () =>
      setSelection((current) =>
        stepSelectAll(
          current,
          latest.current.list.rows,
          latest.current.list.nextCursor === null &&
            !latest.current.list.totalCapped &&
            latest.current.list.rows.length >= latest.current.list.total,
        ),
      ),
    clearSelection: () => setSelection(NO_SELECTION),
    undo: () => void undo(),
    open: (id) =>
      void window.nestor.jobs.run("get_job", { id }).then((job) => {
        if (job) openUrlInJobFinderBrowser(job.url);
      }),
    actions: listKeyActions,
    loadMore: () => void list.loadMore(),
    filterSelector: FIND_JOBS_FILTER_SELECTOR,
  });
  return { activate, toggle };
}

export function useFindDetailActions(input: {
  route: ReturnType<typeof useFindRoute>;
  preferences: ReturnType<typeof useFindPreferences>;
  currentView: ReturnType<typeof useAssistantFindContext>;
  moves: ReturnType<typeof useFindMoves>;
}) {
  const { showToast } = input.route;
  const { previewSelected, companyFilter, setCompanyFilter } =
    input.preferences;
  const { latest } = input.currentView;
  const { undo, move } = input.moves;

  const undoStack = rememberedMoves;
  const handleHideCompany = useCallback(
    async (company: string) => {
      const trimmed = company.trim();
      if (!trimmed) return;
      const currentFilter = latest.current.filter;
      try {
        const result = await window.nestor.jobs.run("move_jobs", {
          selection: {
            filter: { ...currentFilter, stage: "found", company: trimmed },
          },
          to: "hidden",
        });
        if (result.moveId === null || result.moved === 0) {
          void latest.current.list.refresh();
          return;
        }
        const entry = {
          moveId: result.moveId,
          label: `Hid ${plural(result.moved, "job")} from ${trimmed}`,
        };
        undoStack.current = [...undoStack.current.slice(-19), entry];
        showToast({
          id: "find-jobs-move",
          title: entry.label,
          tone: "success",
          action: { label: "Undo", onClick: () => void undo(entry) },
        });
        if (companyFilter?.toLowerCase() === trimmed.toLowerCase()) {
          setCompanyFilter(null);
        }
        void latest.current.list.refresh();
      } catch (error) {
        showToast({ title: describeFindError(error), tone: "warning" });
      }
    },
    [companyFilter, showToast, undo, undoStack],
  );
  const handleDetailRescore = useCallback((id: number) => {
    previewSelected.current?.({ ids: [id] });
  }, []);
  const handleDetailMove = useCallback(
    (to: TriageStage) => {
      const action = TRIAGE_ACTIONS[latest.current.stage].find(
        (item) => item.to === to,
      );
      if (action) void move(action, true);
    },
    [move],
  );
  return { handleHideCompany, handleDetailRescore, handleDetailMove };
}
