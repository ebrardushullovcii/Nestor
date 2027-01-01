import type { AssistantRunRef } from "@nestor/contracts";
import type { AssistantHostPorts } from "../turns/tool-contracts";
import { formatBreakdown, plural, type RunStatus } from "./run-watch-status";

export async function readResumePrepStatus(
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
