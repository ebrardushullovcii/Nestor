import {
  getAiProviderAccessFailure,
  withModelUsageContext,
} from "@nestor/ai-providers";
import {
  createApplyPageHands,
  runBoardCheckAgent,
} from "@nestor/browser-agent";
import { intendedAccountEmail } from "@nestor/contracts";
import {
  boardCheckTargets,
  createReplyScheduleStore,
  createTrackerStore,
  type BoardCheckBoardRecord,
  type BoardCheckTarget,
  type JobStore,
} from "@nestor/db/job-store";
import { toApplyLlmClient } from "../applying/preparation/agent-application-preparation";
import {
  BOARD_CHECK_INTERVAL_MS,
  buildBoardSummary,
  advanceBoardScheduleIfCovered,
  updateBoardSweepProgress,
  planBoardSweep,
} from "./board-check-schedule";
import {
  recordBoardCheckResult,
  recordBoardCheckFailure,
} from "./board-check-results";
import {
  refreshBoardApplications,
  resolveBoardCheckStart,
} from "./board-check-history-target";
import type { ReplyCheckServiceDeps } from "./reply-check-service";

interface BoardCheckServiceDeps extends ReplyCheckServiceDeps {
  isBrowserClosedByPerson?: () => boolean | Promise<boolean>;
}

interface CheckApplicationBoardsOptions {
  /** "scheduled" respects durable per-board next_check_at; "manual" checks every target board. */
  trigger?: "manual" | "scheduled";
}

// Single-flight guard per JobStore prevents concurrent overlapping sweeps.
const activeBoardChecks = new WeakMap<JobStore, Promise<boolean>>();

function abortErrorFor(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason;
  const reason =
    typeof signal.reason === "string" && signal.reason.trim()
      ? signal.reason.trim()
      : "Board check was stopped.";
  return new Error(reason);
}

function waitWithSignal<T>(
  promise: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) return Promise.reject(abortErrorFor(signal));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortErrorFor(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(
          error instanceof Error
            ? error
            : new Error("Board check failed.", { cause: error }),
        );
      },
    );
  });
}

async function runBoardCheckSweep(
  deps: BoardCheckServiceDeps,
  signal: AbortSignal,
  options: CheckApplicationBoardsOptions,
): Promise<boolean> {
  const schedule = createReplyScheduleStore(deps.store, "board");
  const now = deps.now ?? Date.now;
  const tracker = createTrackerStore(deps.store);
  const trigger = options.trigger ?? "manual";
  const notifyTracker = () => {
    deps.store.notify({
      cause: "tracker",
      stages: ["applied"],
      ids: null,
      searchId: null,
    });
  };

  signal.throwIfAborted();
  // Reconcile any stale in-progress row left behind by a prior crash before picking targets.
  schedule.reconcileInterruptedBoards(now(), BOARD_CHECK_INTERVAL_MS);

  const targets = boardCheckTargets(deps.store);
  if (!targets.length) {
    finishEmptyBoardSweep(schedule, now);
    return true;
  }

  const plan = planBoardSweep({
    schedule,
    targets,
    trigger,
    now,
    notifyTracker,
  });
  if ("allAvailable" in plan) return plan.allAvailable;
  const { byHost, dueTargets } = plan;
  const availability = resolveBoardCheckAvailability(
    deps,
    schedule,
    targets,
    byHost,
  );
  if (!availability) return false;
  const { ai, llmClient } = availability;
  const profile = await deps.repository.getProfile();
  const { timeZone, candidateName, candidateEmail } =
    describeBoardCandidate(profile);
  signal.throwIfAborted();
  if (await isBoardBrowserClosed(deps)) {
    throw new Error("Browser closed by person.");
  }
  await deps.waitForBrowserReady?.();
  signal.throwIfAborted();

  const skippedHosts = new Set<string>();
  let complete = true;
  for (const target of dueTargets) {
    signal.throwIfAborted();
    if (await isBoardBrowserClosed(deps)) {
      throw new Error("Browser closed by person.");
    }
    if (
      reportOfflineBoardCheck(deps, {
        targets,
        byHost,
        schedule,
        notifyTracker,
      })
    )
      return false;

    const { host, url, displayHost, applications } = refreshBoardApplications(
      tracker,
      target,
    );
    if (!applications.length) {
      skippedHosts.add(host);
      continue;
    }
    const { prior, savedHistoryUrl, startUrl, previousCheck } =
      resolveBoardCheckStart(byHost, host, url);

    schedule.beginBoardCheck(host, url, now());
    try {
      const { value } = await readBoardHistory(deps.browser, {
        startUrl,
        signal,
        displayHost,
        llmClient,
        url,
        savedHistoryUrl,
        signInState: target.signInState,
        previousCheck,
        candidateName,
        candidateEmail,
        applications,
        timeZone,
        now,
        ai,
      });
      signal.throwIfAborted();
      if (
        !recordBoardCheckResult({ tracker, schedule, timeZone }, value, {
          host,
          url,
          displayHost,
          savedHistoryUrl,
          finishedAt: now(),
        })
      ) {
        complete = false;
      }
    } catch (error) {
      if (signal.aborted) {
        schedule.clearBoardChecking(host);
        signal.throwIfAborted();
      }
      if (await isBoardBrowserClosed(deps)) {
        schedule.clearBoardChecking(host);
        throw new Error("Browser closed by person.");
      }
      if (getAiProviderAccessFailure(error)) {
        schedule.clearBoardChecking(host);
        const summary = buildBoardSummary(
          targets,
          byHost,
          "AI access was refused. Check your AI account in Settings.",
        );
        schedule.saveBoardSummary(summary);
        notifyTracker();
        return false;
      }
      recordBoardCheckFailure(schedule, error, {
        host,
        url,
        displayHost,
        savedHistoryUrl,
        prior,
        finishedAt: now(),
      });
      complete = false;
    }

    updateBoardSweepProgress(
      { schedule, targets, skippedHosts, byHost, now, notifyTracker },
      host,
    );
  }

  const finalStatus = advanceBoardScheduleIfCovered({
    schedule,
    targets,
    skippedHosts,
    byHost,
    at: now(),
  });
  return complete && finalStatus.allAvailable;
}

