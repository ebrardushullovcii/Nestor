import type {
  ResumeLevel,
  ResumeDraft,
  JobDetail,
  ShortlistedApplication,
} from "@nestor/contracts";
import type { useResume } from "./use-resume";
import type { PaneSnapshot, ResumePaneProps } from "./resume-pane-model";
import type { ResumeBaseProfile } from "../changes/diff/resume-diff-types";
import type { shortlistedBadge } from "../../shared/resume/resume-format";
import type { useOriginalResumeFile } from "./original-resume";
import { ResumeEditablePaper } from "../editor/resume-editable-paper";
import { ResumeOnDemandPaper } from "./resume-on-demand-paper";
import { type StoredResume } from "@nestor/contracts";
import { cn } from "@renderer/lib/cn";
import { ShortlistJobDetails } from "../job/shortlist-job-details";
import { type ResumeEditorFocusRequest } from "../editor/resume-editor";
import {
  ResumePaperSkeleton,
  type ResumePreviewTarget,
} from "../../shared/resume/resume-preview";
import { OriginalResumeFile } from "./original-resume";

interface ResumePaneContentProps {
  showLetter: boolean;
  writing: boolean;
  level: ResumeLevel | null;
  pendingLevel: ResumeLevel | null;
  writingLabel: string;
  draft: ResumeDraft | null;
  mode: "read" | "edit";
  wideEditor: boolean;
  explicitMode: boolean;
  reviewing: boolean;
  busy: boolean;
  editorRequest: ResumeEditorFocusRequest | null;
  reviewKey: string;
  setActiveTarget: (value: { reviewKey: string; targetId: string }) => void;
  view: ReturnType<typeof useResume>;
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
  regenerateWithNote: (note: string) => Promise<boolean>;
  isRegeneratingWithNote: boolean;
  postingResult: NonNullable<StoredResume["postingResult"]> | null | undefined;
  originalFile: ReturnType<typeof useOriginalResumeFile>;
  paused: boolean;
  resume: StoredResume | null;
  onDemand: boolean;
  staleQueued: boolean;
  writeRequested: number | null;
  requestResume: () => Promise<StoredResume | null>;
}

export function ResumePaneContent({
  showLetter,
  writing,
  level,
  pendingLevel,
  writingLabel,
  draft,
  mode,
  wideEditor,
  explicitMode,
  reviewing,
  busy,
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
  regenerateWithNote,
  isRegeneratingWithNote,
  postingResult,
  originalFile,
  paused,
  resume,
  onDemand,
  staleQueued,
  writeRequested,
  requestResume,
}: ResumePaneContentProps) {
  return (
    <div
      className={cn(
        "flex min-h-0 flex-1 flex-col empty:hidden",
        showLetter && "hidden",
      )}
      data-resume-content
    >
      {writing && level !== "original" && pendingLevel !== "original" ? (
        // The written page's frame, kept while it is written, so the page
        // that arrives lands where the skeleton was.
        <div className="flex min-h-0 flex-1 flex-col gap-2">
          <ResumePaperSkeleton label={writingLabel} />
        </div>
      ) : draft ? (
        <ResumeEditablePaper
          mode={mode}
          wideEditor={wideEditor}
          explicitMode={explicitMode}
          reviewing={reviewing}
          busy={busy}
          writing={writing}
          draft={draft}
          editorRequest={editorRequest}
          reviewKey={reviewKey}
          setActiveTarget={setActiveTarget}
          view={view}
          displayed={displayed}
          showChanges={showChanges}
          resumeName={resumeName}
          job={job}
          editFromPreview={editFromPreview}
          promoteStaged={promoteStaged}
          selectedTargetId={selectedTargetId}
          stagedHtml={stagedHtml}
          baseProfile={baseProfile}
          setExpandedReview={setExpandedReview}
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
          level={level}
          regenerateWithNote={regenerateWithNote}
          isRegeneratingWithNote={isRegeneratingWithNote}
        />
      ) : postingResult ? (
        <div className="min-h-0 flex-1 overflow-auto">
          <ShortlistJobDetails
            key={job.id}
            job={job}
            postingResult={postingResult}
          />
          {level === "original" ? (
            <OriginalResumeFile state={originalFile} />
          ) : null}
        </div>
      ) : level === "original" ? (
        <OriginalResumeFile state={originalFile} />
      ) : paused || resume?.state === "failed" ? (
        <div className="min-h-0 flex-1 overflow-auto">
          <ShortlistJobDetails key={job.id} job={job} />
        </div>
      ) : onDemand && (!effectiveApplication || waitingForApproval) ? (
        <ResumeOnDemandPaper
          job={job}
          staleQueued={staleQueued}
          writeRequested={writeRequested}
          shownLevel={shownLevel}
          resumeName={resumeName}
          busy={busy}
          props={props}
          requestResume={requestResume}
        />
      ) : null}
    </div>
  );
}
