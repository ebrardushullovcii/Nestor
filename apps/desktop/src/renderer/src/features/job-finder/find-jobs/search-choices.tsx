import {
  type JobSearchSettings,
  type JobSearchStatus,
  type JobSiteSelection,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import {
  SegmentedControl,
  type SegmentedControlOption,
} from "@renderer/components/ui/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@renderer/components/ui/select";
import { cn } from "@renderer/lib/cn";
import { CircleStop, Plus, Search } from "lucide-react";
import { useEffect, useState } from "react";
import type { useNavigate } from "react-router-dom";
import { JOB_FINDER_ROUTE_PATHS } from "../shared/job-finder-route-hrefs";
import {
  adoptSearchSettings,
  createInitialSearchDraft,
  type SearchDraftState,
  readStoredSearchSiteSelection,
  writeStoredSearchSiteSelection,
} from "./search-site-selection";
import { SitePicker } from "./site-picker";

export interface SearchPanelProps {
  status: JobSearchStatus;
  starting: boolean;
  error: string | null;
  onDismissError?: (() => void) | undefined;
  onStart: (settings: JobSearchSettings) => void;
  onRetry?: (() => void) | undefined;
  onStop: () => void;
  onRescoreMissingStale?: (() => void) | undefined;
  /** Turned-on sites, once known; 0 makes "Add a job site" the way on. */
  siteTotal?: number | null;
  onSiteTotal?: (total: number) => void;
  /**
   * The status line stands elsewhere (beside the list's tabs, where a wide
   * screen has room), so the card is one row of choices.
   */
  statusApart?: boolean;
}
const DEPTH: readonly SegmentedControlOption<JobSearchSettings["depth"]>[] = [
  {
    value: "quick",
    label: "Quick",
    title:
      "Reads the newest listings first. Use Continue reading to check the rest later.",
  },
  {
    value: "thorough",
    label: "Thorough",
    title: "Reads all available listings on each site. This can take longer.",
  },
];
const POSTED: readonly SegmentedControlOption<
  JobSearchSettings["postedWithin"]
>[] = [
  {
    value: "week",
    label: "Week",
    title:
      "Search the past 7 days on dated boards. Employer feeds can still include older active openings.",
  },
  {
    value: "month",
    label: "Month",
    title:
      "Search the past 30 days on dated boards. Employer feeds can still include older active openings.",
  },
  {
    value: "any",
    label: "Any time",
    title: "Search without a posting date preference.",
  },
];

function Choice(props: {
  label: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("flex shrink-0 items-center gap-2", props.className)}>
      <span className="text-(length:--text-small) text-foreground-muted">
        {props.label}
      </span>
      {props.children}
    </div>
  );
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

  const standaloneFitting = !running && props.status.fitRunning === true;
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
    standaloneFitting,
    settings,
  };
}
export function renderSearchFields(input: {
  props: SearchPanelProps;
  choices: ReturnType<typeof useSearchChoices>;
}) {
  const { props } = input;
  const { running, set, setSites, settings } = input.choices;
  return (
    <fieldset className="contents" disabled={running}>
      <Input
        aria-label="Anything specific for this search (optional)"
        className="order-1 min-w-40 flex-1"
        maxLength={500}
        onChange={(event) => set("note", event.target.value)}
        // Short enough to read whole at the card's narrowest (beside
        // the docked assistant); the field's label says it's optional.
        placeholder="Anything specific?"
        size="toolbar"
        value={settings.note}
      />
      <div className="order-2 shrink-0">
        <SitePicker
          onChange={setSites}
          {...(props.onSiteTotal ? { onEnabledTotal: props.onSiteTotal } : {})}
          value={settings.sites}
        />
      </div>
      <SegmentedControl
        className="order-3 shrink-0"
        label="How to search"
        onValueChange={(value) => set("depth", value)}
        options={DEPTH}
        value={settings.depth}
      />
      {/* Wide, the three dates are one segmented choice. In a narrow
              card they fold into one compact menu that opens the second
              row. */}
      <div className="hidden @4xl/search:contents">
        <Choice className="order-3" label="Posted">
          <SegmentedControl
            label="What to keep by posting date"
            onValueChange={(value) => set("postedWithin", value)}
            options={POSTED}
            value={settings.postedWithin}
          />
        </Choice>
      </div>
      <div className="contents @4xl/search:hidden">
        <Select
          disabled={running}
          onValueChange={(value) =>
            set("postedWithin", value as JobSearchSettings["postedWithin"])
          }
          value={settings.postedWithin}
        >
          <SelectTrigger
            aria-label="Posted: what to keep by posting date"
            className="order-5 w-auto shrink-0"
            size="toolbar"
          >
            <span className="text-foreground-muted">Posted</span>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {POSTED.map((option) => (
              <SelectItem
                key={option.value}
                value={option.value}
                title={option.title}
              >
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </fieldset>
  );
}
export function renderSearchButtons(input: {
  navigate: ReturnType<typeof useNavigate>;
  props: SearchPanelProps;
  choices: ReturnType<typeof useSearchChoices>;
}) {
  const { navigate, props } = input;
  const { noSites, running, settings } = input.choices;
  return running ? (
    <div className="order-7 ml-auto flex flex-wrap gap-2 @4xl/search:order-4">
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
        className="min-w-32"
        onClick={props.onStop}
        size="toolbar"
        title="Stop this search. Jobs found so far stay."
        type="button"
        variant="outline"
      >
        <CircleStop aria-hidden="true" />
        Stop search
      </Button>
    </div>
  ) : noSites ? (
    // A search reads the sites turned on in Profile; with none, the
    // way on is adding one, not a Search that cannot work.
    <Button
      className="order-7 ml-auto @4xl/search:order-4"
      onClick={() => void navigate(JOB_FINDER_ROUTE_PATHS.profileSources)}
      size="toolbar"
      type="button"
    >
      <Plus aria-hidden="true" />
      Add a job site
    </Button>
  ) : (
    <Button
      className="order-7 ml-auto min-w-32 @4xl/search:order-4"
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
