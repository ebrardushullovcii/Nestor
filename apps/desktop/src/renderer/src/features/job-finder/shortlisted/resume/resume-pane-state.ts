import type {
  ShortlistedApplication,
  JobDetail,
  ResumeDraft,
  EmployerNeedsYouSummary,
} from "@nestor/contracts";
import type { PaneSnapshot } from "./resume-pane-model";
import type { useProfileResumeDefaults } from "./loading/use-profile-resume-defaults";
import type { StoredResume, ResumeLevel } from "@nestor/contracts";
import { applyFailureLine } from "../../shared/notices/apply-failure";
import type { StopReason } from "../job/application-stop-reason";
import { aiAccessStep } from "../../shared/notices/ai-access-wait";
import { resumeFailureNoticeKey } from "./notices/resume-failure-notice";
import {
  applyFailed,
  shortlistedBadge,
  LEVEL_LABEL,
} from "../../shared/resume/resume-format";

export function describePaneApplication({
  effectiveApplication,
  job,
  displayed,
}: {
  effectiveApplication: ShortlistedApplication | null;
  job: JobDetail | null;
  displayed: PaneSnapshot | null;
}) {
  const failedApply = applyFailed(effectiveApplication)
    ? effectiveApplication
    : null;
  // Waiting for AI access is Apply's own wait, not a failure to explain.
  const waitingForAi = Boolean(
    effectiveApplication && aiAccessStep(effectiveApplication.reason),
  );
  const hasJobFinderApi = Boolean(
    (window.nestor as Partial<typeof window.nestor> | undefined)?.jobFinder
      ?.applicationsForJobs,
  );
  const stopReason: StopReason | null =
    job && !waitingForAi && (failedApply || effectiveApplication === null)
      ? (displayed?.stopReason ??
        (!hasJobFinderApi && failedApply
          ? { state: "failed", text: applyFailureLine(failedApply.reason) }
          : null))
      : null;

  return { failedApply, waitingForAi, stopReason };
}

export function describeApprovalWait({
  needsAggressiveApproval,
  effectiveApplication,
}: {
  needsAggressiveApproval: boolean;
  effectiveApplication: ShortlistedApplication | null;
}) {
  // The application keeps its questions or its place in line until then.
  const waitingForApproval =
    needsAggressiveApproval &&
    (effectiveApplication?.lane === "awaiting_approval" ||
      effectiveApplication?.lane === "needs_you" ||
      effectiveApplication?.lane === "parked");

  return { waitingForApproval };
}

interface DescribeResumeStateInput {
  displayed: PaneSnapshot;
  ready: boolean;
  needsAggressiveApproval: boolean;
  resume: StoredResume | null;
  effectiveApplication: ShortlistedApplication | null;
  failedApply: ShortlistedApplication | null;
  unwritten: boolean;
  profileDefaults: ReturnType<typeof useProfileResumeDefaults>;
  regeneratingJobId: number | null;
  job: JobDetail;
  pendingLevel: ResumeLevel | null;
  draft: ResumeDraft | null;
  showChanges: boolean;
  expandedReview: string | null;
  reviewKey: string;
  level: ResumeLevel | null;
  waitingForApproval: boolean;
}

export function describeResumeState({
  displayed,
  ready,
  needsAggressiveApproval,
  resume,
  effectiveApplication,
  failedApply,
  unwritten,
  profileDefaults,
  regeneratingJobId,
  job,
  pendingLevel,
  draft,
  showChanges,
  expandedReview,
  reviewKey,
  level,
  waitingForApproval,
}: DescribeResumeStateInput) {
  const canApply = displayed.canApply ?? (ready && !needsAggressiveApproval);
  const postingResult =
    resume?.state === "failed" ? resume.postingResult : undefined;
  const recoverableRead = resume?.state === "failed" && resume.recoverableRead;
  const applyHasTakenOver =
    recoverableRead && effectiveApplication && !failedApply;
  const paused = resume?.state === "queued" && Boolean(resume.error);
  const onDemand =
    unwritten &&
    !paused &&
    (canApply || profileDefaults.writeOnShortlist === false);
  // The same badge the job's row shows in the list beside it: one job, one
  // status, whichever of the two the person is looking at.
  const status = shortlistedBadge(
    {
      application: effectiveApplication,
      resume,
      endedLabel: displayed.endedLabel,
    },
    canApply,
    onDemand,
  );
  const { isRegeneratingWithNote, writing, reviewing } = describeWriting({
    job,
    regeneratingJobId,
    pendingLevel,
    draft,
    unwritten,
    paused,
    onDemand,
    effectiveApplication,
    resume,
    showChanges,
    expandedReview,
    reviewKey,
  });
  const shownLevel = pendingLevel ?? level;
  const resumeName = shownLevel
    ? `${LEVEL_LABEL[shownLevel]} resume`
    : "resume";
  const writingLabel = resumeWritingLabel(
    resume,
    isRegeneratingWithNote,
    pendingLevel,
    resumeName,
  );
  // Approve once the page is written; while it is written the button stays
  // an outlined, disabled one, never a filled one that looks ready.
  const canApprove = ready && !writing;
  const { staleReason, staleQueued, cannotApproveTitle } = describeStaleResume({
    resume,
    draft,
    writing,
    paused,
    effectiveApplication,
    waitingForApproval,
  });

  return {
    canApply,
    postingResult,
    recoverableRead,
    applyHasTakenOver,
    paused,
    onDemand,
    status,
    isRegeneratingWithNote,
    writing,
    reviewing,
    shownLevel,
    resumeName,
    writingLabel,
    canApprove,
    staleReason,
    staleQueued,
    cannotApproveTitle,
  };
}

