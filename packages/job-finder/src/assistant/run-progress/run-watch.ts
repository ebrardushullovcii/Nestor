import type {
  ApplicationRow,
  AssistantRunRef,
  JobSearchStatus,
} from "@nestor/contracts";
import type { AssistantHostPorts } from "../turns/tool-contracts";
import type { AssistantToolContext, AssistantToolResult } from "../turns/tool-kit";
import { plural, type RunStatus } from "./run-watch-status";
import { readDiscoveryStatus, readSourceCheckStatus } from "./run-watch-search";
import { readApplyBatchStatus } from "./run-watch-apply-batch";
import { readResumePrepStatus } from "./run-watch-resume-prep";
import { readApplicationStatus } from "./run-watch-application";

/** Follow only the store row(s) this conversation started, never all workspace runs. */
export function readRunStatus(
  ports: AssistantHostPorts,
  run: AssistantRunRef,
): Promise<RunStatus> {
  if (run.kind === "discovery") return readDiscoveryStatus(ports, run);
  if (run.kind === "source_check") return readSourceCheckStatus(ports, run);
  if (run.kind === "apply_batch") return readApplyBatchStatus(ports, run);
  if (run.kind === "apply_queue") return readResumePrepStatus(ports, run);
  return readApplicationStatus(ports, run);
}

type WatchingSession = Pick<AssistantToolContext["session"], "watchRun">;
type BatchWatchingSession = Pick<
  AssistantToolContext["session"],
  "watchRun" | "createResultSet"
>;

/**
 * A search the chat started is followed like any other run it starts
 * (ADR 0037): when it ends, the conversation continues with what it found,
 * so the person hears back without asking.
 */
export async function followStartedSearch(
  status: JobSearchStatus,
  session: WatchingSession,
  what: string,
): Promise<AssistantToolResult> {
  const search = status.search;
  if (search?.state !== "running")
    return {
      summary: status.parked
        ? `No search is running: ${status.parked.message}`
        : `No search is running${search ? ` (the last one is ${search.state})` : ""}.`,
      data: status,
    };
  await session.watchRun(
    { kind: "discovery", id: search.id, jobIds: [] },
    `${what} (${search.sourcesTotal} ${search.sourcesTotal === 1 ? "site" : "sites"})`,
  );
  return {
    summary: `${what} is running on ${search.sourcesTotal} ${search.sourcesTotal === 1 ? "job site" : "job sites"} in the background. This chat automatically continues with its results when it ends. Report the start and finish this turn. No need to poll search_status or list_jobs. After completion, use the results to answer the original request.`,
    data: status,
  };
}

/**
 * Applications the chat queued or continued for the person are followed one
 * by one. A step only the person can take, and the site's receipt, come back
 * into this conversation as they happen.
 */
export async function followApplications(
  applications: readonly ApplicationRow[],
  session: WatchingSession,
  what: string,
  options?: { follow?: boolean },
): Promise<number[]> {
  const followed: number[] = [];
  for (const application of applications) {
    if (application.status.lane !== "working") continue;
    await session.watchRun(
      {
        kind: "apply_run",
        id: String(application.id),
        jobIds: [String(application.jobId)],
      },
      // The run's own status names the job; the note says whose request it is.
      what,
      options,
    );
    followed.push(application.id);
  }
  return followed;
}

/**
 * Tracks a multi-job Apply batch (including filtered bulk selections) as ONE
 * durable watch backed by a persisted result set, emitting concise progress
 * milestones and one completion summary directly in chat without user polling.
 */
export async function followApplicationBatch(input: {
  jobIds: readonly number[];
  session: BatchWatchingSession;
  what: string;
  label?: string;
  follow?: boolean;
}): Promise<{ batchId: string; trackedJobCount: number } | null> {
  const uniqueIds = [
    ...new Set(input.jobIds.filter((id) => Number.isSafeInteger(id) && id > 0)),
  ];
  if (uniqueIds.length === 0) return null;
  const itemIds = uniqueIds.map(String);
  const resultSet = await input.session.createResultSet({
    kind: "jobs",
    label: input.label ?? `Apply batch (${plural(uniqueIds.length, "job")})`,
    itemIds,
    source: "tool_query",
  });
  await input.session.watchRun(
    {
      kind: "apply_batch",
      id: resultSet.id,
      jobIds: itemIds,
    },
    input.what,
    input.follow ? { follow: true } : undefined,
  );
  return { batchId: resultSet.id, trackedJobCount: uniqueIds.length };
}

type ResumeWriteSession = Pick<
  AssistantToolContext["session"],
  "watchRun" | "createResultSet" | "saveResultSet"
>;
const resumeWritesByTurn = new WeakMap<
  ResumeWriteSession,
  Awaited<ReturnType<ResumeWriteSession["createResultSet"]>>
>();

/**
 * A resume the chat started writing (a level change or a rewrite) runs in
 * the background; the chat reports when it is written, as it does for a
 * search. Writes started in one turn share one watch, so writing three
 * resumes ends in one report rather than three.
 */
export async function followResumeWrites(input: {
  jobIds: readonly number[];
  session: ResumeWriteSession;
  what: string;
  follow?: boolean;
}): Promise<{ batchId: string; trackedJobCount: number } | null> {
  const ids = [
    ...new Set(input.jobIds.filter((id) => Number.isSafeInteger(id) && id > 0)),
  ].map(String);
  if (ids.length === 0) return null;
  const earlier = resumeWritesByTurn.get(input.session);
  const itemIds = [...new Set([...(earlier?.itemIds ?? []), ...ids])];
  const label = `Resumes being written (${plural(itemIds.length, "job")})`;
  let resultSet;
  if (earlier) {
    resultSet = { ...earlier, label, itemIds };
    await input.session.saveResultSet(resultSet);
  } else {
    resultSet = await input.session.createResultSet({
      kind: "jobs",
      label,
      itemIds,
      source: "tool_query",
    });
  }
  resumeWritesByTurn.set(input.session, resultSet);
  // The host merges a repeat watch of the same run into the first one.
  await input.session.watchRun(
    { kind: "apply_queue", id: resultSet.id, jobIds: itemIds },
    input.what,
    input.follow ? { follow: true } : undefined,
  );
  return { batchId: resultSet.id, trackedJobCount: itemIds.length };
}

/**
 * Tracks shortlisted jobs whose resumes are currently writing for an authorized
 * Apply request so the conversation continues automatically once resumes finish.
 */
export async function followResumePrepBatch(input: {
  jobIds: readonly number[];
  session: BatchWatchingSession;
  what: string;
  label?: string;
}): Promise<{ batchId: string; trackedJobCount: number } | null> {
  const uniqueIds = [
    ...new Set(input.jobIds.filter((id) => Number.isSafeInteger(id) && id > 0)),
  ];
  if (uniqueIds.length === 0) return null;
  const itemIds = uniqueIds.map(String);
  const resultSet = await input.session.createResultSet({
    kind: "jobs",
    label:
      input.label ??
      `Resume prep for Apply (${plural(uniqueIds.length, "job")})`,
    itemIds,
    source: "tool_query",
  });
  await input.session.watchRun(
    {
      kind: "apply_queue",
      id: resultSet.id,
      jobIds: itemIds,
    },
    input.what,
  );
  return { batchId: resultSet.id, trackedJobCount: uniqueIds.length };
}
