import {
  describeApplicationStatus,
  type ApplicationRow,
  type AssistantRunRef,
  type JobSearchStatus,
} from "@nestor/contracts";
import type { AssistantHostPorts } from "./tool-contracts";
import type { AssistantToolContext, AssistantToolResult } from "./tool-kit";

interface RunStatus {
  jobIds?: string[];
  done: boolean;
  summary: string;
  details: unknown;
  pendingHandoffKey?: string;
  resultKey?: string;
  /** Compact single-line live status shown while running without posting chat spam. */
  liveActivity?: string;
  /** Deduplicated milestone notice posted directly to chat while a large batch runs. */
  milestone?: { key: string; text: string };
}

function plural(
  count: number,
  singular: string,
  pluralWord = `${singular}s`,
): string {
  return `${count} ${count === 1 ? singular : pluralWord}`;
}

function formatBreakdown(
  parts: readonly (readonly [number, string])[],
): string {
  return parts
    .filter(([count]) => count > 0)
    .map(([count, label]) => `${count} ${label}`)
    .join(", ");
}

async function readApplicationsByJobIds(
  ports: AssistantHostPorts,
  jobIds: readonly number[],
): Promise<ApplicationRow[]> {
  const rows: ApplicationRow[] = [];
  for (let offset = 0; offset < jobIds.length; offset += 200) {
    const chunk = await ports.readCommand("applications_for_jobs", {
      jobIds: jobIds.slice(offset, offset + 200),
    });
    rows.push(...chunk);
  }
  return rows;
}

