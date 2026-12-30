import { useEffect, useState } from "react";
import { NO_FILTER, type FilterState } from "./application-list-filter";
export type Layout = "list" | "board";

export type Density = "compact" | "comfortable";

export type Column = "status" | "since" | "applied" | "next" | "tags";

export const COLUMN_LABEL: Record<Column, string> = {
  status: "Status",
  since: "Since",
  applied: "Applied",
  next: "Next",
  tags: "Tags",
};

export const ALL_COLUMNS = Object.keys(COLUMN_LABEL) as Column[];

const PREFS_KEY = "nestor.applications.view";

export const FILTER_ID = "applications-filter";

export interface Prefs {
  layout: Layout;
  density: Density;
  columns: Column[];
}

function readPrefs(): Prefs {
  const fallback: Prefs = {
    layout: "list",
    density: "compact",
    columns: ALL_COLUMNS,
  };
  try {
    const saved = JSON.parse(
      window.localStorage.getItem(PREFS_KEY) ?? "null",
    ) as Partial<Prefs> | null;
    return { ...fallback, ...saved };
  } catch {
    return fallback;
  }
}

export function useApplicationsView() {
  const [prefs, setPrefs] = useState<Prefs>(readPrefs);
  const [filter, setFilter] = useState<FilterState>(NO_FILTER);
  return { prefs, setPrefs, filter, setFilter };
}

export function useSaveApplicationsPreferences(prefs: Prefs) {
  useEffect(() => {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  }, [prefs]);
}
