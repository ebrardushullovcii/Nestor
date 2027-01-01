import {
  type JobSearchSettings,
  type JobSearchStatus,
  type JobSiteSelection,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { CircleStop, Plus, Search } from "lucide-react";
import { useEffect, useState } from "react";
import type { useNavigate } from "react-router-dom";
import { JOB_FINDER_ROUTE_PATHS } from "../../shared/navigation/job-finder-route-hrefs";
import {
  adoptSearchSettings,
  createInitialSearchDraft,
  type SearchDraftState,
  readStoredSearchSiteSelection,
  writeStoredSearchSiteSelection,
} from "./search-site-selection";

export interface SearchPanelProps {
  status: JobSearchStatus;
  starting: boolean;
  error: string | null;
  onDismissError?: (() => void) | undefined;
  onStart: (settings: JobSearchSettings) => void;
  onRetry?: (() => void) | undefined;
  onStop: () => void;
  /** Stop scoring was pressed. */
  onStopScoring?: (() => void) | undefined;
  onRescoreMissingStale?: (() => void) | undefined;
  /** Turned-on sites, once known; 0 makes "Add a job site" the way on. */
  siteTotal?: number | null;
  onSiteTotal?: (total: number) => void;
  canFindMoreSites: boolean;
}
export function useSearchChoices(input: { props: SearchPanelProps }) {
  const { props } = input;
  const noSites = props.siteTotal === 0;
  const search = props.status.search;
  const last = search?.settings ?? null;
  const running = search?.state === "running";
  const [{ draft, adopted }, setDraftState] = useState<SearchDraftState>(() =>
    createInitialSearchDraft(search, readStoredSearchSiteSelection()),
  );
  useEffect(() => {
    // The last search's choices arrive after the first paint.
    if (!adopted && search) {
      setDraftState((current) => adoptSearchSettings(current, search));
    }
  }, [adopted, search]);
  const set = <K extends "note" | "depth" | "postedWithin">(
    key: K,
    value: JobSearchSettings[K],
  ) => {
    if (running) return;
    setDraftState((current) => ({
      ...current,
      draft: { ...current.draft, [key]: value },
      explicit:
        key === "depth" || key === "postedWithin"
          ? { ...current.explicit, [key]: true }
          : current.explicit,
    }));
  };
  const setSites = (value: JobSiteSelection) => {
    if (running) return;
    writeStoredSearchSiteSelection(value);
    setDraftState((current) => ({
      ...current,
      draft: { ...current.draft, sites: value },
      explicit: { ...current.explicit, sites: true },
    }));
  };

  // A search launched from an Assistant card can have a different site
  // selection. Show what is running without replacing the person's draft.
  const settings = running && last ? last : draft;
  return {
    noSites,
    running,
    draft,
    setDraftState,
    set,
    setSites,
    settings,
  };
}
export function renderSearchButtons(input: {
  navigate: ReturnType<typeof useNavigate>;
  props: SearchPanelProps;
  choices: ReturnType<typeof useSearchChoices>;
}) {
  const { navigate, props } = input;
  const { noSites, running, settings } = input.choices;
  return running ? (
    <div className="flex shrink-0 gap-2">
      {props.onRetry ? (
        <Button
          onClick={props.onRetry}
          pending={props.starting}
          size="toolbar"
          type="button"
        >
          Try again
        </Button>
      ) : null}
      <Button
        className="min-w-32 shrink-0"
        onClick={props.onStop}
        size="toolbar"
        title="Stop this search. Jobs found so far stay."
        type="button"
        variant="soft"
      >
        <CircleStop aria-hidden="true" />
        Stop search
      </Button>
    </div>
  ) : noSites ? (
    // A search reads the sites turned on in Profile; with none, the
    // way on is adding one, not a Search that cannot work.
    <Button
      className="shrink-0"
      onClick={() => void navigate(JOB_FINDER_ROUTE_PATHS.profileSources)}
      size="toolbar"
      type="button"
    >
      <Plus aria-hidden="true" />
      Add a job site
    </Button>
  ) : (
    <Button
      className="min-w-32 shrink-0"
      disabled={"ids" in settings.sites && settings.sites.ids.length === 0}
      pending={props.starting}
      size="toolbar"
      type="submit"
    >
      <Search aria-hidden="true" />
      Search
    </Button>
  );
}
