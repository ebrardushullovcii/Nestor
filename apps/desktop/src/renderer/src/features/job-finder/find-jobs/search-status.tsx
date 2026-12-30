import { cn } from "@renderer/lib/cn";
import { useNavigate } from "react-router-dom";
import {
  describeFitProgress,
  describeFitStatusNote,
  describeIdleSearch,
} from "./search-outcome";
import {
  renderFitRecovery,
  renderReadMore,
  searchRecovery,
} from "./search-recovery";
import {
  renderSearchStatusMessage,
  searchStatusError,
  useSearchStatusFocus,
} from "./search-status-message";
import type { SearchStatusProps } from "./search-status-props";
import { ManageSitesLink } from "./site-picker";
import { SiteResults, useKeepReading } from "./site-results";
import {
  searchStatusPhase,
  useFitStatusActions,
  useSearchDailyActivity,
} from "./use-fit-status-actions";

export function SearchStatus(props: SearchStatusProps) {
  const more = useKeepReading();
  const navigate = useNavigate();
  const daily = useSearchDailyActivity();
  const phase = searchStatusPhase({ props });
  const fit = useFitStatusActions({ phase });
  const recovery = searchRecovery({ props, phase });
  const error = searchStatusError({ more, props, fit, phase, recovery });
  const note = describeFitStatusNote({ phase });
  const idleSearch = describeIdleSearch({ props, phase, recovery, note });
  const activity = describeFitProgress({ props, phase });
  const focus = useSearchStatusFocus({
    more,
    props,
    fit,
    recovery,
    error,
    idleSearch,
  });
  const { statusRef } = focus;
  const { crowded, failed } = recovery;
  return (
    <div
      className={cn(
        // With nothing to say and no action (no sites yet: the card's Add a
        // job site and the list say it), the row folds away instead of
        // leaving a blank band under the card's choices.
        "@container/search-status flex min-h-8 min-w-0 flex-wrap items-center gap-2 [&:has(>[data-status-spacer]:only-child)]:hidden",
        props.className,
      )}
      data-search-status
      ref={statusRef}
      tabIndex={-1}
    >
      {renderSearchStatusMessage({
        focus,
        phase,
        recovery,
        error,
        idleSearch,
        activity,
      })}
      {renderFitRecovery({ navigate, props, fit, phase, recovery })}
      {renderReadMore({ more, props, daily, phase, recovery })}
      {props.status.search !== null ? (
        <SiteResults
          compact={crowded}
          revision={props.status.sourceRevision}
          searchId={props.status.search.id}
          showFailures={failed}
        />
      ) : null}
      {/* Always keep Manage sites visible so failed-site recovery stays one
          click away at 1280×720 as well as 1050×760 and 1440px (D3, C4). */}
      {!props.noSites ? <ManageSitesLink /> : null}
    </div>
  );
}
