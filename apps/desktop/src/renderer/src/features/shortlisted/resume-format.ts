import { APPLICATION_NOT_SENT_BY_PERSON } from "@nestor/contracts";
import type {
  ResumeFailure,
  ResumeLevel,
  ResumePostingExclusionKind,
  ResumePostingResult,
  ResumeStatus,
  ShortlistedApplication,
  ShortlistedRow,
} from "@nestor/contracts";

import { APPLICATION_WORK_TONE } from "@renderer/features/job-finder/lib/application-status-tone";
import { aiAccessWait } from "../applications/ai-access-wait";
import { plainBrowserFailureText } from "@renderer/features/job-finder/lib/describe-failure";
import type { BadgeTone } from "@renderer/features/job-finder/lib/job-finder-types";

export const LEVELS: readonly ResumeLevel[] = [
  "original",
  "light",
  "tailored",
  "aggressive",
];

export const LEVEL_LABEL: Record<ResumeLevel, string> = {
  original: "Original",
  light: "Light",
  tailored: "Tailored",
  aggressive: "Aggressive",
};

/** What each level means, as a short hint beside its name. */
export const LEVEL_HINT: Record<ResumeLevel, string> = {
  original: "Your imported resume, unchanged.",
  light: "Your resume with light edits: wording and order for this job.",
  tailored: "Rewritten for this job from your real experience.",
  aggressive:
    "Bold, job-specific proposals marked as assumptions. Never written back to your Profile; requires your approval before applying.",
};

/** What switching the open job to each level changes, for its level switcher. */
export const LEVEL_CHOICE_HINT: Record<ResumeLevel, string> = {
  original: "Original: sends your imported resume file exactly as it is.",
  light: "Light: keeps your resume and adjusts wording and order for this job.",
  tailored: "Tailored: rewrites the resume for this job from your real experience.",
  aggressive:
    "Aggressive: bold job-specific proposals marked as assumptions. Never written back to your Profile; needs your individual approval before applying.",
};

/** Single-job retries can be available even when bulk Apply skips this job. */
export function canApplyToJob(row: ShortlistedRow) {
  return (
    row.canApply ??
    (row.canApplyInBulk ||
      (row.resume?.state === "ready" &&
        (row.resume.level !== "aggressive" || Boolean(row.resume.approvedAt))))
  );
}

/**
 * Hover text for the ticked-rows Apply/Fill button. Ticked rows always count
 * by bulk eligibility (one row or many), so this names the ticked jobs the
 * button leaves out and where a per-job retry lives.
 */
export function selectedApplyTitle(
  selectedCount: number,
  applyCount: number,
): string | undefined {
  const left = Math.max(0, selectedCount - applyCount);
  if (left === 0) return undefined;
  const why =
    "already applying, closed, skipped after approval, or waiting on a retry";
  if (applyCount === 0)
    return selectedCount === 1
      ? `The selected job can’t be applied in bulk (${why}). Open it and use Apply in its detail pane.`
      : `None of the ${selectedCount.toLocaleString()} selected jobs can be applied in bulk (${why}). Open one and use Apply in its detail pane.`;
  return `${left.toLocaleString()} of ${selectedCount.toLocaleString()} selected ${
    left === 1 ? "job" : "jobs"
  } can’t be applied in bulk (${why}) and will be skipped. Open one and use Apply in its detail pane.`;
}

export const POSTING_LABEL: Record<ResumePostingResult["category"], string> = {
  place: "Location restriction",
  not_a_listing: "Intake closed",
  person_exclusion: "Eligibility restriction",
  closed: "Posting closed",
  mismatch: "Different role",
};

export const EXCLUSION_KIND_LABEL: Record<ResumePostingExclusionKind, string> = {
  duplicate: "Already applied",
  cooldown: "Employer cooldown",
  language: "Language requirement",
};

