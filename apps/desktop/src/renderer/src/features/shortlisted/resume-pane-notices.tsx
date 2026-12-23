import {
  APPLICATION_STATUS_WORDS,
  type EmployerNeedsYouSummary,
  type JobDetail,
  type ResumeDraft,
  type ResumeLevel,
  type ShortlistedApplication,
  type StoredResume,
} from "@nestor/contracts";

import { Button } from "@renderer/components/ui/button";
import { plainBrowserFailureText } from "@renderer/features/job-finder/lib/describe-failure";
import { STOP_LABEL, type StopReason } from "./application-stop-reason";
import type { CompactNoteItem } from "./compact-note";
import {
  describeResumeFailure,
  EXCLUSION_KIND_LABEL,
  LEVEL_LABEL,
  POSTING_LABEL,
} from "./resume-format";
import { ResumeNoticeDismissButton } from "./resume-notice-dismissal";

export interface BuildResumeNoticeItemsInput {
  job: JobDetail;
  resume: StoredResume | null;
  draft: ResumeDraft | null;
  level: ResumeLevel | null;
  ready: boolean;
  writing: boolean;
  reviewing: boolean;
  paused: boolean;
  onDemand: boolean;
  busy: boolean;
  applying: boolean;
  canApply: boolean;
  showChanges: boolean;
  needsAggressiveApproval: boolean;
  waitingForApproval: boolean;
  failedApply: ShortlistedApplication | null;
  /** Apply is waiting for AI access; the application's status says why. */
  waitingForAi: boolean;
  stopReason: StopReason | null;
  application: ShortlistedApplication | null;
  applyHasTakenOver: boolean;
  employerNeedsYou: EmployerNeedsYouSummary | null;
  eligibilityNote: string | null;
  staleQueued: boolean;
  staleReason: string | null;
  writeRequestedForJob: boolean;
  loadError: string | null;
  isDismissed: (key: string | null) => boolean;
  dismiss: (key: string) => void;
  aggressiveNoticeKey: string;
  employerNoticeKey: string | null;
  staleNoticeKey: string;
  failureNoticeKey: string | null;
  loadErrorKey: string | null;
  onChooseChanges: () => void;
  onOpenNeedsYouEmployer: (company: string) => void;
  onOpenNeedsYou: () => void;
  onOpenAiSettings: () => void;
  onRequestResume: () => void;
  onRestorePrevious?: (() => void) | undefined;
  onRefresh: () => void;
}

/**
 * Builds the prioritized list of compact notes shown above the resume paper.
 * Ordered so the most actionable item leads the single-line summary bar while
 * secondary notes stay cleanly reachable via `+N more`.
 */
