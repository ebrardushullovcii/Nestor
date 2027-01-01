import type { ActivityFeed } from "@nestor/contracts";
import { NESTOR_REQUEST_REJECTED_MESSAGE } from "@nestor/contracts";

import {
  EXCLUSION_KIND_LABEL,
  LEVEL_HINT,
  LEVEL_LABEL,
  POSTING_LABEL,
} from "../shared/resume/resume-format";
import { savedJobHref } from "../shared/navigation/job-finder-route-hrefs";

import type { ActivityItem, ActivityStatus } from "./activity-item-type";
import { plainDetail, tone } from "./activity-copy";

type ResumeActivity = ActivityFeed["resumes"][number];

function resumeFailureWords(resume: ResumeActivity) {
  const failedBadge = resume.recoverableRead
    ? "Posting unverified"
    : resume.postingResult
      ? resume.postingResult.category === "person_exclusion" &&
        resume.postingResult.exclusionKind
        ? EXCLUSION_KIND_LABEL[resume.postingResult.exclusionKind]
        : POSTING_LABEL[resume.postingResult.category]
      : resume.failure?.kind === "ai_access"
        ? "AI access paused"
        : "Writing failed";
  const failedDetail = resume.recoverableRead
    ? plainDetail(resume.error, "The posting could not be verified")
    : resume.postingResult
      ? plainDetail(resume.postingResult.reason || resume.error, failedBadge)
      : resume.failure?.kind === "ai_access"
        ? plainDetail(resume.error, "AI access paused")
        : plainDetail(resume.error, "Resume writing failed");

  return { failedBadge, failedDetail };
}

export function resumeActivityItem(
  resume: ResumeActivity,
  aiAccessPaused: boolean | undefined,
  id: string,
): ActivityItem {
  const parked =
    resume.state === "queued" &&
    resume.error === NESTOR_REQUEST_REJECTED_MESSAGE;
  const queuedForAccess =
    resume.state === "queued" && !parked && aiAccessPaused;
  const isPostingVerdict =
    resume.state === "failed" &&
    !resume.recoverableRead &&
    Boolean(resume.postingResult);
  // Writing refused by the AI account starts again by itself once access
  // returns (resume-service retries refused writes): waiting, not failed.
  const accessWaiting =
    resume.state === "failed" &&
    !resume.recoverableRead &&
    !resume.postingResult &&
    resume.failure?.kind === "ai_access";
  // Original sends the imported file itself: nothing was written.
  const original = resume.original === true && resume.state !== "failed";
  const status: ActivityStatus =
    resume.state === "ready"
      ? "done"
      : resume.state === "queued" || accessWaiting
        ? "waiting"
        : isPostingVerdict
          ? "stopped"
          : resume.state === "failed"
            ? "failed"
            : "running";
  const { failedBadge, failedDetail } = resumeFailureWords(resume);
  const ready = resume.state === "ready";
  const detail = resumeActivityDetail({
    resume,
    queuedForAccess,
    original,
    failedDetail,
  });
  const badge = resumeActivityBadge({
    resume,
    queuedForAccess,
    parked,
    original,
    failedBadge,
  });
  return {
    id,
    kind: "resume",
    status,
    title: resume.title,
    detail: `${resume.company} · ${detail}`,
    badge,
    // A written resume still waits for review, where Shortlisted shows it as neutral "To review".
    tone: ready
      ? resume.needsApproval
        ? "warning"
        : "neutral"
      : accessWaiting || queuedForAccess
        ? "warning"
        : tone(status),
    href: savedJobHref(resume.jobId, resume.stage),
    at: resume.at,
  };
}

function resumeActivityDetail({
  resume,
  queuedForAccess,
  original,
  failedDetail,
}: {
  resume: ResumeActivity;
  queuedForAccess: boolean | undefined;
  original: boolean;
  failedDetail: string;
}) {
  return queuedForAccess
    ? "Will write the resume when AI access returns"
    : original
      ? LEVEL_HINT.original.replace(/\.$/u, "")
      : resume.state === "queued"
        ? "Resume waiting to be written"
        : resume.state === "writing"
          ? "Writing the resume"
          : resume.state === "ready"
            ? resume.needsApproval
              ? "Aggressive draft ready — review and approve before applying"
              : "Resume written"
            : failedDetail;
}

function resumeActivityBadge({
  resume,
  queuedForAccess,
  parked,
  original,
  failedBadge,
}: {
  resume: ResumeActivity;
  queuedForAccess: boolean | undefined;
  parked: boolean;
  original: boolean;
  failedBadge: string;
}) {
  return queuedForAccess
    ? "AI access paused"
    : parked
      ? "Paused"
      : original
        ? LEVEL_LABEL.original
        : resume.state === "queued"
          ? "Waiting"
          : resume.state === "writing"
            ? "Writing"
            : resume.state === "ready"
              ? resume.needsApproval
                ? "Needs approval"
                : "Written"
              : failedBadge;
}
