import type {
  ResumeDraft,
  ShortlistedApplication,
  JobDetail,
} from "@nestor/contracts";
import type { ResumePaneProps } from "../resume-pane-model";
import type { NavigateFunction } from "react-router-dom";
import { type StoredResume } from "@nestor/contracts";
import { ResumeFailureNotice } from "./resume-failure-notice";
import { JOB_FINDER_SETTINGS_AI_HREF } from "../../../shared/navigation/job-finder-route-hrefs";

interface ResumePaneFailureProps {
  draft: ResumeDraft | null;
  notices: {
    isDismissed: (key: string | null) => boolean;
    dismiss: (key: string) => void;
  };
  failureNoticeKey: string | null;
  applyHasTakenOver: boolean | null | undefined;
  busy: boolean;
  props: ResumePaneProps;
  canApply: boolean;
  effectiveApplication: ShortlistedApplication | null;
  navigate: NavigateFunction;
  resume: StoredResume | null;
  run: (
    work: () => Promise<StoredResume | null>,
  ) => Promise<StoredResume | null>;
  job: JobDetail;
  paused: boolean;
}

export function ResumePaneFailure({
  draft,
  notices,
  failureNoticeKey,
  applyHasTakenOver,
  busy,
  props,
  canApply,
  effectiveApplication,
  navigate,
  resume,
  run,
  job,
  paused,
}: ResumePaneFailureProps) {
  return !draft && !notices.isDismissed(failureNoticeKey) ? (
    <ResumeFailureNotice
      applyHasTakenOver={Boolean(applyHasTakenOver)}
      {...(failureNoticeKey
        ? { onDismiss: () => notices.dismiss(failureNoticeKey) }
        : {})}
      busy={busy || props.applying}
      canApply={canApply}
      hasApplication={Boolean(effectiveApplication)}
      onOpenAiSettings={() => void navigate(JOB_FINDER_SETTINGS_AI_HREF)}
      onOpenNeedsYou={() => void navigate("/job-finder/actions")}
      onRestorePrevious={
        resume?.previousLevel && resume.levelChangeId
          ? () =>
              void run(() =>
                window.nestor.resumes.run("undo_resume_level", {
                  jobId: job.id,
                  changeId: resume.levelChangeId!,
                }),
              )
          : undefined
      }
      paused={paused}
      resume={resume}
    />
  ) : null;
}
