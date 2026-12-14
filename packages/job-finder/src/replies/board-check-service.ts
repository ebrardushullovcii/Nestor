import { withModelUsageContext } from "@nestor/ai-providers";
import {
  createApplyPageHands,
  runBoardCheckAgent,
} from "@nestor/browser-agent";
import {
  intendedAccountEmail,
  ReplyCheckFindingSchema,
} from "@nestor/contracts";
import {
  boardCheckTargets,
  createReplyScheduleStore,
  createTrackerStore,
} from "@nestor/db/job-store";
import { toApplyLlmClient } from "../internal/agent-application-preparation";
import type { ReplyCheckServiceDeps } from "./reply-check-service";

/** Separate consent, task pages and history from inbox checks. No webmail fallback. */
export async function checkApplicationBoards(
  deps: ReplyCheckServiceDeps,
  signal: AbortSignal,
): Promise<boolean> {
  const schedule = createReplyScheduleStore(deps.store, "board");
  const now = deps.now ?? Date.now;
  const tracker = createTrackerStore(deps.store);
  const targets = boardCheckTargets(deps.store);
  if (!targets.length) {
    schedule.saveBoardSummary(
      "No applications to check on your active boards yet.",
    );
    return true;
  }

  const ai = deps.aiClient.getStatus("apply");
  const llmClient = toApplyLlmClient(deps.aiClient);
  if (
    !ai.ready ||
    !llmClient ||
    !deps.browser.withTaskPage ||
    deps.connectivity?.isOnline() === false
  ) {
    schedule.saveBoardSummary("Check your connection, browser and AI access.");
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
  await deps.waitForBrowserReady?.();
  const summaries: string[] = [];
  let complete = true;
  for (const { url, listings } of targets) {
    signal.throwIfAborted();
    const host = new URL(url).hostname;
    // Refresh the status between boards. Mirrors of a posting can have different URLs.
    const applications = tracker
      .eligibleApplicationsForReplyCheck([...listings.keys()])
      .map((application) => ({
        ...application,
        url: listings.get(application.jobId) ?? application.url,
      }));
    if (!applications.length) continue;
    try {
      const { value } = await withModelUsageContext(
        { purpose: "board_check" },
        () =>
          deps.browser.withTaskPage!(
            {
              url,
              signal,
              label: "Checking applications on " + host,
              privatePage: true,
            },
            async (mechanics, taskSignal) => {
              const result = await runBoardCheckAgent({
                hands: createApplyPageHands(mechanics),
                llmClient,
                boardUrl: url,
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
      if (value.boardStatus === "available") {
        const applied = tracker.applyReplyFindings({
          source: "board",
          automatic: true,
          now: now(),
          timeZone,
          findings: value.findings.map(({ date, ...finding }) =>
            ReplyCheckFindingSchema.parse({
              ...finding,
              messageRef: { messageDate: date ?? "unknown", subjectKey: host },
            }),
          ),
        });
        const changes = applied.updatedApplications;
        const matched = new Set(value.matchedJobIds).size;
        summaries.push(
          `${host} · ${matched} matched, ${changes} ${changes === 1 ? "change" : "changes"}${value.ambiguousCount ? ", " + value.ambiguousCount + " unclear" : ""}`,
        );
      } else {
        summaries.push(
          host +
            (value.boardStatus === "signed_out"
              ? " · signed out"
              : " · history unavailable"),
        );
        complete = false;
      }
    } catch {
      signal.throwIfAborted();
      summaries.push(host + " · check failed");
      complete = false;
    }
    // Report partial results even when a later board is unavailable or interrupted.
    schedule.saveBoardSummary(summaries.join("\n"));
    deps.store.notify({
      cause: "tracker",
      stages: ["applied"],
      ids: null,
      searchId: null,
    });
  }
  return complete;
}
