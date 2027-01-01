import type {
  JobDetail,
  ResumeDraft,
  ResumeLevel,
  ShortlistedApplication,
  StoredResume,
} from "@nestor/contracts";
import type { ToastInput } from "@renderer/components/ui/toast";
import type { NavigateFunction } from "react-router-dom";
import { ResumeApplicationControls } from "../job/resume-application-controls";
import { ResumeDocumentControls } from "./controls/resume-document-controls";
import type { useOriginalResumeFile } from "./original-resume";
import { handleResumePaneKeys } from "./controls/resume-pane-keys";
import { ResumePaneContent } from "./resume-pane-content";
import { ResumePaneFailure } from "./notices/resume-pane-failure";
import { ResumePaneHeading } from "./controls/resume-pane-heading";
import { ResumePaneNoteStrip } from "./notices/resume-pane-note-strip";
import type { PaneSnapshot, ResumePaneProps } from "./resume-pane-model";
import type { resumePaneCommands } from "./controls/resume-pane-commands";
import type {
  describePaneApplication,
  describeResumeState,
  resumePaneNoticeKeys,
} from "./resume-pane-state";
import { ResumeViewControls } from "./controls/resume-view-controls";
import { ShortlistedCoverLetter } from "../cover-letter/shortlisted-cover-letter";
import type {
  ResumeBaseDiff,
  ResumeBaseProfile,
} from "../changes/diff/resume-diff-types";
import type { useResumeNoticeDismissals } from "./notices/resume-notice-dismissal";
import type { resumePreviewFocus, useResumeMode } from "./loading/use-resume-mode";
import type { useResumePaneSnapshot } from "./loading/use-resume-pane-snapshot";
import type { useWideResumeEditor } from "../editor/use-wide-resume-editor";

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
  const notes = (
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
  );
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
      // The detail title gets the same inset from the top as its adjacent controls.
      className="@container/resume surface-panel-shell flex h-full min-h-0 min-w-0 flex-col gap-1.5 overflow-hidden rounded-(--radius-panel) border border-(--surface-panel-border) px-3 pt-2"
      id={detailId}
    >
      <ResumePaneHeading
        {...document}
        {...state}
        {...busyState}
        props={pane}
        whereText={whereText}
        actions={
          state.reviewing ? null : (
            <>
              <ResumeDocumentControls
                {...document}
                {...tabs}
                {...state}
                {...busyState}
                {...commands}
                props={pane}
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
            </>
          )
        }
      />
      <div
        className={state.reviewing ? "hidden" : "min-w-0"}
        data-resume-toolbar
      >
        <ResumeViewControls
          {...document}
          {...tabs}
          {...state}
          {...busyState}
          {...commands}
          {...decision}
          originalFile={originalFile}
          notes={state.reviewing ? null : notes}
        />
      </div>
      {/* The expanded review hides the toolbar, so its notes stand alone. */}
      {state.reviewing ? notes : null}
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