interface ResumePaneNoticeKeysInput {
  effectiveEmployerNeedsYou: EmployerNeedsYouSummary | null;
  job: JobDetail;
  draft: ResumeDraft | null;
  resume: StoredResume | null;
  staleReason: string | null;
  writeRequested: number | null;
  effectiveApplication: ShortlistedApplication | null;
  displayed: PaneSnapshot;
}

export function resumePaneNoticeKeys({
  effectiveEmployerNeedsYou,
  job,
  draft,
  resume,
  staleReason,
  writeRequested,
  effectiveApplication,
  displayed,
}: ResumePaneNoticeKeysInput) {
  const employerNeedsYou = effectiveEmployerNeedsYou;
  // Each notice's key names what it says now (see resume-notice-dismissal):
  // closing one hides only that notice, and a changed one shows again.
  const employerNoticeKey = employerNeedsYou
    ? JSON.stringify([
        "employer-needs-you",
        job.id,
        employerNeedsYou.employerKey,
        employerNeedsYou.openTaskCount,
        employerNeedsYou.waitingApplicationCount,
      ])
    : null;
  const staleNoticeKey = JSON.stringify([
    "stale",
    job.id,
    draft?.id ?? null,
    resume?.updatedAt ?? null,
    staleReason,
    writeRequested === job.id,
  ]);
  const aggressiveNoticeKey = JSON.stringify([
    "aggressive-approval",
    job.id,
    draft?.id ?? null,
    resume?.updatedAt ?? null,
    effectiveApplication?.reason ?? null,
  ]);
  const loadErrorKey = displayed.loadError
    ? JSON.stringify(["load-error", job.id, displayed.loadError])
    : null;
  const failureNoticeKey = resumeFailureNoticeKey(resume);

  return {
    employerNeedsYou,
    aggressiveNoticeKey,
    employerNoticeKey,
    staleNoticeKey,
    failureNoticeKey,
    loadErrorKey,
  };
}

function resumeWritingLabel(
  resume: StoredResume | null,
  isRegeneratingWithNote: boolean,
  pendingLevel: ResumeLevel | null,
  resumeName: string,
) {
  return resume?.providerWaiting
    ? "Waiting for the AI provider"
    : isRegeneratingWithNote
      ? "Rewriting with your note…"
      : pendingLevel !== null
        ? pendingLevel === "original"
          ? "Switching to your original resume"
          : `Rewriting the ${LEVEL_LABEL[pendingLevel]} resume…`
        : resume?.state === "queued" || !resume
          ? `Waiting to write the ${resumeName}`
          : `Writing the ${resumeName}…`;
}

function describeStaleResume({
  resume,
  draft,
  writing,
  paused,
  effectiveApplication,
  waitingForApproval,
}: Pick<
  DescribeResumeStateInput,
  "resume" | "draft" | "effectiveApplication" | "waitingForApproval"
> & { writing: boolean; paused: boolean }) {
  const staleReason =
    resume?.state === "queued" ? (draft?.staleReason ?? null) : null;
  const staleQueued =
    resume?.state === "queued" &&
    !writing &&
    !paused &&
    (Boolean(staleReason) || Boolean(draft)) &&
    (!effectiveApplication || waitingForApproval);
  const cannotApproveTitle =
    resume?.state === "failed"
      ? "Recheck or rewrite this resume before approving"
      : staleQueued
        ? "Write a fresh resume before approving this draft"
        : paused
          ? "Resume writing is paused — retry before approving"
          : "You can approve it once the page is written";
  return { staleReason, staleQueued, cannotApproveTitle };
}

function describeWriting({
  job,
  regeneratingJobId,
  pendingLevel,
  draft,
  unwritten,
  paused,
  onDemand,
  effectiveApplication,
  resume,
  showChanges,
  expandedReview,
  reviewKey,
}: Pick<
  DescribeResumeStateInput,
  | "job"
  | "regeneratingJobId"
  | "pendingLevel"
  | "draft"
  | "unwritten"
  | "effectiveApplication"
  | "resume"
  | "showChanges"
  | "expandedReview"
  | "reviewKey"
> & { paused: boolean; onDemand: boolean }) {
  const isRegeneratingWithNote = regeneratingJobId === job.id;
  // Being written (or rewritten at another level): show the skeleton when an
  // active write/level switch is running, or when waiting to write a first
  // draft with no existing draft for this level yet.
  const writing =
    pendingLevel !== null ||
    isRegeneratingWithNote ||
    (!draft && unwritten && !paused && !onDemand && !effectiveApplication) ||
    resume?.state === "writing";
  const reviewing = Boolean(
    showChanges && draft && !writing && expandedReview === reviewKey,
  );
  return { isRegeneratingWithNote, writing, reviewing };
}
