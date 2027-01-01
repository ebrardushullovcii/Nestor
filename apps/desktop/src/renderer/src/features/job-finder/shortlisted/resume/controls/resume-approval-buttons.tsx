import { ChevronDown } from "lucide-react";
import { ActionMenu } from "../../../shared/tools/action-menu";
import type { ResumePaneProps } from "../resume-pane-model";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/cn";
import { HintTip } from "@renderer/components/ui/tooltip";
import { LEVEL_LABEL } from "../../../shared/resume/resume-format";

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
      {!props.onApproveAndApply ? (
        <ApproveResumeButton
          canApprove={canApprove}
          needsAggressiveApproval={needsAggressiveApproval}
          approveShortcutHint={approveShortcutHint}
          cannotApproveTitle={cannotApproveTitle}
          props={props}
          shownLevel={shownLevel}
        />
      ) : null}
      {props.onApproveAndApply ? (
        <CombinedApproval
          {...{
            canApprove,
            needsAggressiveApproval,
            approveShortcutHint,
            cannotApproveTitle,
            props,
            sendsAutomatically,
            approveShortcut,
            approveAndApplyLabel,
          }}
          onCombined={props.onApproveAndApply}
        />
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
          variant={props.bulkActive ? "soft" : "primary"}
        >
          {applyLabel}
        </Button>
      ) : null}
    </>
  );
}

function CombinedApproval({
  canApprove,
  needsAggressiveApproval,
  approveShortcutHint,
  cannotApproveTitle,
  props,
  sendsAutomatically,
  approveShortcut,
  approveAndApplyLabel,
  onCombined,
}: Omit<ResumeApprovalButtonsProps, "shownLevel" | "applyLabel"> & {
  onCombined: () => void;
}) {
  const disabled =
    !canApprove ||
    props.applying ||
    props.approving ||
    Boolean(props.approvingAndApplying);
  const approveOnlyTitle = !canApprove
    ? cannotApproveTitle
    : needsAggressiveApproval
      ? `Confirm this exact Aggressive draft after reviewing its proposed assumptions. Stays open on this draft. ${approveShortcutHint}`
      : `Approve — stays open on this draft. ${approveShortcutHint}`;
  const combinedTitle = !canApprove
    ? cannotApproveTitle
    : sendsAutomatically
      ? "Approve this draft and queue Apply right away"
      : "Approve this draft and fill the form for your review. You press Send.";
  const variant =
    (canApprove || props.approvingAndApplying) && !props.bulkActive
      ? "primary"
      : "soft";
  return (
    <div className="inline-flex shrink-0 items-center">
      <HintTip
        content={combinedTitle}
        shortcut={canApprove ? approveShortcut : undefined}
      >
        <Button
          disabled={disabled}
          onClick={onCombined}
          pending={Boolean(props.approvingAndApplying)}
          className="rounded-r-none"
          size="toolbar"
          variant={variant}
        >
          {approveAndApplyLabel}
          {canApprove && !props.bulkActive ? (
            <kbd
              aria-hidden="true"
              className="ml-0.5 hidden rounded-(--radius-small) border border-current/45 px-1 font-sans text-(length:--text-tiny) @4xl/resume:inline"
            >
              {approveShortcut}
            </kbd>
          ) : null}
        </Button>
      </HintTip>
      {/* The fill is the pair's: one main action, with its options beside it. */}
      <span
        className={cn(
          "inline-flex rounded-r-(--radius-button)",
          variant === "primary"
            ? "bg-primary-fill text-primary-fill-foreground"
            : "bg-foreground/8",
        )}
      >
        <ActionMenu
          className={cn(
            "rounded-l-none border-l-current/30 px-2 has-[>svg]:px-2",
            variant === "primary" &&
              "text-primary-fill-foreground hover:bg-black/15 hover:text-primary-fill-foreground",
          )}
          label="Approval options"
          variant="ghost"
          data={{ "data-resume-approval-menu": "" }}
          pending={props.approving}
          actions={[
            {
              label: approveAndApplyLabel,
              disabled,
              shortcut: approveShortcut,
              title: combinedTitle,
              onSelect: onCombined,
            },
            {
              label: "Approve only",
              disabled,
              shortcut: "A",
              title: approveOnlyTitle,
              onSelect: props.onApprove,
              data: { "data-resume-approve-only": "" },
            },
          ]}
        >
          <>
            <span className="sr-only">Approval options</span>
            <ChevronDown aria-hidden />
          </>
        </ActionMenu>
      </span>
    </div>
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
            : "soft"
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
