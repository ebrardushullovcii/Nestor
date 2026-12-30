import { cn } from "@renderer/lib/cn";
import { memo } from "react";
import { useNavigate } from "react-router-dom";
import type { SearchPanelProps } from "./search-choices";
import {
  renderSearchButtons,
  renderSearchFields,
  useSearchChoices,
} from "./search-choices";
import { renderSearchProgress } from "./search-running-progress";
import { writeStoredSearchSiteSelection } from "./search-site-selection";
import { SearchStatus } from "./search-status";

export { SearchStatus } from "./search-status";
/**
 * One row of choices before a search - anything specific, which sites, how
 * long each gets, how recent a listing must be - and the button that starts
 * it, then one status line: the last search's outcome, or this search's
 * progress while it runs. How close a fit to show is not a search choice:
 * it only decides which found jobs the list shows (ADR 0041), so it lives
 * with the list's own tools, and a search records it as its pickiness.
 * The card keeps one height from idle to running to done: the choices stay
 * (held while a search runs), Search turns into Stop, the progress replaces
 * the "Last search…" line, and a hairline along the card's bottom edge shows
 * how far it got. "What each site found" opens over the list instead of
 * pushing it down.
 */
export const SearchPanel = memo(function SearchPanel(props: SearchPanelProps) {
  const navigate = useNavigate();
  const choices = useSearchChoices({ props });
  const { noSites, running, draft, setDraftState } = choices;
  return (
    <section
      aria-label="Search"
      className={cn(
        // shrink-0: the page column is a flex column; a card that clips
        // (overflow-hidden) could otherwise be squeezed to a sliver when
        // larger text or zoom leaves the column short of height.
        "@container/search surface-panel-shell relative shrink-0 overflow-hidden rounded-(--radius-panel) border border-(--surface-panel-border) px-3",
        // One row of choices (the status line sits beside the tabs): an even
        // 6px around it, so the list below gets the height back.
        props.statusApart ? "py-1.5" : "pt-3 pb-2",
      )}
      data-search-running={running || undefined}
    >
      {/* One wrapping row set. Wide: the choices and Search, then the
          status line under them. Narrow (1024 beside the docked assistant):
          the note, sites and depth, then Posted, the status line and Search,
          so the card is two rows, not three. */}
      <form
        className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1"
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
        {renderSearchFields({ props, choices })}
        {renderSearchButtons({ navigate, props, choices })}
        {props.statusApart ? null : (
          <>
            <div
              aria-hidden="true"
              className="order-4 h-0 basis-full @4xl/search:order-5"
            />
            {/* Its own row at every width: beside Posted and Search in a
                narrow card (1024 beside the docked assistant) it had no
                room left and no line fitted, so the last search vanished. */}
            <SearchStatus
              className="order-8 min-w-0 basis-full @4xl/search:order-6"
              error={props.error}
              noSites={noSites}
              onDismissError={props.onDismissError}
              onRescoreMissingStale={props.onRescoreMissingStale}
              status={props.status}
            />
          </>
        )}
      </form>
      {renderSearchProgress({ props, choices })}
    </section>
  );
});
