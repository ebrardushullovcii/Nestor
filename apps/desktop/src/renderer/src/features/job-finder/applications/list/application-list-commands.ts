import { type Dispatch, type SetStateAction, useCallback } from "react";
import { type TrackerView } from "@nestor/contracts";

import type { useToast } from "@renderer/components/ui/toast";
import { plural } from "../../lists";
import type { useTrackerChangeToast } from "../../application-detail/application-detail";
import { describeError } from "../../application-detail/use-application";
import { savedFileToast } from "../../shared/notices/saved-file-toast";
import type { FilterState } from "./application-list-filter";
import type { Prefs } from "./application-view-preferences";

export function applicationExport({
  query,
  showToast,
}: {
  query: FilterState;
  showToast: ReturnType<typeof useToast>["showToast"];
}) {
  const exportCsv = async () => {
    try {
      const result = await window.nestor.tracker.exportCsv(query);
      showToast(
        result.outputPath
          ? savedFileToast(
              `Exported ${plural(result.rows, "application")}`,
              result.outputPath,
              showToast,
            )
          : { title: "Export cancelled. Nothing was saved." },
      );
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
    }
  };

  return { exportCsv };
}

export function applicationSavedViews({
  query,
  showChange,
  setNaming,
  loadSide,
  showToast,
  prefs,
  setPrefs,
  setFilter,
}: {
  query: FilterState;
  showChange: ReturnType<typeof useTrackerChangeToast>;
  setNaming: (name: string | null) => void;
  loadSide: () => void;
  showToast: ReturnType<typeof useToast>["showToast"];
  prefs: Prefs;
  setPrefs: Dispatch<SetStateAction<Prefs>>;
  setFilter: Dispatch<SetStateAction<FilterState>>;
}) {
  const saveView = async (name: string) => {
    const { sort, ...filter } = query;
    try {
      const result = await window.nestor.tracker.run("save_view", {
        name,
        filter,
        sort,
      });
      showChange(`Saved the view ${name}`, result);
      setNaming(null);
      loadSide();
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
    }
  };

  const applyView = (view: TrackerView) => {
    if (view.filter.archived && prefs.layout === "board") {
      setPrefs((current) => ({ ...current, layout: "list" }));
    }
    setFilter({ ...view.filter, sort: view.sort });
  };

  return { applyView, saveView };
}

export function useCompanyFilter({
  setFilter,
}: {
  setFilter: Dispatch<SetStateAction<FilterState>>;
}) {
  const handleFilterCompany = useCallback((company: string) => {
    const trimmed = company.trim();
    if (!trimmed) return;
    setFilter((f) => ({ ...f, company: trimmed }));
  }, []);

  return { handleFilterCompany };
}
