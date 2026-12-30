import type { ResumePaneProps } from "./resume-pane-model";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { LEVEL_LABEL } from "../shared/resume-format";

interface ResumeApprovalButtonsProps {
  canApprove: boolean;
  needsAggressiveApproval: boolean;
  approveShortcutHint: string;
  cannotApproveTitle: string;
  props: ResumePaneProps;
  shownLevel: "original" | "light" | "tailored" | "aggressive" | null;
  sendsAutomatically: boolean;
  approveShortcut: "⌘↵" | "Ctrl ↵";
  approveAndApplyLabel: "Approve & apply" | "Approve & fill";
  applyLabel: "Apply" | "Fill";
}

export function ResumeApprovalButtons({
  canApprove,
  needsAggressiveApproval,
  approveShortcutHint,
  cannotApproveTitle,
  props,
  shownLevel,
  sendsAutomatically,
  approveShortcut,
  approveAndApplyLabel,
  applyLabel,
}: ResumeApprovalButtonsProps) {
  return (
    <>
      <ApproveResumeButton
        canApprove={canApprove}
        needsAggressiveApproval={needsAggressiveApproval}
        approveShortcutHint={approveShortcutHint}
        cannotApproveTitle={cannotApproveTitle}
        props={props}
        shownLevel={shownLevel}
      />
      {props.onApproveAndApply ? (
        <HintTip
          content={
            canApprove
              ? sendsAutomatically
                ? "Approve this draft and queue Apply right away"
                : "Approve this draft and fill the form for your review. You press Send."
              : cannotApproveTitle
          }
          shortcut={canApprove ? approveShortcut : undefined}
        >
          <Button
            disabled={
              !canApprove ||
              props.approving ||
              Boolean(props.approvingAndApplying) ||
              props.applying
            }
            onClick={props.onApproveAndApply}
            pending={Boolean(props.approvingAndApplying)}
            size="toolbar"
            variant={
              (canApprove || props.approvingAndApplying) && !props.bulkActive
                ? "primary"
                : "outline"
            }
          >
            {approveAndApplyLabel}
            {canApprove && !props.bulkActive ? (
              <kbd
                aria-hidden="true"
                className="ml-0.5 rounded-(--radius-small) border border-current/45 px-1 font-sans text-(length:--text-tiny)"
              >
                {approveShortcut}
              </kbd>
            ) : null}
          </Button>
        </HintTip>
      ) : canApprove && !needsAggressiveApproval ? (
        <Button
          disabled={
            props.applying || props.approving || props.approvingAndApplying
          }
          onClick={props.onApply}
          pending={props.applying}
          size="toolbar"
          title={
            sendsAutomatically
              ? "Apply to this job with the current resume"
              : "Fill the form with the current resume for your review"
          }
          variant={props.bulkActive ? "outline" : "primary"}
        >
          {applyLabel}
        </Button>
      ) : null}
    </>
  );
}

interface ApproveResumeButtonProps {
  canApprove: boolean;
  needsAggressiveApproval: boolean;
  approveShortcutHint: string;
  cannotApproveTitle: string;
  props: ResumePaneProps;
  shownLevel: "original" | "light" | "tailored" | "aggressive" | null;
}

function ApproveResumeButton({
  canApprove,
  needsAggressiveApproval,
  approveShortcutHint,
  cannotApproveTitle,
  props,
  shownLevel,
}: ApproveResumeButtonProps) {
  return (
    <HintTip
      content={
        canApprove
          ? needsAggressiveApproval
            ? `Confirm this exact Aggressive draft after reviewing its proposed assumptions. Stays open on this draft. ${approveShortcutHint}`
            : `Approve — stays open on this draft. ${approveShortcutHint}`
          : cannotApproveTitle
      }
      shortcut={canApprove ? "A" : undefined}
    >
      <Button
        disabled={
          !canApprove ||
          props.applying ||
          props.approving ||
          Boolean(props.approvingAndApplying)
        }
        onClick={props.onApprove}
        pending={props.approving}
        size="toolbar"
        variant={
          !props.onApproveAndApply &&
          (canApprove || props.approving) &&
          !props.bulkActive
            ? "primary"
            : "outline"
        }
      >
        {/* The level being approved is named on the button, so the
                    person never approves a level they did not mean. */}
        {`Approve ${shownLevel ? LEVEL_LABEL[shownLevel] : "resume"}`}
        {canApprove && !props.bulkActive ? (
          <kbd
            aria-hidden="true"
            className="ml-0.5 rounded-(--radius-small) border border-current/45 px-1 font-sans text-(length:--text-tiny)"
          >
            A
          </kbd>
        ) : null}
      </Button>
    </HintTip>
  );
}