/** Separate consent, task pages and history from inbox checks. No webmail fallback. */
export function checkApplicationBoards(
  deps: BoardCheckServiceDeps,
  signal: AbortSignal,
  options: CheckApplicationBoardsOptions = {},
): Promise<boolean> {
  if (signal.aborted) return Promise.reject(abortErrorFor(signal));
  const existing = activeBoardChecks.get(deps.store);
  if (existing) {
    return waitWithSignal(existing, signal);
  }
  const runPromise = runBoardCheckSweep(deps, signal, options).finally(() => {
    if (activeBoardChecks.get(deps.store) === runPromise) {
      activeBoardChecks.delete(deps.store);
    }
  });
  activeBoardChecks.set(deps.store, runPromise);
  return runPromise;
}

function describeBoardCandidate(
  profile: Awaited<
    ReturnType<BoardCheckServiceDeps["repository"]["getProfile"]>
  >,
) {
  const timeZone =
    profile.timeZone?.trim() ||
    Intl.DateTimeFormat().resolvedOptions().timeZone ||
    "UTC";
  const candidateName =
    profile.preferredDisplayName?.trim() ||
    profile.fullName?.trim() ||
    [profile.firstName, profile.lastName].filter(Boolean).join(" ").trim() ||
    null;
  const candidateEmail = intendedAccountEmail(profile);
  return { timeZone, candidateName, candidateEmail };
}

function resolveBoardCheckAvailability(
  deps: BoardCheckServiceDeps,
  schedule: ReturnType<typeof createReplyScheduleStore>,
  targets: readonly BoardCheckTarget[],
  byHost: ReadonlyMap<string, BoardCheckBoardRecord>,
) {
  const ai = deps.aiClient.getStatus("apply");
  const llmClient = toApplyLlmClient(deps.aiClient);
  if (
    !ai.ready ||
    !llmClient ||
    !deps.browser.withTaskPage ||
    deps.connectivity?.isOnline() === false
  ) {
    const existingSummary = buildBoardSummary(
      targets,
      byHost,
      "Check your connection, browser and AI access.",
    );
    schedule.saveBoardSummary(existingSummary);
    return null;
  }
  return { ai, llmClient };
}

function readBoardHistory(
  browser: BoardCheckServiceDeps["browser"],
  {
    startUrl,
    signal,
    displayHost,
    llmClient,
    url,
    savedHistoryUrl,
    signInState,
    previousCheck,
    candidateName,
    candidateEmail,
    applications,
    timeZone,
    now,
    ai,
  }: {
    startUrl: string;
    signal: AbortSignal;
    displayHost: string;
    llmClient: NonNullable<ReturnType<typeof toApplyLlmClient>>;
    url: string;
    savedHistoryUrl: string | null;
    signInState: BoardCheckTarget["signInState"];
    previousCheck: ReturnType<typeof resolveBoardCheckStart>["previousCheck"];
    candidateName: string | null;
    candidateEmail: ReturnType<typeof intendedAccountEmail>;
    applications: ReturnType<typeof refreshBoardApplications>["applications"];
    timeZone: string;
    now: () => number;
    ai: ReturnType<BoardCheckServiceDeps["aiClient"]["getStatus"]>;
  },
) {
  return withModelUsageContext({ purpose: "board_check" }, () =>
    browser.withTaskPage!(
      {
        url: startUrl,
        signal,
        label: "Checking applications on " + displayHost,
        privatePage: true,
      },
      async (mechanics, taskSignal) => {
        const result = await runBoardCheckAgent({
          hands: createApplyPageHands(mechanics),
          llmClient,
          boardUrl: url,
          savedHistoryUrl,
          siteSignInState: signInState,
          previousCheck,
          candidateName,
          candidateEmail,
          applications,
          timeZone,
          nowIso: new Date(now()).toISOString(),
          signal: taskSignal,
          modelContextWindowTokens: ai.modelContextWindowTokens ?? undefined,
        });
        taskSignal.throwIfAborted();
        return { value: result, keepOpen: false };
      },
    ),
  );
}

function isBoardBrowserClosed(deps: BoardCheckServiceDeps) {
  return deps.isBrowserClosedByPerson?.();
}

function reportOfflineBoardCheck(
  deps: BoardCheckServiceDeps,
  {
    targets,
    byHost,
    schedule,
    notifyTracker,
  }: {
    targets: readonly BoardCheckTarget[];
    byHost: ReadonlyMap<string, BoardCheckBoardRecord>;
    schedule: ReturnType<typeof createReplyScheduleStore>;
    notifyTracker: () => void;
  },
): boolean {
  if (deps.connectivity?.isOnline() === false) {
    const summary = buildBoardSummary(
      targets,
      byHost,
      "Check your connection, browser and AI access.",
    );
    schedule.saveBoardSummary(summary);
    notifyTracker();
    return true;
  }

  return false;
}

function finishEmptyBoardSweep(
  schedule: ReturnType<typeof createReplyScheduleStore>,
  now: () => number,
) {
  const at = now();
  schedule.saveBoardSummary(
    "No applications to check on your active boards yet.",
  );
  schedule.finish(at, at + BOARD_CHECK_INTERVAL_MS, true);
}
