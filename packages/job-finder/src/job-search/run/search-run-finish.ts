import { isAiProviderAccessMessage } from "@nestor/ai-providers";
import type { ActiveSearch, FitQueue } from "./search-run-state";
import type {
  FitScheduleEffects,
  RunnerStores,
  SearchExecutionCounters,
  SearchProgressEffects,
  SearchRateLimitEffects,
} from "./search-runner-context";
import { FIT_RETRY_INITIAL_MS } from "../fit-recovery/search-runner-fit-schedule";
import { type SourceWork } from "./source-work";
import type { JobSearchRunnerDeps } from "../discovery/job-search-runner-contracts";

export function finishSearchExecution(
  deps: JobSearchRunnerDeps,
  stores: Pick<RunnerStores, "resultRows" | "access">,
  context: {
    run: ActiveSearch;
    states: Map<string, SourceWork>;
    counters: SearchExecutionCounters;
    fits: FitQueue;
  },
  effects: Pick<SearchProgressEffects, "finish"> &
    Pick<FitScheduleEffects, "scheduleFit"> &
    Pick<SearchRateLimitEffects, "scheduleRateLimitContinuation">,
) {
  const { resultRows, access } = stores;
  const { run, states, counters, fits } = context;
  const { finish } = effects;
  const progress = resultRows.compact(run.record!.id).progress;
  const failed = progress?.failed ?? 0,
    needsYou = progress?.needsYou ?? 0;
  const unreadable = failed + needsYou;
  const nothingReadable =
    run.record!.sourcesTotal > 0 &&
    unreadable === run.record!.sourcesTotal &&
    run.record!.found === 0;
  const needsYouKinds = collectAccessKinds(states, access, needsYou);
  const { blockedSummary, recovery } = explainUnreadableSites(
    run,
    needsYouKinds,
    { needsYou, failed },
  );
  const providerError =
    counters.providerAccessError ??
    (counters.fitError && isAiProviderAccessMessage(counters.fitError)
      ? counters.fitError
      : null);
  // Fit also checks previously saved jobs. A refusal there cannot undo
  // completed site reads. Keep its reason for Retry fit and cold launch,
  // and keep provider retries paused until access recovers.
  finish(
    run,
    nothingReadable || counters.providerAccessError !== null
      ? "failed"
      : "done",
    nothingReadable
      ? `${unreadable} site${unreadable === 1 ? "" : "s"} could not be read. ${blockedSummary}${recovery}`
      : (providerError ?? counters.fitError),
  );
  continueAfterSearch(
    deps,
    { providerError, nothingReadable, counters, fits },
    effects,
  );
}

function explainUnreadableSites(
  run: ActiveSearch,
  needsYouKinds: Set<string>,
  counts: { failed: number; needsYou: number },
) {
  const { failed, needsYou } = counts;
  const onlySignIn =
    needsYouKinds.size === 0 ||
    (needsYouKinds.size === 1 && needsYouKinds.has("sign_in"));
  const onlyCaptcha = needsYouKinds.size === 1 && needsYouKinds.has("captcha");
  const blockedSummary = needsYou
    ? onlySignIn
      ? `${needsYou} site${needsYou === 1 ? " needs" : "s need"} sign-in in Needs you. `
      : onlyCaptcha
        ? `${needsYou} site${needsYou === 1 ? " needs" : "s need"} verification in Needs you. `
        : `${needsYou} site${needsYou === 1 ? " needs" : "s need"} sign-in or verification in Needs you. `
    : "";
  const widespreadOutage =
    run.record!.sourcesTotal >= 10 && failed / run.record!.sourcesTotal >= 0.8;
  const recovery = failed
    ? widespreadOutage
      ? "Check your internet connection, then search again."
      : "Check each site's results, fix the URL or try the board's main jobs URL, then search again."
    : onlySignIn
      ? "Open Needs you to sign in, then retry."
      : onlyCaptcha
        ? "Open Needs you to finish the security check, then retry."
        : "Open Needs you to finish each site step, then retry.";

  return { blockedSummary, recovery };
}

function collectAccessKinds(
  states: Map<string, SourceWork>,
  access: RunnerStores["access"],
  needsYou: number,
) {
  const needsYouKinds = new Set<string>();
  if (needsYou > 0) {
    for (const source of states.values()) {
      if (source.row.state !== "needs_you") continue;
      const pendingKind = access.pendingKind(Number(source.target.id));
      if (pendingKind) needsYouKinds.add(pendingKind);
    }
  }

  return needsYouKinds;
}

function continueAfterSearch(
  deps: JobSearchRunnerDeps,
  context: {
    providerError: string | null;
    nothingReadable: boolean;
    counters: SearchExecutionCounters;
    fits: FitQueue;
  },
  effects: Pick<FitScheduleEffects, "scheduleFit"> &
    Pick<SearchRateLimitEffects, "scheduleRateLimitContinuation">,
) {
  const { providerError, nothingReadable, counters, fits } = context;
  const { scheduleFit, scheduleRateLimitContinuation } = effects;
  if (
    !providerError &&
    (fits.needsAnotherPass ||
      (!nothingReadable &&
        !counters.fitError &&
        deps.store.unscoredJobIds(1).length > 0))
  )
    scheduleFit(FIT_RETRY_INITIAL_MS, fits.hadUnansweredJobs && !fits.scored);
  if (!nothingReadable && !providerError) scheduleRateLimitContinuation();
}