export function buildResumeNoticeItems(
  input: BuildResumeNoticeItemsInput,
): CompactNoteItem[] {
  const {
    job,
    resume,
    draft,
    level,
    ready,
    writing,
    reviewing,
    paused,
    onDemand,
    busy,
    applying,
    canApply,
    showChanges,
    needsAggressiveApproval,
    waitingForApproval,
    failedApply,
    waitingForAi,
    stopReason,
    application,
    applyHasTakenOver,
    employerNeedsYou,
    eligibilityNote,
    staleQueued,
    staleReason,
    writeRequestedForJob,
    loadError,
    isDismissed,
    dismiss,
    aggressiveNoticeKey,
    employerNoticeKey,
    staleNoticeKey,
    failureNoticeKey,
    loadErrorKey,
  } = input;

  const items: CompactNoteItem[] = [];

  if (
    needsAggressiveApproval &&
    ready &&
    draft &&
    !writing &&
    !reviewing &&
    (!application || waitingForApproval || failedApply) &&
    !isDismissed(aggressiveNoticeKey)
  ) {
    const aggressiveTail = `${
      showChanges
        ? "Approval covers only this version; edits and rewrites clear it."
        : "Check the assumptions and edit or remove anything inaccurate. Approval covers only this version; edits and rewrites clear it."
    }${
      waitingForApproval
        ? application?.lane === "needs_you" || application?.lane === "parked"
          ? " Your application will keep its place in Needs you."
          : " Apply will continue with this file once you approve it."
        : ""
    }`;
    items.push({
      id: `aggressive:${job.id}`,
      label: "Review this Aggressive draft before applying.",
      text: aggressiveTail,
      tone: "warning",
      role: "status",
      dataAttributes: {
        "data-aggressive-approval-banner": "",
        ...(showChanges ? { "data-aggressive-approval-compact": "true" } : {}),
      },
      action: !showChanges ? (
        <Button
          onClick={input.onChooseChanges}
          size="xs"
          variant="outline"
        >
          Show assumptions
        </Button>
      ) : undefined,
      dismiss: (
        <ResumeNoticeDismissButton
          label="Aggressive review notice"
          onDismiss={() => dismiss(aggressiveNoticeKey)}
        />
      ),
    });
  }

  if (waitingForAi && application) {
    items.push({
      id: `ai:${job.id}`,
      label: "Apply paused",
      subject: "why Apply is waiting",
      text: APPLICATION_STATUS_WORDS[application.reason].hint,
      tone: "neutral",
      role: "status",
    });
  } else if (stopReason?.text) {
    items.push({
      id: `stop:${job.id}`,
      label: STOP_LABEL[stopReason.state],
      subject: "why Apply stopped",
      text: stopReason.text,
      tone: stopReason.state === "failed" ? "critical" : "neutral",
      role: "status",
      dataAttributes: { "data-apply-failed": "" },
    });
  }

  if (employerNeedsYou && !isDismissed(employerNoticeKey)) {
    const taskWord = employerNeedsYou.openTaskCount === 1 ? "item" : "items";
    const appWord =
      employerNeedsYou.waitingApplicationCount === 1
        ? "application"
        : "applications";
    const employerLabel = `${employerNeedsYou.company} has ${employerNeedsYou.openTaskCount.toLocaleString()} Needs you ${taskWord}`;
    const employerDetail = `Blocking ${employerNeedsYou.waitingApplicationCount.toLocaleString()} sibling ${appWord}. Answering once in Needs you reuses across sibling postings.`;
    items.push({
      id: `employer:${job.id}`,
      label: employerLabel,
      text: employerDetail,
      tone: "warning",
      role: "status",
      dataAttributes: {
        "data-employer-needs-you-callout": employerNeedsYou.employerKey,
      },
      action: (
        <Button
          onClick={() => input.onOpenNeedsYouEmployer(employerNeedsYou.company)}
          size="xs"
          variant="outline"
        >
          Open in Needs you
        </Button>
      ),
      dismiss: (
        <ResumeNoticeDismissButton
          label="this employer’s Needs you notice"
          onDismiss={() => dismiss(employerNoticeKey!)}
        />
      ),
    });
  }

  if (staleQueued && !isDismissed(staleNoticeKey)) {
    const staleText = writeRequestedForJob
      ? "Fresh resume requested. You can review and approve it here when it’s ready."
      : staleReason
        ? `${staleReason} ${
            level === "aggressive"
              ? "Write a fresh Aggressive draft to review and approve before applying."
              : onDemand
                ? "Showing your previous draft. Write a fresh draft now, or let Apply refresh it on demand."
                : "Showing your previous draft while a fresh rewrite waits in queue."
          }`
        : level === "aggressive"
          ? "This Aggressive draft is out of date and needs a fresh write and approval before applying."
          : onDemand
            ? "This draft is out of date. Write a fresh resume now, or let Apply refresh it on demand."
            : "Showing your previous draft while a fresh rewrite waits in queue.";
    items.push({
      id: `stale:${job.id}`,
      label: "Out-of-date draft",
      text: staleText,
      tone: "warning",
      role: "status",
      dataAttributes: { "data-resume-stale-banner": "" },
      action: !writeRequestedForJob ? (
        <Button
          disabled={busy || applying}
          onClick={input.onRequestResume}
          size="xs"
          variant="outline"
        >
          Write fresh resume
        </Button>
      ) : undefined,
      dismiss: (
        <ResumeNoticeDismissButton
          label="out-of-date resume notice"
          onDismiss={() => dismiss(staleNoticeKey)}
        />
      ),
    });
  }

  // When an existing draft is rendered alongside a failed/paused refresh or
  // interrupted posting verification, keep the notice compact above the paper
  // instead of hiding the resume behind a full-pane error block.
  if (
    draft &&
    resume &&
    !applyHasTakenOver &&
    !isDismissed(failureNoticeKey) &&
    (resume.state === "failed" || (paused && Boolean(resume.error)))
  ) {
    const failureNote = buildCompactFailureNotice({
      resume,
      busy: busy || applying,
      canApply,
      hasApplication: Boolean(application),
      onOpenAiSettings: input.onOpenAiSettings,
      onOpenNeedsYou: input.onOpenNeedsYou,
      onRestorePrevious: input.onRestorePrevious,
      onDismiss: failureNoticeKey
        ? () => dismiss(failureNoticeKey)
        : undefined,
    });
    if (failureNote) items.push(failureNote);
  }

  if (eligibilityNote) {
    items.push({
      id: `eligibility:${job.id}`,
      label: "Work eligibility",
      subject: "the work eligibility note",
      text: eligibilityNote,
      tone: "neutral",
      dataAttributes: { "data-shortlist-eligibility": "" },
    });
  }

  if (loadError && !isDismissed(loadErrorKey)) {
    items.push({
      id: `load-error:${job.id}`,
      label: "Couldn’t refresh resume",
      text: "What you see, and any typing, is kept.",
      tone: "warning",
      role: "status",
      dataAttributes: { "data-resume-load-error": "" },
      action: (
        <Button
          onClick={input.onRefresh}
          size="xs"
          variant="outline"
        >
          Retry
        </Button>
      ),
      dismiss: (
        <ResumeNoticeDismissButton
          label="resume read warning"
          onDismiss={() => dismiss(loadErrorKey!)}
        />
      ),
    });
  }

  return items;
}

