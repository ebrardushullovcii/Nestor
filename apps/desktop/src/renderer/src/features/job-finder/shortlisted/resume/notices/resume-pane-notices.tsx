import { buildCompactFailureNotice } from "./compact-resume-failure";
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
import { STOP_LABEL, type StopReason } from "../../job/application-stop-reason";
import type { CompactNoteItem } from "../../changes/review/compact-note";
import { ResumeNoticeDismissButton } from "./resume-notice-dismissal";

interface BuildResumeNoticeItemsInput {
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
 * Builds the prioritized list of notes behind the toolbar's notes button.
 * The most actionable one names the button; the rest wait inside it.
 */
export function buildResumeNoticeItems(
  input: BuildResumeNoticeItemsInput,
): CompactNoteItem[] {
  const items: CompactNoteItem[] = [];
  appendApplicationNotices(input, items);
  appendDraftNotices(input, items);
  return items;
}

function appendApplicationNotices(
  input: BuildResumeNoticeItemsInput,
  items: CompactNoteItem[],
) {
  const {
    job,
    draft,
    ready,
    writing,
    reviewing,
    showChanges,
    needsAggressiveApproval,
    waitingForApproval,
    failedApply,
    application,
    isDismissed,
    dismiss,
    aggressiveNoticeKey,
  } = input;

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
      short: "Review first",
      label: failedApply
        ? "Could not apply last time. Review this Aggressive draft."
        : "Review this Aggressive draft before applying.",
      text: aggressiveTail,
      tone: "warning",
      role: "status",
      dataAttributes: {
        "data-aggressive-approval-banner": "",
        ...(showChanges ? { "data-aggressive-approval-compact": "true" } : {}),
      },
      action: !showChanges ? (
        <Button onClick={input.onChooseChanges} size="xs" variant="soft">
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

  appendEmployerAndAccessNotices(input, items);
}

function appendEmployerAndAccessNotices(
  input: BuildResumeNoticeItemsInput,
  items: CompactNoteItem[],
) {
  const {
    job,
    waitingForAi,
    stopReason,
    application,
    employerNeedsYou,
    isDismissed,
    dismiss,
    employerNoticeKey,
  } = input;
  if (waitingForAi && application) {
    items.push({
      id: `ai:${job.id}`,
      short: "Apply paused",
      label: "Apply paused",
      text: APPLICATION_STATUS_WORDS[application.reason].hint,
      tone: "neutral",
      role: "status",
    });
  } else if (stopReason?.text) {
    items.push({
      id: `stop:${job.id}`,
      short: STOP_LABEL[stopReason.state],
      label: STOP_LABEL[stopReason.state],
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
      short: "Employer waiting",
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
          variant="soft"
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
}

function appendDraftNotices(
  input: BuildResumeNoticeItemsInput,
  items: CompactNoteItem[],
) {
  const {
    job,
    level,
    onDemand,
    busy,
    applying,
    staleQueued,
    staleReason,
    writeRequestedForJob,
    isDismissed,
    dismiss,
    staleNoticeKey,
  } = input;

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
      short: "Out of date",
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
          variant="soft"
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

  appendDraftFailureNotices(input, items);
}

function appendDraftFailureNotices(
  input: BuildResumeNoticeItemsInput,
  items: CompactNoteItem[],
) {
  const {
    job,
    resume,
    draft,
    paused,
    busy,
    applying,
    canApply,
    application,
    applyHasTakenOver,
    eligibilityNote,
    loadError,
    isDismissed,
    dismiss,
    failureNoticeKey,
    loadErrorKey,
  } = input;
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
      onDismiss: failureNoticeKey ? () => dismiss(failureNoticeKey) : undefined,
    });
    if (failureNote) items.push(failureNote);
  }

  if (eligibilityNote) {
    items.push({
      id: `eligibility:${job.id}`,
      short: "Work eligibility",
      label: "Work eligibility",
      text: eligibilityNote,
      tone: "neutral",
      dataAttributes: { "data-shortlist-eligibility": "" },
    });
  }

  if (loadError && !isDismissed(loadErrorKey)) {
    items.push({
      id: `load-error:${job.id}`,
      short: "Not refreshed",
      label: "Couldn’t refresh resume",
      text: "What you see, and any typing, is kept.",
      tone: "warning",
      role: "status",
      dataAttributes: { "data-resume-load-error": "" },
      action: (
        <Button onClick={input.onRefresh} size="xs" variant="soft">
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
}
