import type { AssistantRunRef } from "@nestor/contracts";
import type { AssistantHostPorts } from "../turns/tool-contracts";
import {
  describeApplicationStatus,
  type ApplicationRow,
} from "@nestor/contracts";
import { formatBreakdown, plural, type RunStatus } from "./run-watch-status";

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

export async function readApplyBatchStatus(
  ports: AssistantHostPorts,
  run: AssistantRunRef,
): Promise<RunStatus> {
  const numericIds = [
    ...new Set(
      run.jobIds.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0),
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
      summary: "The tracked applications in this batch are no longer recorded.",
      details: { batchId: run.id, total: 0 },
    };
  }
  const {
    active,
    sent,
    ready,
    needsYou,
    parked,
    awaitingApproval,
    unconfirmed,
    notSent,
  } = countApplicationLanes(rows);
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
    const milestone = applicationBatchMilestone({
      needsYou,
      total,
      settled,
      active,
      breakdown,
    });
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

function countApplicationLanes(rows: readonly ApplicationRow[]) {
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
  return {
    active,
    sent,
    ready,
    needsYou,
    parked,
    awaitingApproval,
    unconfirmed,
    notSent,
  };
}

function applicationBatchMilestone({
  needsYou,
  total,
  settled,
  active,
  breakdown,
}: {
  needsYou: number;
  total: number;
  settled: number;
  active: number;
  breakdown: string;
}) {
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
  return milestone;
}
