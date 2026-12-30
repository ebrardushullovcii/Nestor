import {
  getAiProviderAccessFailure,
  withModelUsageContext,
} from "@nestor/ai-providers";
import {
  createApplyPageHands,
  runBoardCheckAgent,
} from "@nestor/browser-agent";
import {
  intendedAccountEmail,
  ReplyCheckFindingSchema,
} from "@nestor/contracts";
import { traceSafe } from "@nestor/core/run-trace";
import {
  boardCheckTargets,
  createReplyScheduleStore,
  createTrackerStore,
  isBoardTargetDue,
  type BoardCheckBoardRecord,
  type BoardCheckTarget,
  type JobStore,
} from "@nestor/db/job-store";
import { toApplyLlmClient } from "../applying/agent-application-preparation";
import { REPLY_CHECK_INTERVAL_MS } from "./reply-check-scheduler";
import type { ReplyCheckServiceDeps } from "./reply-check-service";

export const BOARD_CHECK_INTERVAL_MS = REPLY_CHECK_INTERVAL_MS;
/** Confirmed signed-out boards recheck daily unless fresh sign-in or on-board apply evidence appears. */
export const BOARD_SIGNED_OUT_RECHECK_INTERVAL_MS = 24 * 60 * 60 * 1_000;

export interface BoardCheckServiceDeps extends ReplyCheckServiceDeps {
  isBrowserClosedByPerson?: () => boolean | Promise<boolean>;
}

export interface CheckApplicationBoardsOptions {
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

function sanitizeBoardError(error: unknown): string {
  const message =
    error instanceof Error && error.message.trim()
      ? error.message.trim()
      : "Board check failed.";
  return String(traceSafe(message)).slice(0, 300);
}

function validSavedHistoryUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const parsed = URL.parse(raw);
  if (
    !parsed ||
    (parsed.protocol !== "http:" && parsed.protocol !== "https:")
  ) {
    return null;
  }
  return parsed.toString();
}

function buildBoardSummary(
  targets: readonly BoardCheckTarget[],
  byHost: ReadonlyMap<string, BoardCheckBoardRecord>,
  extraNote?: string,
): string {
  const lines = targets
    .map((target) => byHost.get(target.host)?.summaryLine ?? null)
    .filter((line): line is string => Boolean(line));
  if (extraNote) lines.push(extraNote);
  return lines.join("\n");
}

