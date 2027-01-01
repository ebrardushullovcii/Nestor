import type { ReactNode } from "react";
import { type StoredResume } from "@nestor/contracts";

import { Button } from "@renderer/components/ui/button";
import { plainBrowserFailureText } from "../../../shared/notices/describe-failure";
import type { CompactNoteItem } from "../../changes/review/compact-note";
import {
  describeResumeFailure,
  EXCLUSION_KIND_LABEL,
  LEVEL_LABEL,
  POSTING_LABEL,
} from "../../../shared/resume/resume-format";
import { ResumeNoticeDismissButton } from "./resume-notice-dismissal";

interface BuildCompactFailureNoticeInput {
  resume: StoredResume;
  busy: boolean;
  canApply: boolean;
  hasApplication: boolean;
  onOpenAiSettings: () => void;
  onOpenNeedsYou: () => void;
  onRestorePrevious?: (() => void) | undefined;
  onDismiss?: (() => void) | undefined;
}

export function buildCompactFailureNotice(
  props: BuildCompactFailureNoticeInput,
): CompactNoteItem | null {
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
        variant="soft"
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
      short: "Posting problem",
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

  const postingRead = compactPostingRead(props, {
    errorText,
    restoreAction,
    dismiss,
  });
  if (postingRead) return postingRead;

  const access = compactAiAccessNote(props, {
    errorText,
    restoreAction,
    dismiss,
  });
  if (access) return access;

  if (resume.error) {
    const info =
      resume.state === "failed" && resume.failure
        ? describeResumeFailure(resume.failure)
        : null;
    return {
      id: `failure-write:${resume.jobId}`,
      short: "Not rewritten",
      label: info?.heading ?? "Resume refresh paused",
      text: [errorText, "Showing your existing draft."]
        .filter(Boolean)
        .join(" "),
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

function compactAiAccessNote(
  props: BuildCompactFailureNoticeInput,
  {
    errorText,
    restoreAction,
    dismiss,
  }: {
    errorText: string;
    restoreAction: ReactNode;
    dismiss: ReactNode;
  },
): CompactNoteItem | null {
  const { resume } = props;
  if (resume.state === "failed" && resume.failure?.kind === "ai_access") {
    const info = describeResumeFailure(resume.failure);
    const routeFailure = resume.failure.accessReason === "route";
    const needsYouFailure =
      resume.failure.accessReason === "funding" ||
      resume.failure.accessReason === "authentication" ||
      resume.failure.accessReason === "permission";
    const action = routeFailure ? (
      <Button onClick={props.onOpenAiSettings} size="xs" variant="soft">
        Open Settings › AI behavior
      </Button>
    ) : needsYouFailure ? (
      <Button onClick={props.onOpenNeedsYou} size="xs" variant="soft">
        Open Needs you
      </Button>
    ) : (
      restoreAction
    );
    return {
      id: `failure-ai:${resume.jobId}`,
      short: "AI access",
      label: info.heading,
      text: [errorText, "Showing your existing draft."]
        .filter(Boolean)
        .join(" "),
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

  return null;
}

function compactPostingRead(
  props: BuildCompactFailureNoticeInput,
  {
    errorText,
    restoreAction,
    dismiss,
  }: {
    errorText: string;
    restoreAction: ReactNode;
    dismiss: ReactNode;
  },
): CompactNoteItem | null {
  const { resume } = props;
  if (resume.state === "failed" && resume.recoverableRead) {
    const info = resume.failure ? describeResumeFailure(resume.failure) : null;
    const suffix =
      props.canApply && !props.hasApplication
        ? "Showing your existing draft. Recheck the posting or apply when ready."
        : "Showing your existing draft. Recheck the posting to refresh it.";
    return {
      id: `failure-read:${resume.jobId}`,
      short: "Posting not read",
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

  return null;
}
