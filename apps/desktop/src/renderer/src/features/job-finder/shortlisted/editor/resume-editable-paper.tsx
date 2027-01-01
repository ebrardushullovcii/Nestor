import type {
  ResumeViewMode,
  ResumeDraft,
  JobDetail,
  ShortlistedApplication,
  ResumeLevel,
} from "@nestor/contracts";
import type { ResumeEditorFocusRequest } from "./resume-editor";
import type {
  ResumePaneProps,
  PaneSnapshot,
} from "../resume/resume-pane-model";
import type { ResumePreviewTarget } from "../../shared/resume/resume-preview";
import type { ResumeBaseProfile } from "../changes/diff/resume-diff-types";
import type { shortlistedBadge } from "../../shared/resume/resume-format";
import { ResumeReviewApproval } from "../changes/review/resume-review-approval";
import { cn } from "@renderer/lib/cn";
import { ResumeDiffPanel } from "../changes/diff/resume-diff-panel";
import { ResumeEditor } from "./resume-editor";
import { ResumePreview } from "../../shared/resume/resume-preview";

interface ResumeEditablePaperProps {
  mode: ResumeViewMode;
  wideEditor: boolean;
  explicitMode: boolean;
  reviewing: boolean;
  busy: boolean;
  writing: boolean;
  draft: ResumeDraft;
  editorRequest: ResumeEditorFocusRequest | null;
  reviewKey: string;
  setActiveTarget: (value: { reviewKey: string; targetId: string }) => void;
  view: ResumePaneProps["view"];
  displayed: PaneSnapshot;
  showChanges: boolean;
  resumeName: string;
  job: JobDetail;
  editFromPreview: (target: ResumePreviewTarget) => void;
  promoteStaged: (html: string) => void;
  selectedTargetId: string | null;
  stagedHtml: string | null;
  baseProfile: ResumeBaseProfile | null;
  setExpandedReview: (value: string | null) => void;
  ready: boolean;
  status: ReturnType<typeof shortlistedBadge>;
  waitingForApproval: boolean;
  canApprove: boolean;
  props: ResumePaneProps;
  approved: boolean;
  effectiveApplication: ShortlistedApplication | null;
  failedApply: ShortlistedApplication | null;
  needsAggressiveApproval: boolean;
  shownLevel: ResumeLevel | null;
  approveAndApplyLabel: "Approve & apply" | "Approve & fill";
  level: ResumeLevel | null;
  regenerateWithNote: (note: string) => Promise<boolean>;
  isRegeneratingWithNote: boolean;
}

export function ResumeEditablePaper({
  mode,
  wideEditor,
  explicitMode,
  reviewing,
  busy,
  writing,
  draft,
  editorRequest,
  reviewKey,
  setActiveTarget,
  view,
  displayed,
  showChanges,
  resumeName,
  job,
  editFromPreview,
  promoteStaged,
  selectedTargetId,
  stagedHtml,
  baseProfile,
  setExpandedReview,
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
  level,
  regenerateWithNote,
  isRegeneratingWithNote,
}: ResumeEditablePaperProps) {
  const showBesidePaper = canEditBesidePaper(
    wideEditor,
    explicitMode,
    reviewing,
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex min-h-0 flex-1 gap-4">
        {mode === "edit" || showBesidePaper ? (
          <ResumeEditor
            className={cn(
              !explicitMode && !reviewing && "@min-[88rem]/resume:flex",
              mode === "read" && "hidden",
            )}
            disabled={busy || writing}
            draft={draft}
            focusRequest={editorRequest}
            key={reviewKey}
            onActiveTargetChange={(targetId) =>
              setActiveTarget({ reviewKey, targetId })
            }
            onChange={view.edit}
            templates={displayed.templates}
          />
        ) : null}
        <div
          data-resume-pane="read"
          className={cn(
            "flex min-h-0 min-w-0 flex-1 gap-3",
            !explicitMode && "@min-[88rem]/resume:flex",
            mode === "edit" && "hidden",
          )}
        >
          <div
            className={cn(
              "min-h-0 min-w-0 flex-1",
              reviewing
                ? "hidden"
                : showChanges
                  ? "hidden @min-[62rem]/resume:flex @min-[88rem]/resume:hidden @min-[112rem]/resume:flex"
                  : "flex",
            )}
          >
            <ResumePreview
              error={displayed.previewError}
              floating
              label={`${resumeName} for ${job.title}`}
              onRetry={view.redraw}
              onSelectTarget={
                draft && !writing && !busy ? editFromPreview : undefined
              }
              onStagedReady={promoteStaged}
              preview={displayed.preview}
              scrollKey={job.id}
              // The outline marks the field open in the editor, so it
              // shows only while the editor is beside the page; back
              // in Resume it no longer sits stuck around a line.
              selectedTargetId={showBesidePaper ? selectedTargetId : null}
              stagedHtml={stagedHtml}
            />
          </div>
          {showChanges ? (
            <ResumeDiffPanel
              baseProfile={baseProfile}
              className={cn(
                "min-w-0 flex-1",
                !reviewing &&
                  "@min-[62rem]/resume:w-96 @min-[62rem]/resume:flex-none @min-[88rem]/resume:w-auto @min-[88rem]/resume:flex-1 @min-[112rem]/resume:w-96 @min-[112rem]/resume:flex-none",
              )}
              expanded={reviewing}
              onExpandChange={(open) =>
                setExpandedReview(open ? reviewKey : null)
              }
              reviewActions={
                <ResumeReviewApproval
                  reviewing={reviewing}
                  ready={ready}
                  status={status}
                  waitingForApproval={waitingForApproval}
                  canApprove={canApprove}
                  props={props}
                  approved={approved}
                  effectiveApplication={effectiveApplication}
                  failedApply={failedApply}
                  needsAggressiveApproval={needsAggressiveApproval}
                  shownLevel={shownLevel}
                  approveAndApplyLabel={approveAndApplyLabel}
                />
              }
              disabled={busy || writing}
              draft={draft}
              key={`${job.id}:${draft.id}`}
              level={level}
              onChange={view.edit}
              onRegenerateWithNote={regenerateWithNote}
              regenerating={isRegeneratingWithNote}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}

function canEditBesidePaper(
  wideEditor: boolean,
  explicitMode: boolean,
  reviewing: boolean,
) {
  return wideEditor && !explicitMode && !reviewing;
}
