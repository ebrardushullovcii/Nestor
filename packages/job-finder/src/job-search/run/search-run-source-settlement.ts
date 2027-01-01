import { type JobSearchRecord } from "@nestor/contracts";
import type { ActiveSearch } from "./search-run-state";
import type {
  RunnerSession,
  RunnerStores,
  RunSourceProgress,
  SearchProgressEffects,
} from "./search-runner-context";
import type { createRunRateLimitProgress } from "./search-runner-rate-limit";
import { settledState, type SourceWork } from "./source-work";
import type { JobSearchRunnerDeps } from "../discovery/job-search-runner-contracts";

export function createSourceSettlement(
  deps: JobSearchRunnerDeps,
  stores: Pick<RunnerStores, "siteRows" | "resultRows">,
  state: {
    run: ActiveSearch;
    settings: JobSearchRecord["settings"];
    session: Pick<RunnerSession, "revision" | "siteDirty">;
    progress: Pick<RunSourceProgress, "current" | "dirty">;
  },
  effects: Pick<SearchProgressEffects, "update"> &
    Pick<
      ReturnType<typeof createRunRateLimitProgress>,
      "emitScheduledRateLimit" | "emitResumedRateLimit"
    > & {
      hasPendingDirectories: (source: SourceWork) => boolean;
      releaseCardEvidence: (source: SourceWork) => void;
    },
) {
  const { siteRows, resultRows } = stores;
  const { run, settings, session, progress } = state;
  const { current, dirty } = progress;
  const {
    update,
    emitScheduledRateLimit,
    emitResumedRateLimit,
    hasPendingDirectories,
    releaseCardEvidence,
  } = effects;
  const markDone = (source: SourceWork) => {
    if (
      !current(source) ||
      source.counted ||
      !source.collected ||
      hasPendingDirectories(source) ||
      source.processed < source.row.cards
    )
      return;
    source.counted = true;

    settleSourceState(source);
    // Inventory alone is not proof of access or health: both collection and
    // detail reads must settle cleanly ("done") before marking the site healthy.
    const shouldCompleteAccess = source.row.state === "done";
    source.row.phase = null;

    describeSource(source, settings);
    // The settled row, queue acknowledgement and count commit together.
    // A crash cannot acknowledge work whose result was not saved.
    const accessResolved = deps.store.transaction(() => {
      const resolved = shouldCompleteAccess && source.completeAccess?.();
      if (
        (source.row.state === "partial" || source.row.state === "failed") &&
        !source.healthRecorded
      ) {
        const siteId = Number(source.target.id);
        const existingSignIn = siteRows.get(siteId)?.signInState;
        siteRows.record(
          siteId,
          {
            health: "failed",
            signInState:
              existingSignIn === "signed_in" ||
              existingSignIn === "not_required"
                ? existingSignIn
                : "unknown",
            lastSearchedAt: new Date().toISOString(),
            lane: source.row.lane ?? "browser",
          },
          false,
        );
        source.healthRecorded = true;
        session.siteDirty = true;
      }
      resultRows.put(run.record!.id, source.row);
      if (
        resultRows.settle(
          run.record!.id,
          source.target.id,
          source.failure,
          source.row.state !== "done",
        )
      )
        update(run, { sourcesDone: 1 });
      return resolved;
    });
    dirty.delete(source);
    session.revision++;
    delete source.completeAccess;
    source.finishCheck?.(
      accessResolved
        ? "resolved"
        : source.row.state === "needs_you"
          ? "sign_in"
          : "unconfirmed",
    );
    delete source.finishCheck;
    if (source.row.state === "done") releaseCardEvidence(source);
    source.urls.clear();
    emitResumedRateLimit(source.target.id, source.row.state);
    emitScheduledRateLimit(source.target.id);
  };

  return markDone;
}
function settleSourceState(source: SourceWork) {
  const hasLiveNetworkRead = readLiveData(source);
  const hasAnyReadProgress =
    hasLiveNetworkRead ||
    (!source.failure &&
      (source.row.seen > 0 ||
        source.row.unrelated > 0 ||
        source.row.related > source.row.failedReads));
  if (!settledState(source.row.state)) {
    source.row.state =
      source.row.failedReads && !hasAnyReadProgress
        ? "failed"
        : source.row.failedReads || source.row.partialReads
          ? "partial"
          : "done";
  } else if (
    source.row.state === "partial" &&
    !hasLiveNetworkRead &&
    (Boolean(source.failure) ||
      (!hasAnyReadProgress && source.row.failedReads > 0))
  ) {
    // Restored/queued cards whose collection and detail reads ALL failed
    // (even if local SQLite dedup marked some cached URLs `seen`) are a
    // failed site, matching job_sites.health = "failed" and keeping
    // Activity, Find jobs, and Profile › Job sites in exact agreement.
    source.row.state = "failed";
  }
}

function describeSource(
  source: SourceWork,
  settings: JobSearchRecord["settings"],
) {
  const outsideWindow = source.row.outsideWindow ?? 0;
  const windowLabel =
    settings.postedWithin === "week"
      ? "7-day"
      : settings.postedWithin === "month"
        ? "30-day"
        : "date";
  const persistedCounts =
    source.row.added ||
    source.row.hidden ||
    source.row.found ||
    source.row.merged
      ? ` Persisted: ${source.row.found} read; ${source.row.added} added` +
        (source.row.hidden ? `; ${source.row.hidden} hidden` : "") +
        (source.row.merged
          ? `; ${source.row.merged} already saved/merged`
          : "") +
        "."
      : "";

  source.row.message =
    sourceSummary(source, outsideWindow, windowLabel) +
    persistedCounts +
    sourceReadNotes(source);
}

function sourceSummary(
  source: SourceWork,
  outsideWindow: number,
  windowLabel: string,
) {
  return (
    `${source.row.cards} listings; ${source.row.related} related; ${source.row.unrelated} unrelated; ${source.row.seen} already seen` +
    (outsideWindow
      ? `; ${outsideWindow} older than your ${windowLabel} filter`
      : "") +
    "."
  );
}

function sourceReadNotes(source: SourceWork) {
  return (
    (source.removed
      ? ` ${source.removed} removed by the site (HTTP 404 or 410), recorded closed without a read.`
      : "") +
    (source.row.failedReads
      ? ` ${source.row.failedReads} listing${source.row.failedReads === 1 ? "" : "s"} could not be read.`
      : "") +
    (source.row.partialReads
      ? ` ${source.row.partialReads} ${source.row.partialReads === 1 ? "listing was" : "listings were"} read in part.`
      : "") +
    (source.notes.length ? ` Collector note: ${source.notes.join(" ")}` : "") +
    (source.readFailures.length ? ` ${source.readFailures.join(" ")}` : "") +
    (source.earlierFailure && source.earlierFailure !== source.failure
      ? ` An earlier attempt failed: ${source.earlierFailure}`
      : "")
  );
}

function readLiveData(source: SourceWork) {
  // Only outcomes that actually received live data from the site count as
  // live network progress. Carried-over cards from a previous run can hit
  // local SQLite URL dedup (`seen`) or offline screening (`related` /
  // `unrelated`) before every network read fails; when collection itself
  // also failed (`source.failure`), zero bytes were read from the site.
  return (
    (source.row.fullReads ?? 0) > 0 ||
    (source.row.partialReads ?? 0) > 0 ||
    (source.row.outsideWindow ?? 0) > 0 ||
    source.row.found > 0 ||
    source.row.added > 0 ||
    (source.row.merged ?? 0) > 0 ||
    source.row.hidden > 0
  );
}
