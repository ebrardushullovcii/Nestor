import type {
  JobDetail,
  ResumeDraft,
  ResumeLevel,
  ShortlistedApplication,
  StoredResume,
} from "@nestor/contracts";
import type { ToastInput } from "@renderer/components/ui/toast";
import type { NavigateFunction } from "react-router-dom";
import { ResumeApplicationControls } from "./resume-application-controls";
import { ResumeDocumentControls } from "./resume-document-controls";
import type { useOriginalResumeFile } from "./original-resume";
import { handleResumePaneKeys } from "./resume-pane-keys";
import { ResumePaneContent } from "./resume-pane-content";
import { ResumePaneFailure } from "./resume-pane-failure";
import { ResumePaneHeading } from "./resume-pane-heading";
import { ResumePaneNoteStrip } from "./resume-pane-note-strip";
import type { PaneSnapshot, ResumePaneProps } from "./resume-pane-model";
import type { resumePaneCommands } from "./resume-pane-commands";
import type {
  describePaneApplication,
  describeResumeState,
  resumePaneNoticeKeys,
} from "./resume-pane-state";
import { ResumeViewControls } from "./resume-view-controls";
import { ShortlistedCoverLetter } from "./shortlisted-cover-letter";
import type { ResumeBaseDiff, ResumeBaseProfile } from "./resume-diff-types";
import type { useResumeNoticeDismissals } from "./resume-notice-dismissal";
import type { resumePreviewFocus, useResumeMode } from "./use-resume-mode";
import type { useResumePaneSnapshot } from "./use-resume-pane-snapshot";
import type { useWideResumeEditor } from "./use-wide-resume-editor";

interface ResumePaneDocument {
  job: JobDetail;
  displayed: PaneSnapshot;
  draft: ResumeDraft | null;
  resume: StoredResume | null;
  view: ResumePaneProps["view"];
  level: ResumeLevel | null;
  effectiveApplication: ShortlistedApplication | null;
  baseProfile: ResumeBaseProfile | null;
}

type ResumePaneTabs = ReturnType<typeof useResumeMode>["display"] &
  Omit<ReturnType<typeof useResumePaneSnapshot>, "displayed"> &
  ReturnType<typeof resumePreviewFocus> &
  ReturnType<typeof useWideResumeEditor> & {
    showChanges: boolean;
    diffSummary: ResumeBaseDiff;
    letterIsSaved: boolean;
  };

interface ResumePaneSurfaceProps {
  document: ResumePaneDocument;
  tabs: ResumePaneTabs;
  state: ReturnType<typeof describeResumeState>;
  decision: {
    ready: boolean;
    approved: boolean;
    needsAggressiveApproval: boolean;
    waitingForApproval: boolean;
    sendsAutomatically: boolean;
    applyLabel: "Apply" | "Fill";
    approveAndApplyLabel: "Approve & apply" | "Approve & fill";
    approveShortcut: "⌘↵" | "Ctrl ↵";
    approveShortcutHint: string;
  };
  busyState: {
    busy: boolean;
    pendingLevel: ResumeLevel | null;
    exportingFormat: "pdf" | "docx" | null;
    writeRequested: number | null;
  };
  application: ReturnType<typeof describePaneApplication>;
  noticeKeys: ReturnType<typeof resumePaneNoticeKeys>;
  commands: ReturnType<typeof resumePaneCommands>;
  noticeDismissals: ReturnType<typeof useResumeNoticeDismissals>;
  originalFile: ReturnType<typeof useOriginalResumeFile>;
  pane: ResumePaneProps;
  detailId: string | undefined;
  showToast: (toast: ToastInput) => void;
  navigate: NavigateFunction;
}

export function ResumePaneSurface({
  document,
  tabs,
  state,
  decision,
  busyState,
  application,
  noticeKeys,
  commands,
  noticeDismissals,
  originalFile,
  pane,
  detailId,
  showToast,
  navigate,
}: ResumePaneSurfaceProps) {
  const { job, draft, displayed } = document;
  const whereText = [job.company, job.location].filter(Boolean).join(" · ");
  return (
    <section
      aria-label={`Resume for ${job.title}`}
      data-job-detail-id={job.id}
      data-resume-job-id={job.id}
      ref={tabs.detailRef}
      data-resume-mode={draft ? tabs.mode : undefined}
      onKeyDown={(event) =>
        handleResumePaneKeys(event, {
          ...document,
          ...tabs,
          ...state,
          ...decision,
          ...busyState,
          props: pane,
        })
      }
      // A single frame for the paper and the toolbar, with the four pixels
      // of frame padding above the title to leave the paper its height.
      className="@container/resume surface-panel-shell flex h-full min-h-0 min-w-0 flex-col gap-1 overflow-hidden rounded-(--radius-panel) border border-(--surface-panel-border) px-3 pt-1"
      id={detailId}
    >
      <ResumePaneHeading
        {...document}
        {...state}
        {...busyState}
        props={pane}
        whereText={whereText}
      />
      {/* The level and view tabs share their row. Document tools and the
          decision share the next row, keeping the paper's viewport. */}
      <div
        className={state.reviewing ? "hidden" : "flex min-w-0 flex-col gap-1"}
        data-resume-toolbar
      >
        <ResumeViewControls
          {...document}
          {...tabs}
          {...state}
          {...busyState}
          {...commands}
          {...decision}
        />
        <div
          className="flex min-w-0 max-w-full flex-wrap items-center gap-2 @min-[40rem]/resume:flex-nowrap"
          data-resume-toolbar-row="actions"
        >
          <ResumeDocumentControls
            {...document}
            {...tabs}
            {...state}
            {...busyState}
            {...commands}
            props={pane}
            originalFile={originalFile}
          />
          <ResumeApplicationControls
            {...document}
            {...state}
            {...decision}
            {...busyState}
            {...application}
            props={pane}
            navigate={navigate}
            showToast={showToast}
          />
        </div>
      </div>
      <ResumePaneNoteStrip
        {...document}
        {...tabs}
        {...state}
        {...decision}
        {...busyState}
        {...application}
        {...noticeKeys}
        {...commands}
        props={pane}
        notices={noticeDismissals}
        effectiveEligibilityNote={displayed.eligibilityNote}
        navigate={navigate}
      />
      <ResumePaneFailure
        {...document}
        {...state}
        {...busyState}
        {...noticeKeys}
        {...commands}
        props={pane}
        notices={noticeDismissals}
        navigate={navigate}
      />
      <ShortlistedCoverLetter
        job={job}
        onSavedChange={tabs.onLetterSavedChange}
        open={tabs.showLetter}
      />
      {/* Keep the desk mounted behind the letter and across job switches.
          The editor and review panes key their per-job state themselves. */}
      <ResumePaneContent
        {...document}
        {...tabs}
        {...state}
        {...decision}
        {...busyState}
        {...application}
        {...commands}
        props={pane}
        originalFile={originalFile}
      />
    </section>
  );
}