function buildCompactFailureNotice(props: {
  resume: StoredResume;
  busy: boolean;
  canApply: boolean;
  hasApplication: boolean;
  onOpenAiSettings: () => void;
  onOpenNeedsYou: () => void;
  onRestorePrevious?: (() => void) | undefined;
  onDismiss?: (() => void) | undefined;
}): CompactNoteItem | null {
  const { resume } = props;
  const dismiss = props.onDismiss ? (
    <ResumeNoticeDismissButton
      label="resume problem notice"
      onDismiss={props.onDismiss}
    />
  ) : undefined;
  const previousLabel =
    resume.previousLevel && resume.levelChangeId && props.onRestorePrevious
      ? LEVEL_LABEL[resume.previousLevel]
      : null;
  const restoreAction =
    previousLabel && props.onRestorePrevious ? (
      <Button
        disabled={props.busy}
        onClick={props.onRestorePrevious}
        size="xs"
        variant="outline"
      >
        {`Restore ${previousLabel}`}
      </Button>
    ) : undefined;

  if (resume.state === "failed" && resume.postingResult) {
    const label = `${POSTING_LABEL[resume.postingResult.category]}${
      resume.postingResult.exclusionKind
        ? ` · ${EXCLUSION_KIND_LABEL[resume.postingResult.exclusionKind]}`
        : ""
    }`;
    return {
      id: `failure-posting:${resume.jobId}`,
      label,
      text: `${resume.postingResult.reason} Showing your previous draft.`,
      tone: "neutral",
      role: "status",
      dataAttributes: { "data-resume-restore-banner": "" },
      action: restoreAction,
      dismiss,
    };
  }

  const errorText = plainBrowserFailureText(resume.error).message;

  if (resume.state === "failed" && resume.recoverableRead) {
    const info = resume.failure ? describeResumeFailure(resume.failure) : null;
    const suffix =
      props.canApply && !props.hasApplication
        ? "Showing your existing draft. Recheck the posting or apply when ready."
        : "Showing your existing draft. Recheck the posting to refresh it.";
    return {
      id: `failure-read:${resume.jobId}`,
      label: info?.heading ?? "Posting verification interrupted",
      text: [errorText, suffix].filter(Boolean).join(" "),
      tone: "neutral",
      role: "status",
      dataAttributes: {
        "data-posting-read-error": "",
        ...(resume.failure?.kind
          ? { "data-resume-failure-kind": resume.failure.kind }
          : {}),
      },
      action: restoreAction,
      dismiss,
    };
  }

  if (resume.state === "failed" && resume.failure?.kind === "ai_access") {
    const info = describeResumeFailure(resume.failure);
    const routeFailure = resume.failure.accessReason === "route";
    const needsYouFailure =
      resume.failure.accessReason === "funding" ||
      resume.failure.accessReason === "authentication" ||
      resume.failure.accessReason === "permission";
    const action = routeFailure ? (
      <Button
        onClick={props.onOpenAiSettings}
        size="xs"
        variant="outline"
      >
        Open Settings › AI behavior
      </Button>
    ) : needsYouFailure ? (
      <Button
        onClick={props.onOpenNeedsYou}
        size="xs"
        variant="outline"
      >
        Open Needs you
      </Button>
    ) : (
      restoreAction
    );
    return {
      id: `failure-ai:${resume.jobId}`,
      label: info.heading,
      text: [errorText, "Showing your existing draft."].filter(Boolean).join(" "),
      tone: "warning",
      role: "status",
      dataAttributes: {
        "data-resume-ai-access-error": "",
        "data-resume-failure-kind": "ai_access",
      },
      action,
      dismiss,
    };
  }

  if (resume.error) {
    const info =
      resume.state === "failed" && resume.failure
        ? describeResumeFailure(resume.failure)
        : null;
    return {
      id: `failure-write:${resume.jobId}`,
      label: info?.heading ?? "Resume refresh paused",
      text: [errorText, "Showing your existing draft."].filter(Boolean).join(" "),
      tone: "warning",
      role: "status",
      dataAttributes: {
        "data-resume-write-error": "",
        ...(resume.failure?.kind
          ? { "data-resume-failure-kind": resume.failure.kind }
          : {}),
      },
      action: restoreAction,
      dismiss,
    };
  }

  return null;
}