function advanceBoardScheduleIfCovered(input: {
  schedule: ReturnType<typeof createReplyScheduleStore>;
  targets: readonly BoardCheckTarget[];
  skippedHosts: ReadonlySet<string>;
  byHost: ReadonlyMap<string, BoardCheckBoardRecord>;
  at: number;
}): { covered: boolean; allAvailable: boolean; earliestNext: number | null } {
  const { schedule, targets, skippedHosts, byHost, at } = input;
  let earliestNext: number | null = null;
  let allAvailable = true;
  let evaluated = 0;
  for (const target of targets) {
    if (skippedHosts.has(target.host)) continue;
    evaluated += 1;
    const state = byHost.get(target.host);
    if (
      !state ||
      isBoardTargetDue(target, state, at) ||
      state.nextCheckAt === null
    ) {
      return { covered: false, allAvailable: false, earliestNext: null };
    }
    if (state.status !== "available") allAvailable = false;
    earliestNext =
      earliestNext === null
        ? state.nextCheckAt
        : Math.min(earliestNext, state.nextCheckAt);
  }
  const next = earliestNext ?? at + BOARD_CHECK_INTERVAL_MS;
  const ok = evaluated === 0 ? true : allAvailable;
  schedule.finish(at, next, ok);
  return { covered: true, allAvailable: ok, earliestNext: next };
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
    const at = now();
    schedule.saveBoardSummary(
      "No applications to check on your active boards yet.",
    );
    schedule.finish(at, at + BOARD_CHECK_INTERVAL_MS, true);
    return true;
  }

  const byHost = new Map<string, BoardCheckBoardRecord>(
    schedule.listBoards().map((row) => [row.host, row]),
  );
  const checkStartAt = now();
  const dueTargets =
    trigger === "scheduled"
      ? targets.filter((target) =>
          isBoardTargetDue(target, byHost.get(target.host), checkStartAt),
        )
      : targets;

  if (!dueTargets.length) {
    const summary = buildBoardSummary(targets, byHost);
    if (summary) schedule.saveBoardSummary(summary);
    const { allAvailable } = advanceBoardScheduleIfCovered({
      schedule,
      targets,
      skippedHosts: new Set(),
      byHost,
      at: checkStartAt,
    });
    notifyTracker();
    return allAvailable;
  }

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
    return false;
  }
  const profile = await deps.repository.getProfile();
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
  signal.throwIfAborted();
  if (await deps.isBrowserClosedByPerson?.()) {
    throw new Error("Browser closed by person.");
  }
  await deps.waitForBrowserReady?.();
  signal.throwIfAborted();

  const skippedHosts = new Set<string>();
  let complete = true;
  for (const target of dueTargets) {
    signal.throwIfAborted();
    if (await deps.isBrowserClosedByPerson?.()) {
      throw new Error("Browser closed by person.");
    }
    if (deps.connectivity?.isOnline() === false) {
      const summary = buildBoardSummary(
        targets,
        byHost,
        "Check your connection, browser and AI access.",
      );
      schedule.saveBoardSummary(summary);
      notifyTracker();
      return false;
    }

    const { host, url, listings } = target;
    const displayHost = new URL(url).hostname;
    // Refresh the status between boards. Mirrors of a posting can have different URLs.
    const applications = tracker
      .eligibleApplicationsForReplyCheck([...listings.keys()])
      .map((application) => ({
        ...application,
        url: listings.get(application.jobId) ?? application.url,
      }));
    if (!applications.length) {
      skippedHosts.add(host);
      continue;
    }

    const prior = byHost.get(host) ?? null;
    const savedHistoryUrl = validSavedHistoryUrl(prior?.historyUrl);
    const startUrl = savedHistoryUrl ?? url;
    const previousCheck =
      prior && prior.status && prior.lastCheckedAt !== null
        ? {
            status: prior.status,
            checkedAt: new Date(prior.lastCheckedAt).toISOString(),
          }
        : null;

    schedule.beginBoardCheck(host, url, now());
    try {
      const { value } = await withModelUsageContext(
        { purpose: "board_check" },
        () =>
          deps.browser.withTaskPage!(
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
                siteSignInState: target.signInState,
                previousCheck,
                candidateName,
                candidateEmail,
                applications,
                timeZone,
                nowIso: new Date(now()).toISOString(),
                signal: taskSignal,
                modelContextWindowTokens:
                  ai.modelContextWindowTokens ?? undefined,
              });
              taskSignal.throwIfAborted();
              return { value: result, keepOpen: false };
            },
          ),
      );
      signal.throwIfAborted();
      const finishedAt = now();
      if (value.boardStatus === "available") {
        const applied = tracker.applyReplyFindings({
          source: "board",
          automatic: true,
          now: finishedAt,
          timeZone,
          findings: value.findings.map(({ date, ...finding }) =>
            ReplyCheckFindingSchema.parse({
              ...finding,
              messageRef: {
                messageDate: date ?? "unknown",
                subjectKey: displayHost,
              },
            }),
          ),
        });
        const changes = applied.updatedApplications;
        const matched = new Set(value.matchedJobIds).size;
        const summaryLine = `${displayHost} · ${matched} matched, ${changes} ${changes === 1 ? "change" : "changes"}${value.ambiguousCount ? ", " + value.ambiguousCount + " unclear" : ""}`;
        schedule.recordBoardResult({
          host,
          boardUrl: url,
          historyUrl: value.historyUrl,
          status: "available",
          summaryLine,
          checkedAt: finishedAt,
          nextCheckAt: finishedAt + BOARD_CHECK_INTERVAL_MS,
          signedOutAt: null,
          matchedCount: matched,
          changesCount: changes,
          ambiguousCount: value.ambiguousCount,
          lastError: null,
        });
      } else {
        const signedOut = value.boardStatus === "signed_out";
        const summaryLine =
          displayHost +
          (signedOut ? " · signed out" : " · history unavailable");
        schedule.recordBoardResult({
          host,
          boardUrl: url,
          // Preserve a previously observed history URL across transient sign-outs/outages.
          historyUrl: savedHistoryUrl,
          status: value.boardStatus,
          summaryLine,
          checkedAt: finishedAt,
          nextCheckAt:
            finishedAt +
            (signedOut
              ? BOARD_SIGNED_OUT_RECHECK_INTERVAL_MS
              : BOARD_CHECK_INTERVAL_MS),
          signedOutAt: signedOut ? finishedAt : null,
          matchedCount: 0,
          changesCount: 0,
          ambiguousCount: 0,
          lastError: null,
        });
        complete = false;
      }
    } catch (error) {
      if (signal.aborted) {
        schedule.clearBoardChecking(host);
        signal.throwIfAborted();
      }
      if (await deps.isBrowserClosedByPerson?.()) {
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
      const finishedAt = now();
      schedule.recordBoardResult({
        host,
        boardUrl: url,
        historyUrl: savedHistoryUrl,
        status: "failed",
        summaryLine: displayHost + " · check failed",
        checkedAt: finishedAt,
        nextCheckAt: finishedAt + BOARD_CHECK_INTERVAL_MS,
        signedOutAt: prior?.signedOutAt ?? null,
        matchedCount: 0,
        changesCount: 0,
        ambiguousCount: 0,
        lastError: sanitizeBoardError(error),
      });
      complete = false;
    }

    const updated = schedule.getBoard(host);
    if (updated) byHost.set(host, updated);
    // Persist partial results and advance next_check_at as soon as all active
    // targets are covered so a late abort, pause, or restart never re-runs them.
    const combinedSummary = buildBoardSummary(targets, byHost);
    if (combinedSummary) schedule.saveBoardSummary(combinedSummary);
    advanceBoardScheduleIfCovered({
      schedule,
      targets,
      skippedHosts,
      byHost,
      at: now(),
    });
    notifyTracker();
  }

  const finalAt = now();
  const finalStatus = advanceBoardScheduleIfCovered({
    schedule,
    targets,
    skippedHosts,
    byHost,
    at: finalAt,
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
