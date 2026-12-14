import type {
  ApplicationRow,
  AssistantRunRef,
  JobSearchStatus,
} from "@nestor/contracts";
import type { AssistantHostPorts } from "./ports";
import type { AssistantToolContext, AssistantToolResult } from "./tool-kit";
export interface RunStatus {
  jobIds?: string[];
  done: boolean;
  summary: string;
  details: unknown;
  pendingHandoffKey?: string;
  resultKey?: string;
}
/** Follow only the store row this conversation started, never all workspace runs. */
export async function readRunStatus(
  ports: AssistantHostPorts,
  run: AssistantRunRef,
): Promise<RunStatus> {
  if (run.kind === "discovery") {
    const status = await ports.readCommand("search_status", {});
    const search = status.search;
    return {
      done: !search || search.id !== run.id || search.state !== "running",
      summary: search ? `Search ${search.state}.` : "The search ended.",
      details: status,
    };
  }
  if (run.kind === "source_check") {
    const site = await ports.readCommand("get_site", { id: Number(run.id) });
    return {
      done: true,
      summary: site
        ? `Site check: ${site.health}.`
        : "The site is no longer saved.",
      details: site,
    };
  }
  const value = await ports.readCommand("get_application_details", {
    id: Number(run.id),
  });
  if (!value)
    return {
      done: true,
      summary: "The application is no longer recorded.",
      details: null,
    };
  const row = value.application;
  // Apply owns the scheduled check. Keep the conversation attached to
  // this job until the receipt arrives or the check is inconclusive.
  if (awaitingReceipt(row))
    return {
      done: false,
      summary: `${row.title} at ${row.company}: waiting for the automatic receipt check${row.receiptCheckAt ? " at " + row.receiptCheckAt : ""}.`,
      jobIds: [String(row.jobId)],
      details: value,
    };
  const waiting = row.state === "needs_you";
  const needs = waiting
    ? await ports.readCommand("application_needs", { id: row.id })
    : [];
  // A page check the person asked for is Apply's work until it claims and
  // reads this application's page; the wait before then is not a result.
  let checkPending = false;
  for (const need of needs) {
    if (checkPending || need.kind === "question") continue;
    const step = await ports.readCommand("get_need", { id: need.id });
    checkPending =
      step?.applications.some(
        (application) => application.id === row.id && application.checkPending,
      ) ?? false;
  }
  if (checkPending)
    return {
      done: false,
      summary: `${row.title} at ${row.company}: Apply has yet to check the page.`,
      jobIds: [String(row.jobId)],
      details: { ...value, needs },
    };
  const resultKey = `${row.attempt}:${row.state}:${row.updatedAt}`;
  return {
    done: !["queued", "running", "submitting"].includes(row.state),
    summary: `${row.title} at ${row.company}: ${waiting ? "waiting on the person" : row.state.replaceAll("_", " ")}.${needs.length ? " " + needs.map((need) => need.prompt).join("; ") : ""}${row.state === "uncertain" ? " Check the site; do not send again." : ""}`,
    jobIds: [String(row.jobId)],
    details: { ...value, needs, ...(row.state === "uncertain" ? { recovery: "Check the site and ask the person to record the outcome. Do not send again or change sending settings.", sendPermission: "blocked_until_person_checks_outcome" } : {}) },
    resultKey,
    ...(waiting
      ? {
          pendingHandoffKey: `${row.id}:${row.attempt}:${needs.map((need) => need.id).join(",")}`,
        }
      : {}),
  };
}

function awaitingReceipt(row: ApplicationRow): boolean {
  return row.state === "uncertain" && row.receiptCheckPending === true;
}

type WatchingSession = Pick<AssistantToolContext["session"], "watchRun">;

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
    if (
      !["queued", "running", "submitting"].includes(application.state) &&
      !awaitingReceipt(application)
    )
      continue;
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
