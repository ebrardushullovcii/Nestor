import {
  JobSearchSettingsSchema,
  JobSiteSelectionSchema,
  type JobSearchSettings,
  type JobSearchStatus,
  type JobSiteSelection,
} from "@nestor/contracts";

/**
 * The person's chosen Find jobs site selection, kept across remounts and
 * reloads without rewriting search history or changing Profile's enabled sites.
 */
export const SEARCH_SITE_SELECTION_STORAGE_KEY =
  "nestor.find-jobs.site-selection.v1";

export type SiteSelectionStorage = Pick<Storage, "getItem" | "setItem">;

const DEFAULT_SEARCH_SETTINGS = JobSearchSettingsSchema.parse({});

export interface SearchDraftState {
  draft: JobSearchSettings;
  adopted: boolean;
  explicit: {
    sites: boolean;
    depth: boolean;
    postedWithin: boolean;
  };
}

function defaultStorage(): SiteSelectionStorage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function readStoredSearchSiteSelection(
  storage: SiteSelectionStorage | null = defaultStorage(),
): JobSiteSelection | null {
  try {
    const raw = storage?.getItem(SEARCH_SITE_SELECTION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JobSiteSelectionSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function writeStoredSearchSiteSelection(
  selection: JobSiteSelection,
  storage: SiteSelectionStorage | null = defaultStorage(),
): boolean {
  const parsed = JobSiteSelectionSchema.safeParse(selection);
  if (!parsed.success) return false;
  try {
    if (!storage) return false;
    storage.setItem(
      SEARCH_SITE_SELECTION_STORAGE_KEY,
      JSON.stringify(parsed.data),
    );
    return true;
  } catch {
    // Search still works when renderer preferences storage is unavailable.
    return false;
  }
}

export function createInitialSearchDraft(
  search: JobSearchStatus["search"],
  storedSites: JobSiteSelection | null,
): SearchDraftState {
  const base: SearchDraftState = {
    draft: {
      ...DEFAULT_SEARCH_SETTINGS,
      ...(storedSites ? { sites: storedSites } : {}),
    },
    adopted: false,
    explicit: {
      sites: storedSites !== null,
      depth: false,
      postedWithin: false,
    },
  };
  return search ? adoptSearchSettings(base, search) : base;
}

export function adoptSearchSettings(
  current: SearchDraftState,
  search: NonNullable<JobSearchStatus["search"]>,
): SearchDraftState {
  if (current.adopted) return current;
  const last = search.settings;
  // A search already running on arrival (such as an Assistant card search or
  // one-site retry) shows in the disabled controls without overwriting draft.sites.
  const adoptSites = !current.explicit.sites && search.state !== "running";
  return {
    ...current,
    adopted: true,
    draft: {
      ...current.draft,
      depth: current.explicit.depth ? current.draft.depth : last.depth,
      postedWithin: current.explicit.postedWithin
        ? current.draft.postedWithin
        : last.postedWithin,
      picky: last.picky,
      sites: adoptSites ? last.sites : current.draft.sites,
      note: current.draft.note,
    },
  };
}
