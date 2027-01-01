import type { PaneSnapshot } from "./resume-pane-model";
import { useEffect, useMemo, useState } from "react";
import type { ResumeLevel } from "@nestor/contracts";
import { useNavigate } from "react-router-dom";
import { useToast } from "@renderer/components/ui/toast";
import { isMacPlatform, useListDetailRegionId } from "../../lists";
import {
  computeResumeBaseDiff,
  EMPTY_RESUME_BASE_DIFF,
} from "../changes/diff/resume-diff";
import { EmptyResumePane } from "./notices/empty-resume-pane";
import { useOriginalResumeFile } from "./original-resume";
import { resumePaneCommands } from "./controls/resume-pane-commands";
import {
  describeApprovalWait,
  describePaneApplication,
  describeResumeState,
  resumePaneNoticeKeys,
} from "./resume-pane-state";
import { ResumePaneSurface } from "./resume-pane-surface";
import type { ResumePaneProps } from "./resume-pane-model";
import { useResumeNoticeDismissals } from "./notices/resume-notice-dismissal";
import { useProfileResumeDefaults } from "./loading/use-profile-resume-defaults";

import {
  resumePreviewFocus,
  useResumeMode,
  useResumeModeRoute,
} from "./loading/use-resume-mode";
import {
  resolveVisibleDraft,
  useResumePaneSnapshot,
} from "./loading/use-resume-pane-snapshot";
import { useWideResumeEditor } from "../editor/use-wide-resume-editor";
import type { ResumeBaseProfile } from "../changes/diff/resume-diff-types";

function approvalLabels(sendsAutomatically: boolean) {
  const approveShortcut = isMacPlatform()
    ? ("⌘↵" as const)
    : ("Ctrl ↵" as const);
  return {
    applyLabel: sendsAutomatically ? ("Apply" as const) : ("Fill" as const),
    approveAndApplyLabel: sendsAutomatically
      ? ("Approve & apply" as const)
      : ("Approve & fill" as const),
    approveShortcut,
    approveShortcutHint: sendsAutomatically
      ? `${approveShortcut} approves & applies.`
      : `${approveShortcut} approves & fills for review.`,
  };
}

export function ResumePane(props: ResumePaneProps) {
  const { view, sendsAutomatically } = props;
  const labels = approvalLabels(sendsAutomatically);
  const { showToast } = useToast();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [exportingFormat, setExportingFormat] = useState<"pdf" | "docx" | null>(
    null,
  );
  const [regeneratingJobId, setRegeneratingJobId] = useState<number | null>(
    null,
  );
  const modes = useResumeMode();
  const baseProfile = useResumeBaseProfile();
  // Hold the new level in the toolbar while its rewrite is being requested.
  const [pendingLevel, setPendingLevel] = useState<ResumeLevel | null>(null);
  const detailId = useListDetailRegionId();
  const mode = modes.display;
  const snapshot = useResumePaneSnapshot({
    props,
    view,
    ...mode,
    pendingLevel,
    regeneratingJobId,
  });
  const { displayed, showLetter } = snapshot;
  const { job, resume, draft, effectiveApplication } = paneDocument(displayed);
  const profileDefaults = useProfileResumeDefaults(Boolean(job));
  const level = resume?.level ?? profileDefaults.level;
  const originalFile = useOriginalResumeFile(level === "original");
  const [writeRequested, setWriteRequested] = useState<number | null>(null);
  const unwritten = !resume || resume.state === "queued";
  useEffect(() => {
    if (!unwritten || writeRequested !== job?.id) setWriteRequested(null);
  }, [unwritten, job?.id, writeRequested]);
  const ready = resume?.state === "ready";
  const approved = Boolean(resume?.approvedAt);
  const needsAggressiveApproval = level === "aggressive" && !approved;
  const showChanges =
    mode.mode === "read" &&
    !showLetter &&
    Boolean(draft) &&
    (mode.preferChanges ?? needsAggressiveApproval);
  // Compute synchronously with the committed draft to keep the tab's width
  // stable on the first frame of a job switch.
  const diffSummary = useMemo(
    () =>
      draft
        ? computeResumeBaseDiff(draft, baseProfile)
        : EMPTY_RESUME_BASE_DIFF,
    [draft, baseProfile],
  );
  useResumeModeRoute(modes.routing, job, draft);
  const editor = useWideResumeEditor({ job });
  const notices = useResumeNoticeDismissals();
  const application = describePaneApplication({
    effectiveApplication,
    job,
    displayed,
  });
  if (!displayed || !job)
    return <EmptyResumePane {...props} detailId={detailId} />;

  const { waitingForApproval } = describeApprovalWait({
    needsAggressiveApproval,
    effectiveApplication,
  });
  const focus = resumePreviewFocus(modes, `${job.id}:${draft?.id}`);
  const doc = {
    job,
    displayed,
    resume,
    draft,
    view,
    level,
    effectiveApplication,
    baseProfile,
  };
  const busyState = {
    busy,
    pendingLevel,
    exportingFormat,
    regeneratingJobId,
    writeRequested,
  };
  const decision = {
    ready,
    approved,
    needsAggressiveApproval,
    waitingForApproval,
    sendsAutomatically,
    ...labels,
  };
  const { stagedHtml, promoteStaged, letterReady } = snapshot;
  const tabs = {
    ...mode,
    stagedHtml,
    promoteStaged,
    letterReady,
    showLetter,
    ...focus,
    ...editor,
    showChanges,
    diffSummary,
    letterIsSaved: Boolean(
      mode.letterSaved?.jobId === job.id && mode.letterSaved.saved,
    ),
  };
  const state = describeResumeState({
    ...doc,
    ...busyState,
    ...decision,
    ...tabs,
    ...application,
    profileDefaults,
    unwritten,
  });
  const noticeKeys = resumePaneNoticeKeys({
    ...doc,
    ...busyState,
    ...state,
    effectiveEmployerNeedsYou: displayed.employerNeedsYou,
  });
  const commands = resumePaneCommands({
    ...doc,
    ...busyState,
    ...decision,
    showToast,
    setBusy,
    setPendingLevel,
    setExportingFormat,
    setRegeneratingJobId,
    setWriteRequested,
  });
  return (
    <ResumePaneSurface
      document={doc}
      tabs={tabs}
      state={state}
      decision={decision}
      busyState={busyState}
      application={application}
      noticeKeys={noticeKeys}
      commands={commands}
      noticeDismissals={notices}
      originalFile={originalFile}
      pane={props}
      detailId={detailId}
      showToast={showToast}
      navigate={navigate}
    />
  );
}

function paneDocument(displayed: PaneSnapshot | null) {
  const job = displayed?.job ?? null;
  const resume = displayed?.resume ?? null;
  const draft = displayed
    ? resolveVisibleDraft(resume, displayed.rawDraft, displayed.dirty)
    : null;
  const effectiveApplication = displayed?.application ?? null;
  return { job, resume, draft, effectiveApplication };
}

function useResumeBaseProfile() {
  const [baseProfile, setBaseProfile] = useState<ResumeBaseProfile | null>(
    null,
  );
  useEffect(() => {
    let active = true;
    const jobsBridge = (
      window.nestor as Partial<typeof window.nestor> | undefined
    )?.jobs;
    if (!jobsBridge?.run) return undefined;
    void Promise.resolve(jobsBridge.run("get_profile", {}))
      .then((loaded) => {
        if (
          active &&
          loaded &&
          typeof loaded === "object" &&
          ("fields" in loaded || "experiences" in loaded)
        ) {
          setBaseProfile(loaded);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  return baseProfile;
}
