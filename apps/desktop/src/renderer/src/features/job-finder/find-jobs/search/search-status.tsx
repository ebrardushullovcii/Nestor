import { Check } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { ManageSitesLink } from "./manage-sites-link";
import {
  describeFitProgress,
  describeFitStatusNote,
  describeIdleSearch,
} from "./search-outcome";
import {
  renderFitRecovery,
  renderFitRecoveryMenu,
  renderReadMore,
  searchRecovery,
} from "./search-recovery";
import {
  renderSearchStatusMessage,
  searchStatusError,
  useSearchStatusFocus,
} from "./search-status-message";
import type { SearchStatusProps } from "./search-status-props";
import { SiteResults, useKeepReading } from "./site-results";
import {
  searchStatusPhase,
  useFitStatusActions,
  useSearchDailyActivity,
} from "../fit/use-fit-status-actions";

export function SearchStatus(props: SearchStatusProps) {
  const more = useKeepReading();
  const navigate = useNavigate();
  const daily = useSearchDailyActivity();
  const phase = searchStatusPhase({ props });
  const fit = useFitStatusActions({
    phase,
    onStopScoring: props.onStopScoring,
  });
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
  const { failed } = recovery;
  return (
    <div
      className="@container/search-status flex h-8 min-w-0 items-center gap-2"
      data-search-status
      ref={statusRef}
      tabIndex={-1}
    >
      {props.status.search?.state === "done" &&
      !failed &&
      !error.errorSummary &&
      !phase.fitting &&
      !recovery.hasFitAction &&
      !props.status.progress?.needsYou &&
      !props.status.progress?.partial ? (
        <Check
          aria-hidden="true"
          className="size-4 shrink-0 text-foreground-muted"
        />
      ) : null}
      {renderSearchStatusMessage({
        focus,
        phase,
        recovery,
        error,
        idleSearch,
        activity,
      })}
      {renderFitRecovery({ navigate, props, fit, phase, recovery })}
      {/* Before the buttons that are always here: it takes its room from the
          status text, so they keep their place as scoring starts and ends. */}
      {renderFitRecoveryMenu({ props, fit, phase, recovery })}
      {renderReadMore({ more, props, daily, phase, recovery })}
      {props.status.search !== null ? (
        <SiteResults
          revision={props.status.sourceRevision}
          searchId={props.status.search.id}
          showFailures={failed}
        />
      ) : null}
      {phase.running && !props.noSites ? <ManageSitesLink /> : null}
    </div>
  );
}