export function describeResumeFailure(failure: ResumeFailure): {
  heading: string;
} {
  switch (failure.kind) {
    case "site_protection":
      return { heading: "Site security check blocked verification" };
    case "auth_required":
      return { heading: "Sign-in required to verify posting" };
    case "manual_step_required":
      return { heading: "Manual step required to verify posting" };
    case "unreadable":
      return { heading: "Posting could not be read" };
    case "discovery":
      return { heading: "Posting verification was interrupted" };
    case "ai_access":
      return {
        heading:
          failure.accessReason === "route"
            ? "Selected AI model unavailable"
            : "AI access paused",
      };
    case "generation":
      return { heading: "Resume generation failed" };
  }
}

/** What a row and the resume header say about where a resume is. */
export function describeResume(
  resume: (ResumeStatus & { level: ResumeLevel }) | null,
  canApply: boolean,
  onDemand = false,
): { label: string; tone: BadgeTone; detail: string | null } {
  if (resume?.state === "queued" && resume.error)
    return {
      label: "Writing paused",
      tone: "warning",
      detail: plainBrowserFailureText(resume.error).message,
    };
  if (canApply && (!resume || resume.state === "queued")) {
    return { label: "Ready to apply", tone: "neutral", detail: null };
  }
  if (onDemand && (!resume || resume.state === "queued")) {
    return {
      label: "Needs approval",
      tone: "warning",
      detail: "Write and approve the Aggressive resume before applying.",
    };
  }
  if (!resume) {
    return {
      label: "Waiting",
      tone: "muted",
      detail: "Starts writing in a moment.",
    };
  }
  if (resume.approvedAt) {
    return { label: "Approved", tone: "positive", detail: null };
  }
  switch (resume.state) {
    case "queued":
      return {
        label: "Waiting",
        tone: "muted",
        detail: `Writes the ${LEVEL_LABEL[resume.level]} resume as soon as a writer is free.`,
      };
    case "writing":
      return {
        label: "Writing",
        tone: "active",
        detail:
          resume.level === "original"
            ? null
            : `Writing the ${LEVEL_LABEL[resume.level]} resume. You can keep browsing while it finishes.`,
      };
    case "failed":
      if (resume.recoverableRead)
        return {
          label: "Posting unverified",
          tone: "muted",
          detail: resume.error,
        };
      if (resume.postingResult)
        return {
          label: POSTING_LABEL[resume.postingResult.category],
          tone: "neutral",
          detail: resume.postingResult.reason,
        };
      if (resume.failure?.kind === "ai_access")
        return {
          label: "AI access paused",
          tone: "warning",
          detail: resume.error,
        };
      return { label: "Not written", tone: "warning", detail: resume.error };
    case "ready":
      if (resume.level === "aggressive") {
        return {
          label: "Needs approval",
          tone: "warning",
          detail:
            "Review proposed assumptions and approve this exact draft before applying.",
        };
      }
      return { label: "To review", tone: "neutral", detail: null };
  }
}

/** The badge in the shortlist and its detail pane agrees with Applications. */
export function applicationBadge(application: ShortlistedApplication) {
  if (
    application.status === "failed" &&
    application.reason === APPLICATION_NOT_SENT_BY_PERSON
  )
    return { label: "Not sent", tone: "neutral" as const };
  const paused =
    application.status === "failed" && aiAccessWait(application.reason);
  return paused
    ? { label: paused.label, tone: "warning" as const }
    : APPLICATION_BADGE[application.status];
}

const APPLICATION_BADGE: Record<
  ShortlistedApplication["status"],
  { label: string; tone: BadgeTone }
> = {
  applying: { label: "Applying…", tone: APPLICATION_WORK_TONE.running },
  checking_receipt: { label: "Receipt check", tone: APPLICATION_WORK_TONE.running },
  ready: { label: "Ready to send", tone: APPLICATION_WORK_TONE.ready },
  needs_you: { label: "Needs you", tone: APPLICATION_WORK_TONE.needs_you },
  // Sent, but Apply could not confirm it: the same words Applications uses.
  uncertain: {
    label: "Sent? Check the site",
    tone: APPLICATION_WORK_TONE.uncertain,
  },
  failed: { label: "Could not apply", tone: APPLICATION_WORK_TONE.failed },
  closed: { label: "Posting closed", tone: APPLICATION_WORK_TONE.closed },
};
