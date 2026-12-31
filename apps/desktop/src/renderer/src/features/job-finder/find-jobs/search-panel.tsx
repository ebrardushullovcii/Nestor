import { memo } from "react";
import { useNavigate } from "react-router-dom";
import { useSourceLeadsDialog } from "../job-sites/source-leads";
import {
  renderSearchButtons,
  useSearchChoices,
  type SearchPanelProps,
} from "./search-choices";
import { SearchNote } from "./search-note";
import { SearchOptions } from "./search-options";
import { renderSearchProgress } from "./search-running-progress";
import { writeStoredSearchSiteSelection } from "./search-site-selection";
import { SearchStatus } from "./search-status";
import { useSteadyScoring } from "./use-steady-scoring";

export const SearchPanel = memo(function SearchPanel(given: SearchPanelProps) {
  const scoring = useSteadyScoring(given.status);
  const props = { ...given, status: scoring.status };
  const navigate = useNavigate();
  const leads = useSourceLeadsDialog();
  const choices = useSearchChoices({ props });
  const { noSites, running, draft, settings, set, setDraftState } = choices;
  return (
    <section
      aria-label="Search"
      className="@container/search min-w-0 shrink-0"
      data-search-running={running || undefined}
    >
      <form
        className="surface-panel-shell relative flex min-w-0 items-center gap-2 rounded-(--radius-panel) border border-(--surface-panel-border) px-2 pt-2 pb-3 @max-[22rem]/search:flex-wrap"
        onSubmit={(event) => {
          event.preventDefault();
          if (!running) {
            writeStoredSearchSiteSelection(draft.sites);
            setDraftState((current) =>
              current.explicit.sites
                ? current
                : {
                    ...current,
                    explicit: { ...current.explicit, sites: true },
                  },
            );
            props.onStart(draft);
          }
        }}
      >
        <SearchNote
          disabled={running}
          value={settings.note}
          onChange={(note) => set("note", note)}
        />
        <SearchOptions
          choices={choices}
          onSiteTotal={props.onSiteTotal}
          onFindMoreSites={props.canFindMoreSites ? leads.open : undefined}
        />
        {renderSearchButtons({ navigate, props, choices })}
        {renderSearchProgress({ props, choices })}
      </form>
      <SearchStatus
        error={props.error}
        noSites={noSites}
        onDismissError={props.onDismissError}
        onRescoreMissingStale={props.onRescoreMissingStale}
        onStopScoring={scoring.release}
        status={props.status}
      />
      {leads.dialog}
    </section>
  );
});
