import { ResumeImportProgress } from "../profile/resume-import-progress";
import { useState } from "react";
import { X } from "lucide-react";
import {
  isInterruptedResumeImportRun,
  canRetrySavedResumeImport,
  RESUME_IMPORT_INTERRUPTED_MESSAGE,
  type AiAccountNeed,
  type CandidateProfile,
  type ResumeImportRun,
  type ResumeImportProgressEvent,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { ProfileSetupImportErrorAlert } from "../profile/profile-setup-import-error-alert";
import { getResumeImportStageFallbackNotes } from "../profile/profile-resume-panel";
import { getResumeImportStageFallbackSummary } from "../profile/resume-import-quality-note";
import { resumeReadRefusedMessage } from "../shared/ai-account-import-message";
import { useAiAccountRefusals } from "../shared/use-ai-account-needs";

const NOTICE_DISMISSED_STORAGE_KEY_PREFIX =
  "nestor.profile-setup-import-notice-dismissed-v1:";

function readNoticeDismissed(key: string): boolean {
  try {
    return (
      localStorage.getItem(`${NOTICE_DISMISSED_STORAGE_KEY_PREFIX}${key}`) ===
      "1"
    );
  } catch {
    return false;
  }
}

function persistNoticeDismissed(key: string) {
  try {
    localStorage.setItem(`${NOTICE_DISMISSED_STORAGE_KEY_PREFIX}${key}`, "1");
  } catch {
    // The in-memory dismissal still holds for this visit.
  }
}

/** True when the latest import was cut off by the app closing. */
export function isInterruptedResumeImport(
  run: ResumeImportRun | null | undefined,
): boolean {
  // Typed, not a sentence compare: a run saved before the wording changed
  // is still recognised by its `failureKind`.
  return isInterruptedResumeImportRun(run ?? null);
}

type ProfileSetupImportNoticeModel = {
  kind: "interrupted" | "failed" | "read_without_ai" | "partial";
  key: string;
  message: string;
  actionLabel: string;
  /** The AI account refused the read: its step is in Needs you. */
  openNeedsYou?: boolean;
};

/**
 * The import's own notice, said as what it is when the AI account refused
 * the read: the account's step, and that the read waits on it.
 */
function withAccountRefusal(
  notice: ProfileSetupImportNoticeModel | null,
  run: ResumeImportRun | null,
  account: AiAccountNeed | null | undefined,
): ProfileSetupImportNoticeModel | null {
  if (!notice || !account) return notice;
  const refusedRead =
    notice.kind === "partial" ||
    (notice.kind === "failed" &&
      (run?.failureKind === "ai_unavailable" ||
        canRetrySavedResumeImport(run)));
  if (!refusedRead) return notice;
  return {
    ...notice,
    key: `${notice.key}:account:${account.reason}`,
    message: resumeReadRefusedMessage(account),
    openNeedsYou: account.owner === "person",
  };
}

/**
 * What the last import left for the person to know, whichever step setup
 * opened on. An import that stopped mid-way, or one the AI never read, used
 * to say so only on the Import step, which setup skips after an import, so
 * both looked like a clean result.
 */
function buildProfileSetupImportNotice(input: {
  latestResumeImportRun: ResumeImportRun | null;
  profile: CandidateProfile;
  /** An AI account refusing calls now, if any. */
  aiAccount?: AiAccountNeed | null;
}): ProfileSetupImportNoticeModel | null {
  return withAccountRefusal(
    buildImportNotice(input),
    input.latestResumeImportRun,
    input.aiAccount,
  );
}

function buildImportNotice(input: {
  latestResumeImportRun: ResumeImportRun | null;
  profile: CandidateProfile;
}): ProfileSetupImportNoticeModel | null {
  const run = input.latestResumeImportRun;
  if (run && isInterruptedResumeImport(run)) {
    return {
      kind: "interrupted",
      key: `interrupted:${run.id}`,
      message: RESUME_IMPORT_INTERRUPTED_MESSAGE,
      actionLabel: `Import ${run.sourceResumeFileName} again`,
    };
  }
  if (run?.status === "failed") {
    return {
      kind: "failed",
      key: `failed:${run.id}`,
      message:
        run.errorMessage ??
        "The resume could not be read. Try again or continue manually.",
      actionLabel: canRetrySavedResumeImport(run)
        ? `Try ${run.sourceResumeFileName} again`
        : "Choose another file",
    };
  }
  const unread =
    run?.timing?.textStages.filter((stage) => stage.status !== "completed") ??
    [];
  if (run && unread.length > 0) {
    const labels = {
      identity_summary:
        "name, contact details, summary, job preferences and work permissions",
      experience: "work history",
      background:
        "education, skills, languages, certifications, projects and links",
      shared_memory: "reusable evidence and application answers",
    };
    return {
      kind: "partial",
      key: `partial:${run.id}`,
      message: `Your resume was only partly imported. These sections could not be read: ${unread.map((stage) => labels[stage.stage]).join("; ")}. The details that did import are saved.`,
      actionLabel: "Read missing sections again",
    };
  }
  const summary = getResumeImportStageFallbackSummary(run);
  if (!run || !summary) {
    return null;
  }
  const note =
    getResumeImportStageFallbackNotes(
      input.profile.baseResume.analysisWarnings,
    )[0] ?? `${summary.hint}.`;
  return {
    kind: "read_without_ai",
    key: `read_without_ai:${run.id}`,
    message: note,
    actionLabel: "Read it again",
  };
}

interface ImportNoticeProps {
  latestResumeImportRun: ResumeImportRun | null;
  profile: CandidateProfile;
  isImportResumePending: boolean;
  resumeImportProgress?: ResumeImportProgressEvent | null;
  isAnalyzeProfilePending: boolean;
  importDisabledReason: string | null;
  importError?: string | null;
  onDismissImportError?: (() => void) | undefined;
  onImportResume?: (() => void) | undefined;
  onRetryInterruptedImport?: (() => void) | undefined;
  onAnalyzeProfileFromResume?: (() => void) | undefined;
  onOpenNeedsYou?: (() => void) | undefined;
}

export function ProfileSetupImportNotice(props: ImportNoticeProps) {
  const [dismissedKeys, setDismissedKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const aiAccount = useAiAccountRefusals()[0] ?? null;
  const notice = buildProfileSetupImportNotice({
    latestResumeImportRun: props.latestResumeImportRun,
    profile: props.profile,
    aiAccount,
  });
  if (props.isImportResumePending)
    return (
      <ResumeImportProgress
        isPending={true}
        progress={props.resumeImportProgress ?? null}
      />
    );
  const visibleImportError = props.importError?.trim() || null;
  const visibleNotice = undismissedImportNotice(
    notice,
    dismissedKeys,
    visibleImportError,
  );
  if (!visibleImportError && !visibleNotice) {
    return null;
  }
  const onAction =
    visibleNotice &&
    visibleNotice.kind !== "read_without_ai" &&
    visibleNotice.kind !== "partial"
      ? canRetrySavedResumeImport(props.latestResumeImportRun)
        ? props.onRetryInterruptedImport
        : props.onImportResume
      : props.onAnalyzeProfileFromResume;
  return (
    <div className="grid gap-2">
      {visibleImportError ? (
        <ProfileSetupImportErrorAlert
          actions={
            props.onImportResume ? (
              <Button
                disabled={Boolean(props.importDisabledReason)}
                onClick={props.onImportResume}
                pending={props.isImportResumePending}
                size="compact"
                type="button"
                variant="outline"
              >
                Choose another file
              </Button>
            ) : null
          }
          className="px-4 py-3"
          keptResumeFileName={
            props.profile.baseResume.extractionStatus === "ready"
              ? props.profile.baseResume.fileName
              : null
          }
          message={visibleImportError}
          onDismiss={props.onDismissImportError}
        />
      ) : null}

      {visibleNotice ? (
        <ImportStatusNotice
          {...props}
          visibleNotice={visibleNotice}
          onAction={onAction}
          onDismiss={() => {
            persistNoticeDismissed(visibleNotice.key);
            setDismissedKeys(
              (current) => new Set([...current, visibleNotice.key]),
            );
          }}
        />
      ) : null}
    </div>
  );
}

function ImportStatusNotice(
  props: Pick<
    ImportNoticeProps,
    | "onOpenNeedsYou"
    | "importDisabledReason"
    | "isImportResumePending"
    | "isAnalyzeProfilePending"
  > & {
    visibleNotice: ProfileSetupImportNoticeModel;
    onAction: (() => void) | undefined;
    onDismiss: () => void;
  },
) {
  const { visibleNotice, onAction } = props;
  return (
    <div
      className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 rounded-(--radius-field) border border-(--surface-panel-border) border-l-2 border-l-(--warning-border) bg-(--surface-panel) px-4 py-3 text-sm leading-6 text-foreground"
      data-profile-setup-import-notice={visibleNotice.kind}
      role="status"
    >
      <div className="flex min-w-0 flex-1 basis-80 items-start gap-2">
        <span
          aria-hidden="true"
          className="mt-2 size-1.5 shrink-0 rounded-full bg-(--warning-text)"
        />
        <p className="min-w-0 flex-1">{visibleNotice.message}</p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {visibleNotice.openNeedsYou && props.onOpenNeedsYou ? (
          <Button onClick={props.onOpenNeedsYou} size="compact" type="button">
            Open Needs you
          </Button>
        ) : null}
        {onAction ? (
          <Button
            disabled={Boolean(props.importDisabledReason)}
            onClick={onAction}
            pending={
              visibleNotice.kind !== "read_without_ai" &&
              visibleNotice.kind !== "partial"
                ? props.isImportResumePending
                : props.isAnalyzeProfilePending
            }
            size="compact"
            type="button"
            variant="outline"
          >
            {visibleNotice.actionLabel}
          </Button>
        ) : null}
        <Button
          aria-label="Dismiss this notice"
          onClick={props.onDismiss}
          size="icon-sm"
          type="button"
          variant="ghost"
        >
          <X className="size-4" />
        </Button>
      </div>
    </div>
  );
}

function undismissedImportNotice(
  notice: ProfileSetupImportNoticeModel | null,
  dismissedKeys: ReadonlySet<string>,
  visibleImportError: string | null,
) {
  return notice &&
    !dismissedKeys.has(notice.key) &&
    !readNoticeDismissed(notice.key) &&
    // The upload's own error already says it ("Could not import your
    // resume. <reason>"); the same reason twice is noise.
    !visibleImportError?.includes(notice.message)
    ? notice
    : null;
}
