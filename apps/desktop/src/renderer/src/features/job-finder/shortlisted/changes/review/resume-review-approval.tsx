import type { shortlistedBadge } from "../../../shared/resume/resume-format";
import type { ResumePaneProps } from "../../resume/resume-pane-model";
import type { ShortlistedApplication } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { ShortlistStatusMark } from "../../job/shortlist-status-mark";
import { LEVEL_LABEL } from "../../../shared/resume/resume-format";

interface ResumeReviewApprovalProps {
  reviewing: boolean;
  ready: boolean;
  status: ReturnType<typeof shortlistedBadge>;
  waitingForApproval: boolean;
  canApprove: boolean;
  props: ResumePaneProps;
  approved: boolean;
  effectiveApplication: ShortlistedApplication | null;
  failedApply: ShortlistedApplication | null;
  needsAggressiveApproval: boolean;
  shownLevel: "original" | "light" | "tailored" | "aggressive" | null;
  approveAndApplyLabel: "Approve & apply" | "Approve & fill";
}

export function ResumeReviewApproval({
  reviewing,
  ready,
  status,
  waitingForApproval,
  canApprove,
  props,
  approved,
  effectiveApplication,
  failedApply,
  needsAggressiveApproval,
  shownLevel,
  approveAndApplyLabel,
}: ResumeReviewApprovalProps) {
  const applicationBusy =
    props.applying || props.approving || Boolean(props.approvingAndApplying);
  const approvalDisabled = !canApprove || applicationBusy;
  return reviewing && ready ? (
    <>
      <ShortlistStatusMark
        key={`${status.tone}:${status.label}`}
        label={status.label}
        tone={status.tone}
      />
      {waitingForApproval ? (
        <Button
          disabled={!canApprove || props.approving || props.applying}
          onClick={props.onApprove}
          pending={props.approving}
          size="toolbar"
          title="Approve this exact draft for your existing application"
        >
          Approve Aggressive
        </Button>
      ) : !approved &&
        (!effectiveApplication || (failedApply && needsAggressiveApproval)) ? (
        <>
          <Button
            disabled={approvalDisabled}
            onClick={props.onApprove}
            pending={props.approving}
            size="toolbar"
            title={
              needsAggressiveApproval
                ? "Confirm this exact Aggressive draft after reviewing its proposed assumptions"
                : "Approve this resume and move it to Approved"
            }
            variant={
              !props.onApproveAndApply && !props.bulkActive ? "primary" : "soft"
            }
          >
            {`Approve ${shownLevel ? LEVEL_LABEL[shownLevel] : "resume"}`}
          </Button>
          {props.onApproveAndApply ? (
            <Button
              disabled={approvalDisabled}
              onClick={props.onApproveAndApply}
              pending={Boolean(props.approvingAndApplying)}
              size="toolbar"
              variant={
                canEmphasizeApproval(needsAggressiveApproval, canApprove, props)
                  ? "primary"
                  : "soft"
              }
            >
              {approveAndApplyLabel}
            </Button>
          ) : null}
        </>
      ) : null}
    </>
  ) : null;
}

function canEmphasizeApproval(
  needsAggressiveApproval: boolean,
  canApprove: boolean,
  props: ResumePaneProps,
) {
  return (
    needsAggressiveApproval &&
    (canApprove || props.approvingAndApplying) &&
    !props.bulkActive
  );
}
