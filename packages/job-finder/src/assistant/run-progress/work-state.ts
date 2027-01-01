import type { AssistantPersonalState } from "../session-state/store-reads";
import {
  isInterruptedResumeImportRun,
  isResumeImportRunInProgress,
} from "@nestor/contracts";
import type { AssistantHostPorts } from "../turns/tool-contracts";
import { assistantNeedsYouWorkload } from "./needs-you-workload";

export function readAssistantWorkState(
  ports: AssistantHostPorts,
  snapshot: Pick<
    AssistantPersonalState,
    "latestResumeImportRun" | "resumeImportActive"
  >,
) {
  const latest = snapshot.latestResumeImportRun;
  const importing =
    ports.isResumeImportActive?.() === true ||
    snapshot.resumeImportActive ||
    (latest !== null && isResumeImportRunInProgress(latest));
  return {
    resumeImport: {
      active: importing,
      runId: latest?.id ?? null,
      fileName: latest?.sourceResumeFileName ?? null,
      ...resumeImportStatus(latest, importing),
      savedDetailCount: latest?.candidateCounts.autoApplied ?? 0,
      pendingDetailCount: latest?.candidateCounts.needsReview ?? 0,
      error: importing ? null : (latest?.errorMessage ?? null),
    },
  };
}

export type AssistantWorkState = Awaited<
  ReturnType<typeof readAssistantWorkState>
>;

/**
 * Work running in the background whoever started it: a search or Apply the
 * person started with a button is as much "what's going on" as one this chat
 * started. Each read stands alone; one that fails is left out rather than
 * reported as nothing running.
 */
export async function readAssistantLiveWork(
  ports: AssistantHostPorts,
  snapshot: Pick<
    AssistantPersonalState,
    "latestResumeImportRun" | "resumeImportActive"
  >,
  followed: { searchIds: ReadonlySet<string> } = { searchIds: new Set() },
) {
  // A read and its shaping fail together: a missing or unexpected answer
  // leaves that part out instead of failing the turn.
  const settle = <T, R>(read: () => Promise<T>, shape: (value: T) => R) =>
    Promise.resolve()
      .then(read)
      .then(shape)
      .catch(() => undefined);
  const [search, applications, needsYouSteps, resumesWriting] =
    await Promise.all([
      settle(
        () => ports.readCommand("search_status", {}),
        (status) => {
          const search = status.search;
          if (!search) return null;
          return {
            state: search.state,
            startedAt: search.startedAt,
            finishedAt: search.finishedAt,
            sitesChecked: `${search.sourcesDone}/${search.sourcesTotal}`,
            newJobs: search.added,
            ...(search.state === "running"
              ? { followedByThisChat: followed.searchIds.has(search.id) }
              : {}),
            ...(status.parked ? { parked: status.parked.message } : {}),
          };
        },
      ),
      settle(
        () => ports.readCommand("list_applications", { limit: 1 }),
        // Applications by where they stand. Each one is in exactly one, so
        // these never count the same application twice.
        ({ counts }) => ({
          applying: count(counts.applying),
          readyToSend: count(counts.ready),
          waitingOnThePerson: count(counts.needs_you),
          sendsToCheck: count(counts.unconfirmed),
          awaitingResumeApproval: count(counts.awaiting_approval),
          parked: count(counts.parked),
        }),
      ),
      settle(
        () => ports.readCommand("needs_you_counts", {}),
        (counts) => count(assistantNeedsYouWorkload(counts).workload.total),
      ),
      settle(
        () =>
          ports.readCommand("count_jobs", {
            stage: "shortlisted",
            shortlistStatus: "writing",
          }),
        ({ total }) => count(total),
      ),
    ]);
  return {
    ...readAssistantWorkState(ports, snapshot),
    ...(search !== undefined ? { search } : {}),
    ...(applications ? { applications } : {}),
    // Steps in Needs you (one per card, plus forms to send, sends to check
    // and setup steps), not applications: one step can hold up several.
    ...(needsYouSteps !== undefined ? { needsYouSteps } : {}),
    ...(resumesWriting !== undefined ? { resumesWriting } : {}),
  };
}

function count(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value))
    throw new TypeError("Not a count");
  return value;
}

export type AssistantLiveWork = Awaited<
  ReturnType<typeof readAssistantLiveWork>
>;

function resumeImportStatus(
  latest: AssistantPersonalState["latestResumeImportRun"],
  importing: boolean,
) {
  return {
    status:
      importing && !isResumeImportRunInProgress(latest)
        ? "reading"
        : (latest?.status ?? "none"),
    actions: importing
      ? ["wait", "open_profile"]
      : isInterruptedResumeImportRun(latest)
        ? ["retry_import", "open_profile"]
        : ["open_profile"],
  };
}
