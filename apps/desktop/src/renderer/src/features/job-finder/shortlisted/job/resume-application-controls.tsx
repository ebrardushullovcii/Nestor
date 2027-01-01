import type {
  JobDetail,
  ShortlistedApplication,
  ResumeLevel,
} from "@nestor/contracts";
import type { NavigateFunction } from "react-router-dom";
import type { ResumePaneProps } from "../resume/resume-pane-model";
import { ResumeApprovalButtons } from "../resume/controls/resume-approval-buttons";
import type { ToastInput } from "@renderer/components/ui/toast";
import { applicationPageUrl } from "@nestor/contracts";
import { ExternalLink, RotateCcw } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { openUrlInJobFinderBrowser } from "../../shared/navigation/open-outside-links";
import { OpenApplicationNeed } from "../../shared/notices/open-application-need";
import { openPreparedApplication } from "../../application-detail/actions/open-application";
import { describeError } from "../resume/notices/resume-command-error";

interface ResumeApplicationControlsProps {
  job: JobDetail;
  waitingForAi: boolean;
  navigate: NavigateFunction;
  failedApply: ShortlistedApplication | null;
  needsAggressiveApproval: boolean;
  ready: boolean;
  props: ResumePaneProps;
  effectiveApplication: ShortlistedApplication | null;
  showToast: (toast: ToastInput) => void;
  approved: boolean;
  canApply: boolean;
  writing: boolean;
  busy: boolean;
  applyLabel: "Apply" | "Fill";
  canApprove: boolean;
  approveShortcutHint: string;
  cannotApproveTitle: string;
  shownLevel: ResumeLevel | null;
  sendsAutomatically: boolean;
  approveShortcut: "⌘↵" | "Ctrl ↵";
  approveAndApplyLabel: "Approve & apply" | "Approve & fill";
  waitingForApproval: boolean;
}

export function ResumeApplicationControls({
  job,
  waitingForAi,
  navigate,
  failedApply,
  needsAggressiveApproval,
  ready,
  props,
  effectiveApplication,
  showToast,
  approved,
  canApply,
  writing,
  busy,
  applyLabel,
  canApprove,
  approveShortcutHint,
  cannotApproveTitle,
  shownLevel,
  sendsAutomatically,
  approveShortcut,
  approveAndApplyLabel,
  waitingForApproval,
}: ResumeApplicationControlsProps) {
  return (
    <div
      className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2 empty:hidden @min-[40rem]/resume:flex-nowrap"
      data-resume-toolbar-decision
      key={job.id}
    >
      {renderRunningApplication({
        waitingForAi,
        navigate,
        job,
        failedApply,
        needsAggressiveApproval,
        ready,
        props,
        effectiveApplication,
        showToast,
      }) ??
        (approved || (canApply && !ready && !writing) ? (
          <ApplyResumeButton {...{ busy, props, approved, applyLabel }} />
        ) : writing && !props.approving ? null : (
          // While the page is still being written there is nothing to
          // approve or send: the status beside the level says so, and the
          // buttons arrive with the page. A written resume can be applied
          // with as it is; approving it stays the person's own marker.
          <ResumeApprovalButtons
            canApprove={canApprove}
            needsAggressiveApproval={needsAggressiveApproval}
            approveShortcutHint={approveShortcutHint}
            cannotApproveTitle={cannotApproveTitle}
            props={props}
            shownLevel={shownLevel}
            sendsAutomatically={sendsAutomatically}
            approveShortcut={approveShortcut}
            approveAndApplyLabel={approveAndApplyLabel}
            applyLabel={applyLabel}
          />
        ))}
      {waitingForApproval && ready ? (
        <Button
          disabled={!canApprove || props.approving || props.applying}
          onClick={props.onApprove}
          pending={props.approving}
          size="toolbar"
          title="Approve this exact draft for your existing application"
        >
          Approve Aggressive
        </Button>
      ) : null}
    </div>
  );
}

function ApplyFailureActions({
  job,
  props,
}: {
  job: JobDetail;
  props: ResumePaneProps;
}) {
  return (
    <>
      <Button
        onClick={() => openUrlInJobFinderBrowser(applicationPageUrl(job))}
        size="toolbar"
        title="Open the application page and apply yourself"
        variant="soft"
      >
        <ExternalLink aria-hidden />
        Apply by hand
      </Button>
      <Button
        disabled={props.applying}
        onClick={props.onApply}
        pending={props.applying}
        size="toolbar"
      >
        <RotateCcw aria-hidden />
        Try again
      </Button>
    </>
  );
}

function ApplyResumeButton({
  busy,
  props,
  approved,
  applyLabel,
}: Pick<
  ResumeApplicationControlsProps,
  "busy" | "props" | "approved" | "applyLabel"
>) {
  return (
    <Button
      disabled={
        busy || props.applying || props.approving || props.approvingAndApplying
      }
      onClick={props.onApply}
      pending={props.applying}
      size="toolbar"
      variant={approved || props.bulkActive ? "soft" : "primary"}
    >
      {applyLabel}
    </Button>
  );
}

function renderRunningApplication({
  waitingForAi,
  navigate,
  job,
  failedApply,
  needsAggressiveApproval,
  ready,
  props,
  effectiveApplication,
  showToast,
}: Pick<
  ResumeApplicationControlsProps,
  | "waitingForAi"
  | "navigate"
  | "job"
  | "failedApply"
  | "needsAggressiveApproval"
  | "ready"
  | "props"
  | "effectiveApplication"
  | "showToast"
>) {
  return waitingForAi ? (
    <Button
      onClick={() => void navigate(`/job-finder/applications?jobId=${job.id}`)}
      size="toolbar"
    >
      Open in Applications
    </Button>
  ) : failedApply && !(needsAggressiveApproval && ready) ? (
    <ApplyFailureActions job={job} props={props} />
  ) : effectiveApplication?.lane === "ready" ? (
    <Button
      onClick={() => {
        const id = effectiveApplication.id;
        if (id)
          void openPreparedApplication(id, showToast).catch((error: unknown) =>
            showToast({
              title: describeError(error),
              tone: "warning",
            }),
          );
      }}
      size="toolbar"
    >
      Review and send
    </Button>
  ) : effectiveApplication?.lane === "needs_you" ||
    effectiveApplication?.lane === "parked" ? (
    <OpenApplicationNeed
      applicationId={effectiveApplication.id}
      jobId={job.id}
      label="Answer in Needs you"
    />
  ) : effectiveApplication && !failedApply ? (
    <Button
      onClick={() => void navigate(`/job-finder/applications?jobId=${job.id}`)}
      size="toolbar"
      variant="soft"
    >
      Open in Applications
    </Button>
  ) : null;
}