/** Follow only the store row(s) this conversation started, never all workspace runs. */
export async function readRunStatus(
  ports: AssistantHostPorts,
  run: AssistantRunRef,
): Promise<RunStatus> {
  if (run.kind === "discovery") {
    const status = await ports.readCommand("search_status", {});
    const search = status.search;
    const running =
      Boolean(search) && search!.id === run.id && search!.state === "running";
    if (running && search) {
      const doneSites = search.sourcesDone ?? 0;
      const totalSites = search.sourcesTotal ?? 0;
      const added = search.added ?? 0;
      const liveActivity =
        totalSites > 0
          ? `Searching job sites: ${doneSites}/${totalSites} checked${added > 0 ? ` · ${added} new found` : ""}`
          : "Searching job sites…";
      const milestone =
        totalSites >= 6 &&
        doneSites >= Math.ceil(totalSites / 2) &&
        doneSites < totalSites
          ? {
              key: "search_half",
              text: `Search progress: ${doneSites} of ${totalSites} sites checked (${plural(added, "new job")} found so far).`,
            }
          : undefined;
      return {
        done: false,
        summary: `Search running (${doneSites}/${totalSites} sites).`,
        details: status,
        liveActivity,
        ...(milestone ? { milestone } : {}),
      };
    }
    const doneSites = search?.sourcesDone ?? 0;
    const totalSites = search?.sourcesTotal ?? 0;
    const added = search?.added ?? 0;
    const summary = search
      ? totalSites > 0
        ? `Search ${search.state}: ${doneSites} of ${totalSites} sites checked, ${plural(added, "new job")} found.`
        : `Search ${search.state}.`
      : "The search ended.";
    return {
      done: true,
      summary,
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
  if (run.kind === "apply_batch") {
    const numericIds = [
      ...new Set(
        run.jobIds
          .map(Number)
          .filter((id) => Number.isSafeInteger(id) && id > 0),
      ),
    ];
    if (numericIds.length === 0) {
      return {
        done: true,
        summary: "Apply batch has no tracked applications.",
        details: null,
      };
    }
    const rows = await readApplicationsByJobIds(ports, numericIds);
    const total = rows.length;
    if (total === 0) {
      return {
        done: true,
        summary:
          "The tracked applications in this batch are no longer recorded.",
        details: { batchId: run.id, total: 0 },
      };
    }
    // Count each application once, by where it stands. Apply's own work is
    // the working lane; everything else has settled for now.
    let active = 0;
    let sent = 0;
    let ready = 0;
    let needsYou = 0;
    let parked = 0;
    let awaitingApproval = 0;
    let unconfirmed = 0;
    const notSent = new Map<string, number>();
    for (const row of rows) {
      const { lane } = row.status;
      if (lane === "working") active += 1;
      else if (lane === "sent") sent += 1;
      else if (lane === "ready") ready += 1;
      else if (lane === "needs_you") needsYou += 1;
      else if (lane === "parked") parked += 1;
      else if (lane === "awaiting_approval") awaitingApproval += 1;
      else if (lane === "unconfirmed") unconfirmed += 1;
      else {
        const label = describeApplicationStatus(row.status).label.toLowerCase();
        notSent.set(label, (notSent.get(label) ?? 0) + 1);
      }
    }
    const settled = total - active;
    const breakdown = formatBreakdown([
      [sent, "sent"],
      [ready, "ready to send"],
      [needsYou, "waiting on you"],
      [unconfirmed, "to check on the site"],
      [awaitingApproval, "awaiting resume approval"],
      [parked, "parked"],
      ...[...notSent].map(([label, count]) => [count, label] as const),
    ]);
    const counts = {
      total,
      active,
      settled,
      sent,
      ready,
      needsYou,
      unconfirmed,
      awaitingApproval,
      parked,
      notSent: Object.fromEntries(notSent),
    };
    const attentionRows = rows
      .filter(
        ({ status }) =>
          status.lane === "needs_you" ||
          status.lane === "ready" ||
          status.lane === "unconfirmed" ||
          status.lane === "awaiting_approval" ||
          status.reason === "failed" ||
          status.reason === "checked_not_sent",
      )
      .slice(0, 25);
    const attentionNeeds =
      active === 0
        ? new Map(
            await Promise.all(
              attentionRows
                .filter((row) => row.status.lane === "needs_you")
                .slice(0, 12)
                .map(async (row) => {
                  const needs = await Promise.resolve()
                    .then(() =>
                      ports.readCommand("application_needs", { id: row.id }),
                    )
                    .catch(() => []);
                  return [
                    row.id,
                    needs.map((need) => ({
                      id: need.id,
                      kind: need.kind,
                      prompt: need.prompt,
                      options: need.options,
                    })),
                  ] as const;
                }),
            ),
          )
        : null;
    const attention = attentionRows.map((row) => {
      const needs = attentionNeeds?.get(row.id);
      return {
        applicationId: row.id,
        jobId: row.jobId,
        title: row.title,
        company: row.company,
        status: describeApplicationStatus(row.status).label,
        lane: row.status.lane,
        reason: row.status.reason,
        ...(row.error ? { error: row.error } : {}),
        ...(needs && needs.length > 0 ? { needs } : {}),
      };
    });
    if (active > 0) {
      const liveActivity = `Applying (${settled}/${total} settled${breakdown ? `: ${breakdown}` : ""}; ${active} running)`;
      let milestone: RunStatus["milestone"];
      if (needsYou > 0) {
        const bucket = needsYou === 1 ? "first" : needsYou >= 3 ? "3plus" : "2";
        milestone = {
          key: `batch_needs_you:${bucket}`,
          text: `Apply batch update (${settled}/${total} settled): ${breakdown}; ${active} still running. Check Needs you for steps waiting on you.`,
        };
      } else if (total >= 20 && settled >= 10) {
        const stepBucket = Math.floor(settled / 10) * 10;
        milestone = {
          key: `batch_step:${stepBucket}`,
          text: `Apply batch progress (${settled}/${total} settled): ${breakdown}; ${active} still running.`,
        };
      } else if (total >= 4 && settled >= Math.ceil(total / 2)) {
        milestone = {
          key: "batch_half",
          text: `Apply batch progress (${settled}/${total} settled): ${breakdown}; ${active} still running.`,
        };
      }
      return {
        done: false,
        jobIds: numericIds.map(String),
        summary: liveActivity,
        details: { batchId: run.id, counts, attention },
        liveActivity,
        ...(milestone ? { milestone } : {}),
      };
    }
    return {
      done: true,
      jobIds: numericIds.map(String),
      summary: `Apply batch finished (${plural(total, "job")}): ${breakdown || "all settled"}.`,
      details: { batchId: run.id, counts, attention },
    };
  }
  if (run.kind === "apply_queue") {
    const numericIds = [
      ...new Set(
        run.jobIds
          .map(Number)
          .filter((id) => Number.isSafeInteger(id) && id > 0),
      ),
    ];
    if (numericIds.length === 0) {
      return {
        done: true,
        summary: "No resumes left waiting in this batch.",
        details: null,
      };
    }
    const readyToApplyJobIds: number[] = [];
    const needsApprovalJobIds: number[] = [];
    const failedJobs: {
      jobId: number;
      title: string;
      company: string;
      error: string | null;
    }[] = [];
    let writing = 0;
    for (let offset = 0; offset < numericIds.length; offset += 20) {
      const batch = await Promise.all(
        numericIds
          .slice(offset, offset + 20)
          .map((jobId) =>
            ports.readCommand("get_resume", { jobId }).catch(() => null),
          ),
      );
      for (const entry of batch) {
        if (!entry?.resume) continue;
        const { job, resume } = entry;
        if (resume.state === "queued" || resume.state === "writing") {
          writing += 1;
        } else if (resume.state === "ready") {
          if (resume.level === "aggressive" && !resume.approvedAt) {
            needsApprovalJobIds.push(job.id);
          } else {
            readyToApplyJobIds.push(job.id);
          }
        } else if (resume.state === "failed") {
          failedJobs.push({
            jobId: job.id,
            title: job.title,
            company: job.company,
            error: resume.error ?? null,
          });
        }
      }
    }
    const total = numericIds.length;
    const finished = total - writing;
    if (writing > 0) {
      const liveActivity = `Preparing resumes (${finished}/${total} ready; ${writing} writing)`;
      const milestone =
        total >= 4 && finished >= Math.ceil(total / 2)
          ? {
              key: "resume_half",
              text: `Resume prep progress (${finished}/${total} finished): ${readyToApplyJobIds.length} ready for Apply${failedJobs.length ? `, ${failedJobs.length} failed` : ""}; ${writing} still writing.`,
            }
          : undefined;
      return {
        done: false,
        jobIds: numericIds.map(String),
        summary: liveActivity,
        details: {
          kind: "resume_prep",
          batchId: run.id,
          total,
          writing,
          readyToApplyCount: readyToApplyJobIds.length,
          needsApprovalCount: needsApprovalJobIds.length,
          failedCount: failedJobs.length,
        },
        liveActivity,
        ...(milestone ? { milestone } : {}),
      };
    }
    const breakdown = formatBreakdown([
      [readyToApplyJobIds.length, "ready for Apply"],
      [
        needsApprovalJobIds.length,
        "Aggressive awaiting your approval in Shortlisted",
      ],
      [failedJobs.length, "failed"],
    ]);
    return {
      done: true,
      jobIds: numericIds.map(String),
      summary: `Resumes finished writing (${plural(total, "job")}): ${breakdown || "none ready"}.`,
      details: {
        kind: "resume_prep",
        batchId: run.id,
        total,
        readyToApplyJobIds,
        needsApprovalJobIds,
        failedJobs: failedJobs.slice(0, 20),
      },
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
  const words = describeApplicationStatus(row.status);
  // Apply owns the scheduled check. Keep the conversation attached to
  // this job until the receipt arrives or the check is inconclusive.
  if (awaitingReceipt(row))
    return {
      done: false,
      summary: `${row.title} at ${row.company}: waiting for the automatic receipt check${row.receiptCheckAt ? " at " + row.receiptCheckAt : ""}.`,
      liveActivity: `${row.title} at ${row.company}: waiting for receipt check`,
      jobIds: [String(row.jobId)],
      details: value,
    };
  const waiting = row.status.lane === "needs_you";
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
      liveActivity: `${row.title} at ${row.company}: checking page`,
      jobIds: [String(row.jobId)],
      details: { ...value, needs },
    };
  const resultKey = `${row.attempt}:${row.status.reason}:${row.updatedAt}`;
  // Apply still has it: the run is done only once it leaves the working lane.
  const activeSingle = row.status.lane === "working";
  const unconfirmed = row.status.lane === "unconfirmed";
  return {
    done: !activeSingle,
    ...(activeSingle
      ? {
          liveActivity: `${row.title} at ${row.company}: ${words.label.toLowerCase()}`,
        }
      : {}),
    summary: `${row.title} at ${row.company}: ${waiting ? "waiting on the person" : words.label.toLowerCase()}.${needs.length ? " " + needs.map((need) => need.prompt).join("; ") : ""}${unconfirmed ? " Check the site; do not send again." : waiting || activeSingle ? "" : ` ${words.hint}`}`,
    jobIds: [String(row.jobId)],
    details: {
      ...value,
      needs,
      ...(unconfirmed
        ? {
            recovery:
              "Check the site and ask the person to record the outcome. Do not send again or change sending settings.",
            sendPermission: "blocked_until_person_checks_outcome",
          }
        : {}),
    },
    resultKey,
    ...(waiting
      ? {
          pendingHandoffKey: `${row.id}:${row.attempt}:${needs.map((need) => need.id).join(",")}`,
        }
      : {}),
  };
}

/** Nestor itself is still checking this send, or finishing its emailed code step. */
function awaitingReceipt(row: ApplicationRow): boolean {
  return (
    row.status.reason === "checking_send" || row.status.reason === "email_code"
  );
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
