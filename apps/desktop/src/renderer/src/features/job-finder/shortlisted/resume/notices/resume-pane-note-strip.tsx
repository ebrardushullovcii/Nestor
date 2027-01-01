import type {
  JobDetail,
  ResumeDraft,
  ResumeLevel,
  ShortlistedApplication,
} from "@nestor/contracts";
import type { ResumePaneProps, PaneSnapshot } from "../resume-pane-model";
import type { NavigateFunction } from "react-router-dom";
import type { useResume } from "../use-resume";
import { type ResumeViewMode, type StoredResume } from "@nestor/contracts";
import type { StopReason } from "../../job/application-stop-reason";
import { CompactNotes } from "../../changes/review/compact-note";
import { buildResumeNoticeItems } from "./resume-pane-notices";
import { JOB_FINDER_SETTINGS_AI_HREF } from "../../../shared/navigation/job-finder-route-hrefs";

interface ResumePaneNoteStripProps {
  job: JobDetail;
  resume: StoredResume | null;
  draft: ResumeDraft | null;
  level: ResumeLevel | null;
  ready: boolean;
  writing: boolean;
  reviewing: boolean;
  paused: boolean;
  onDemand: boolean;
  busy: boolean;
  props: ResumePaneProps;
  canApply: boolean;
  showChanges: boolean;
  needsAggressiveApproval: boolean;
  waitingForApproval: boolean;
  failedApply: ShortlistedApplication | null;
  waitingForAi: boolean;
  stopReason: StopReason | null;
  effectiveApplication: ShortlistedApplication | null;
  applyHasTakenOver: boolean | null | undefined;
  employerNeedsYou: {
    company: string;
    employerKey: string;
    openTaskCount: number;
    questionCount: number;
    accessCount: number;
    waitingApplicationCount: number;
    samplePrompts: string[];
    taskIds: number[];
  } | null;
  effectiveEligibilityNote: string | null;
  staleQueued: boolean;
  staleReason: string | null;
  writeRequested: number | null;
  displayed: PaneSnapshot;
  notices: {
    isDismissed: (key: string | null) => boolean;
    dismiss: (key: string) => void;
  };
  aggressiveNoticeKey: string;
  employerNoticeKey: string | null;
  staleNoticeKey: string;
  failureNoticeKey: string | null;
  loadErrorKey: string | null;
  chooseView: (next: ResumeViewMode | "changes") => void;
  navigate: NavigateFunction;
  requestResume: () => Promise<StoredResume | null>;
  run: (
    work: () => Promise<StoredResume | null>,
  ) => Promise<StoredResume | null>;
  view: ReturnType<typeof useResume>;
}

export function ResumePaneNoteStrip({
  job,
  resume,
  draft,
  level,
  ready,
  writing,
  reviewing,
  paused,
  onDemand,
  busy,
  props,
  canApply,
  showChanges,
  needsAggressiveApproval,
  waitingForApproval,
  failedApply,
  waitingForAi,
  stopReason,
  effectiveApplication,
  applyHasTakenOver,
  employerNeedsYou,
  effectiveEligibilityNote,
  staleQueued,
  staleReason,
  writeRequested,
  displayed,
  notices,
  aggressiveNoticeKey,
  employerNoticeKey,
  staleNoticeKey,
  failureNoticeKey,
  loadErrorKey,
  chooseView,
  navigate,
  requestResume,
  run,
  view,
}: ResumePaneNoteStripProps) {
  return (() => {
    const noticeItems = buildResumeNoticeItems({
      job,
      resume,
      draft,
      level,
      ready,
      writing,
      reviewing,
      paused,
      onDemand,
      busy,
      applying: props.applying,
      canApply,
      showChanges,
      needsAggressiveApproval,
      waitingForApproval,
      failedApply,
      waitingForAi,
      stopReason,
      application: effectiveApplication,
      applyHasTakenOver: Boolean(applyHasTakenOver),
      employerNeedsYou,
      eligibilityNote: effectiveEligibilityNote,
      staleQueued,
      staleReason,
      writeRequestedForJob: writeRequested === job.id,
      loadError: displayed.loadError,
      isDismissed: notices.isDismissed,
      dismiss: notices.dismiss,
      aggressiveNoticeKey,
      employerNoticeKey,
      staleNoticeKey,
      failureNoticeKey,
      loadErrorKey,
      onChooseChanges: () => chooseView("changes"),
      onOpenNeedsYouEmployer: (company) =>
        void navigate(
          `/job-finder/actions?employer=${encodeURIComponent(company)}`,
        ),
      onOpenNeedsYou: () => void navigate("/job-finder/actions"),
      onOpenAiSettings: () => void navigate(JOB_FINDER_SETTINGS_AI_HREF),
      onRequestResume: () => void requestResume(),
      onRestorePrevious:
        resume?.previousLevel && resume.levelChangeId
          ? () =>
              void run(() =>
                window.nestor.resumes.run("undo_resume_level", {
                  jobId: job.id,
                  changeId: resume.levelChangeId!,
                }),
              )
          : undefined,
      onRefresh: () => void view.refresh(),
    });
    const lane = effectiveApplication?.lane;
    // A send Nestor is still settling itself is work in progress like
    // any other; only one the person can settle asks them to check.
    // A draft that is simply ready needs no note.
    const steady =
      lane === "unconfirmed"
        ? {
            short: "Check first",
            text: "Send unconfirmed. Check the site or mailbox in Applications before applying again.",
          }
        : lane === "ready"
          ? {
              short: "Ready to send",
              text: "Application prepared and ready to review in Applications.",
            }
          : lane === "needs_you" || lane === "parked"
            ? {
                short: "Needs your answer",
                text: "Application waiting on your answer in Needs you.",
              }
            : lane === "working"
              ? {
                  short: "In progress",
                  text: "Application in progress. Follow it in Applications.",
                }
              : effectiveApplication?.reason === "closed"
                ? { short: "Closed", text: "This posting is closed." }
                : null;
    const items =
      noticeItems.length > 0
        ? noticeItems
        : steady && draft && !reviewing && ready && !writing
          ? [{ id: `steady:${job.id}`, ...steady }]
          : noticeItems;
    return <CompactNotes items={items} key={`notes:${job.id}`} />;
  })();
}
