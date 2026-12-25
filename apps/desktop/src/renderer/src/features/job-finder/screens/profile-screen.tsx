import { getRunningResumeImportProgress } from "@renderer/features/job-finder/lib/profile-resume-panel-utils";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import type {
  CandidateProfile,
  EditableSourceInstructionArtifact,
  JobSearchPreferences,
  ProfileSetupState,
  ProfileSetupReviewActionOptions,
  ProfileSetupStep,
  ResumeImportFieldCandidateSummary,
  ResumeImportProgressEvent,
  ResumeImportRun,
  ProfileOverview,
  ResumeTimelineRepairAction,
  SourceInstructionArtifact,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { useToast } from "@renderer/components/ui/toast";
import {
  describeResumeIdentityOwnershipChoice,
  useResumeSourceNameForProfile,
} from "@nestor/job-finder/resume-identity";
import { LockedScreenLayout } from "../components/locked-screen-layout";
import { ProfileActiveSectionContent } from "../components/profile/profile-active-section-content";
import {
  PROFILE_SECTION_SCROLL_AREA_ID,
  focusProfileDeepLink,
  resetProfileSectionScroll,
  type ProfileDeepLinkFocus,
} from "../components/profile/profile-deep-link-focus";
import { buildProfileSectionStarterQuestion } from "../components/profile/profile-copilot-prompts";
import {
  isActionableResumeImportCandidate,
  ProfileResumePanel,
} from "../components/profile/profile-resume-panel";
import { ProfileReadyBanner } from "../components/profile/profile-ready-banner";
import {
  focusProfileImportSuggestion,
  getImportSuggestionFormRecordId,
  getNeedsYouSuggestionPath,
  getProfileImportSuggestionDestination,
} from "../components/profile/profile-import-suggestion-navigation";
import { useProfileAutosave } from "@renderer/features/profile-store/use-profile-autosave";
import { ProfileSetupReviewQueueCard } from "../components/profile/setup/profile-setup-screen-sections";
import {
  formatProfileSetupReviewValue,
  isEmptyImportSuggestionItem,
} from "../components/profile/setup/profile-setup-screen-helpers";
import { getSavedValueForImportSuggestion } from "../components/profile/profile-import-suggestion-saved-value";
import {
  areEquivalentExperienceRecords,
  areEquivalentEducationRecords,
} from "@nestor/job-finder/resume-record-identity";
import { getJobFinderScrollBehavior } from "../lib/job-finder-scroll-behavior";

import { ResumeIdentityChoiceNotice } from "../components/profile/resume-identity-choice-notice";
import { ProfileSectionTabs } from "../components/profile/profile-section-tabs";
import { useProfileSetupStatusItem } from "../components/profile/profile-setup-reminder";
import {
  PageHeaderStack,
  type PageStatusItem,
} from "../components/page-header";
import {
  buildProfilePayload,
  buildSearchPreferencesPayload,
} from "../lib/profile-editor";
import { type ProfileSection } from "../lib/profile-screen-progress";
import {
  buildCanonicalAwareProfilePayload,
  useProfileScreenForms,
} from "./profile-screen-hooks";
import { AskAssistantButton } from "../assistant/ask-assistant-button";
import type { SiteDebugActions } from "../components/profile/profile-discovery-target-row";
import { useAssistantContextSource } from "../assistant/assistant-provider";
import {
  flattenDirtyFields,
  profileFieldForEditorPath,
} from "../assistant/assistant-context-capture";

function parseProfileSection(value: string | null): ProfileSection | null {
  switch (value) {
    case "basics":
    case "experience":
    case "background":
    case "preferences":
    case "sources":
    case "files":
    case "answers":
      return value;
    default:
      return null;
  }
}

type ProfileScreenPendingActions = {
  analyzeProfile: boolean;
  importResume: boolean;
  profileCopilotBusy: boolean;
  profileMutation: boolean;
  profileSetup: boolean;
  profileReviewItem: (reviewItemId: string) => boolean;
  sourceDebug: (targetId: string) => boolean;
  sourceInstruction: (targetId: string) => boolean;
};

export function ProfileScreen(props: {
  experienceOptions?: readonly { value: string; label: string }[];
  projectOptions?: readonly { value: string; label: string }[];
  recordPaging?: ReactNode;
  recordStatus?: ReactNode;
  recordSummary?: Pick<ProfileOverview, "counts">;
  sourceInfo?: { hasResumeText: boolean; hasSavedResumeFile: boolean };
  actionState: { message: string | null };
  /** Sticky refusal from the last failed resume upload/analysis. */
  importError?: string | null;
  onDismissImportError?: () => void;
  importResumeGuardMessage: string | null;
  pendingActions: ProfileScreenPendingActions;
  onApplyProfileSetupReviewAction: (
    reviewItemId: string,
    action: "confirm" | "dismiss" | "clear_value",
    options?: ProfileSetupReviewActionOptions,
  ) => void;
  onAnalyzeProfileFromResume: () => void;
  onImportResume: () => void;
  /** Imports again the file a stopped import saved; no file picker. */
  onRetryInterruptedImport?: () => void;
  onApplyResumeTimelineRepairAction: (
    runId: string,
    proposalId: string,
    action: ResumeTimelineRepairAction,
  ) => Promise<void>;
  onProfileSurfaceDirtyChange: (
    dirty: boolean,
    blockNavigation?: boolean,
  ) => void;
  /**
   * Hands the shell a way to save the current edits now (the leave dialog's
   * Save), or null when this screen goes away. The save resolves false when
   * the edits could not be saved; the screen says why.
   */
  onLeaveSaveChange?: (save: (() => Promise<boolean>) | null) => void;
  /**
   * Hands the shell a callback for "Discard and leave" so autosave does not
   * flush the discarded draft on unmount.
   */
  onLeaveDiscardChange?: (discard: (() => void) | null) => void;
  /**
   * Reports each user-authored draft edit so the shell can retire an
   * exact-request save retry captured before the edit.
   */
  onProfileSurfaceDraftEdited?: () => void;
  onResumeProfileSetup: (step?: ProfileSetupStep) => void;
  onRunSourceDebug: (
    targetId: string,
    options?: { readabilityTimeoutMs?: number },
  ) => void;
  onSaveSourceInstructionArtifact: (
    targetId: string,
    artifact: EditableSourceInstructionArtifact,
  ) => void;
  /** Job sites' Check selected: Profile's bulk site check for these sites. */
  onCheckSites?: SiteDebugActions["onCheckSites"];
  isSiteCheckRunning?: boolean | undefined;
  onDiscardEdits?: (() => Promise<void>) | undefined;
  onPreserveEdits?:
    | ((
        profile: CandidateProfile,
        goals: JobSearchPreferences,
        baseline: { profile: CandidateProfile; goals: JobSearchPreferences },
      ) => Promise<void>)
    | undefined;
  onSaveAll: (
    profile: CandidateProfile,
    searchPreferences: JobSearchPreferences,
    savedSection?: "sources",
    baseline?: { profile: CandidateProfile; goals: JobSearchPreferences },
  ) => Promise<boolean | void> | void;
  latestResumeImportReviewCandidates: readonly ResumeImportFieldCandidateSummary[];
  latestResumeImportRun: ResumeImportRun | null;
  resumeImportProgress: ResumeImportProgressEvent | null;
  profile: CandidateProfile;
  profileSetupState: ProfileSetupState;
  searchPreferences: JobSearchPreferences;
  sourceInstructionArtifacts: readonly SourceInstructionArtifact[];
}) {
  const {
    importResumeGuardMessage,
    pendingActions,
    onAnalyzeProfileFromResume,
    onImportResume,
    onApplyResumeTimelineRepairAction,
    onProfileSurfaceDirtyChange,
    onProfileSurfaceDraftEdited,
    onResumeProfileSetup,
    onRunSourceDebug,
    onSaveSourceInstructionArtifact,
    onCheckSites,
    isSiteCheckRunning,
    onSaveAll,
    latestResumeImportReviewCandidates,
    latestResumeImportRun,
    resumeImportProgress,
    profile,
    profileSetupState,
    searchPreferences,
    sourceInstructionArtifacts,
  } = props;

  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const requestedSection = searchParams.get("section");
  const requestedFocus = searchParams.get("focus");
  const [resumeDetailsOpen, setResumeDetailsOpen] = useState(false);
  const [activeSection, setActiveSection] = useState<ProfileSection>(
    parseProfileSection(requestedSection) ?? "basics",
  );
  const pendingImportSuggestionRef =
    useRef<ResumeImportFieldCandidateSummary | null>(null);
  const [importSuggestionFocusRequest, setImportSuggestionFocusRequest] =
    useState(0);
  // A review item's edit action asked for this drafted record. Unsaved
  // imported suggestions are shown in their list only once asked for.
  const [suggestionFocusRecord, setSuggestionFocusRecord] = useState<{
    section: "experience" | "background";
    recordId: string;
    signal: string;
  } | null>(null);
  const {
    editBaseline,
    expectOwnSave,
    backgroundArrays,
    backgroundMergeNotice,
    discardEditsAndReloadCanonical,
    draftProfileResult,
    draftDiffers,
    draftSearchPreferencesResult,
    experienceArray,
    hasBackgroundConflict,
    hasUserDraftChanges,
    overviewProfile,
    preferencesForm,
    profileForm,
    sections: pageSections,
    readiness,
    setValidationMessage,
    validationMessage,
  } = useProfileScreenForms({
    latestResumeImportReviewCandidates,
    ...(onProfileSurfaceDraftEdited
      ? { onDraftEdited: onProfileSurfaceDraftEdited }
      : {}),
    profile,
    searchPreferences,
  });
  const sections = pageSections.map((section) => {
    const summary = props.recordSummary;
    if (!summary) return section;
    if (section.id === "experience" && summary.counts.experiences)
      return { ...section, progress: { filled: 1, total: 1, percent: 100 } };
    if (
      section.id === "background" &&
      Object.entries(summary.counts).some(
        ([kind, count]) => kind !== "experiences" && count > 0,
      )
    )
      return { ...section, progress: { filled: 1, total: 1, percent: 100 } };
    return section;
  });

  // A freshly mounted section already starts at the top; resetting it on
  // mount only forced a layout of the whole new screen.
  const scrolledSectionRef = useRef(activeSection);
  useEffect(() => {
    if (scrolledSectionRef.current === activeSection) return;
    scrolledSectionRef.current = activeSection;
    resetProfileSectionScroll();
  }, [activeSection]);

  useEffect(() => {
    const candidate = pendingImportSuggestionRef.current;
    if (!candidate) {
      return;
    }

    let focusFrame = 0;
    let attemptsRemaining = 12;
    const focusWhenReady = () => {
      const review = document.getElementById(
        `profile-import-review-${candidate.id}`,
      );
      if (review) {
        review.scrollIntoView?.({
          behavior: getJobFinderScrollBehavior(window),
          block: "center",
        });
        review.focus({ preventScroll: true });
        pendingImportSuggestionRef.current = null;
        return;
      }
      if (focusProfileImportSuggestion(candidate)) {
        pendingImportSuggestionRef.current = null;
        return;
      }

      if (attemptsRemaining <= 0) {
        return;
      }

      attemptsRemaining -= 1;
      focusFrame = window.requestAnimationFrame(focusWhenReady);
    };

    focusFrame = window.requestAnimationFrame(focusWhenReady);
    return () => window.cancelAnimationFrame(focusFrame);
  }, [activeSection, importSuggestionFocusRequest]);

  useEffect(() => {
    const parsedSection = parseProfileSection(requestedSection);
    if (!parsedSection) {
      return;
    }

    const requestedDeepLink =
      requestedFocus === "job-sources" ||
      requestedFocus === "projects" ||
      requestedFocus === "work-eligibility" ||
      requestedFocus === "target-roles" ||
      requestedFocus === "work-modes"
        ? (requestedFocus as ProfileDeepLinkFocus)
        : null;
    const destinationSection =
      requestedDeepLink === "job-sources"
        ? "sources"
        : requestedDeepLink === "projects"
          ? "background"
          : requestedDeepLink === "work-eligibility" ||
              requestedDeepLink === "target-roles" ||
              requestedDeepLink === "work-modes"
            ? "preferences"
            : parsedSection;

    if (activeSection !== destinationSection) {
      setActiveSection(destinationSection);
      return;
    }

    if (!requestedDeepLink) {
      return;
    }

    let focusFrame = 0;
    let attemptsRemaining = 12;
    const focusWhenReady = () => {
      if (focusProfileDeepLink(requestedDeepLink) || attemptsRemaining <= 0) {
        return;
      }

      attemptsRemaining -= 1;
      focusFrame = window.requestAnimationFrame(focusWhenReady);
    };
    const renderFrame = window.requestAnimationFrame(focusWhenReady);

    return () => {
      window.cancelAnimationFrame(renderFrame);
      window.cancelAnimationFrame(focusFrame);
    };
  }, [activeSection, requestedFocus, requestedSection]);

  const activeSectionPanelId = "profile-section-panel";
  const pendingSetupItems = profileSetupState.reviewItems.filter(
    (item) => item.status === "pending",
  );
  const importCandidateById = new Map(
    latestResumeImportReviewCandidates.map((candidate) => [
      candidate.id,
      candidate,
    ]),
  );
  // The resume strip counts only suggestions with something to confirm; the
  // "N of M" sentence counts the same set.
  const actionableReviewCandidateCount =
    latestResumeImportReviewCandidates.filter(
      isActionableResumeImportCandidate,
    ).length;
  const sectionReviewItems = pendingSetupItems
    .filter((item) => {
      const candidate = item.sourceCandidateId
        ? importCandidateById.get(item.sourceCandidateId)
        : null;
      return (
        candidate &&
        // Older imports stored suggestions with no value as review items;
        // they are not cards to confirm.
        !isEmptyImportSuggestionItem(item, candidate) &&
        getProfileImportSuggestionDestination(candidate).section ===
          activeSection
      );
    })
    .map((item) => ({
      ...item,
      savedStatus: item.status,
      statusSource: "saved" as const,
    }));
  // The renderer receives no progress event until a native picker has
  // returned a file. Treat that picker-only phase as recoverable rather than
  // freezing every profile field behind an unresolved local pending flag.
  const runningImportProgress = getRunningResumeImportProgress(
    latestResumeImportRun,
  );
  const importProgress = resumeImportProgress ?? runningImportProgress;
  const importPending =
    pendingActions.importResume || runningImportProgress !== null;
  const isResumeImportProcessing = importPending && importProgress !== null;
  const resumeAnalysisPending =
    isResumeImportProcessing || pendingActions.analyzeProfile;
  // Unfinished setup and a running resume update are conditions shown on
  // the header status line, not cards above the tabs (ADR 0044).
  const setupStatusItem = useProfileSetupStatusItem({
    currentStep: profileSetupState.currentStep,
    enabled: profileSetupState.status !== "completed",
    isResumePending: pendingActions.profileSetup,
    onResume: onResumeProfileSetup,
    readiness,
    reviewItems: pendingSetupItems,
  });
  const profileStatusItems: PageStatusItem[] = [
    ...(setupStatusItem ? [setupStatusItem] : []),
    ...(resumeAnalysisPending
      ? [
          {
            id: "resume-update",
            tone: "info" as const,
            text: "Your resume update is running. Edits still save; newer changes are protected if they overlap the import.",
          },
        ]
      : []),
  ];
  // Job sources and Files hold no profile facts, so the assistant talks about
  // preferences while either tab is open.
  const copilotSection =
    activeSection === "sources" ||
    activeSection === "files" ||
    activeSection === "answers"
      ? "preferences"
      : activeSection;
  // The profile editor as the person sees it, for the assistant (ADR 0037):
  // the section, and the fields with unsaved edits and their values.
  useAssistantContextSource("profile-editor", () => {
    const dirtyPaths = [
      ...flattenDirtyFields(profileForm.formState.dirtyFields),
      ...flattenDirtyFields(preferencesForm.formState.dirtyFields),
    ];
    const dirtyFields = [...new Set(dirtyPaths.map(profileFieldForEditorPath))];
    const values = {
      ...profileForm.getValues(),
      ...preferencesForm.getValues(),
    } as Record<string, unknown>;
    const unsavedValues: Record<string, unknown> = {};
    for (const root of new Set(
      dirtyPaths.map((path) => path.split(".")[0] ?? path),
    )) {
      if (Object.keys(unsavedValues).length >= 20) break;
      const value: unknown = values[root];
      if (JSON.stringify(value ?? "").length < 4_000)
        unsavedValues[root] = value;
    }
    return {
      sectionLabel: activeSection,
      editor: {
        editor: "profile",
        savedRevision: null,
        draftVersion: dirtyPaths.length,
        dirtyFields: dirtyFields.slice(0, 80),
        unsavedValues,
        section: copilotSection,
        selection: null,
      },
    };
  });
  const starterQuestion = buildProfileSectionStarterQuestion(
    profileSetupState.reviewItems,
    copilotSection,
  );

  const identityChoiceProfile =
    buildProfilePayload(profile, profileForm.getValues()).payload ??
    overviewProfile;

  function handleSaveAll() {
    const profileResult = buildCanonicalAwareProfilePayload({
      draftValues: profileForm.getValues(),
      dirtyFields: profileForm.formState.dirtyFields,
      latestResumeImportReviewCandidates,
      profile,
    });

    if (!profileResult.payload) {
      setValidationMessage(
        profileResult.validationMessage ?? "Profile data is invalid.",
      );
      return;
    }

    const preferencesResult = buildSearchPreferencesPayload(
      searchPreferences,
      preferencesForm.getValues(),
    );

    if (!preferencesResult.payload) {
      setValidationMessage(
        preferencesResult.validationMessage ??
          "Search preferences are invalid.",
      );
      return;
    }

    setValidationMessage(null);
    expectOwnSave(profileResult.payload, preferencesResult.payload);
    return onSaveAll(
      profileResult.payload,
      preferencesResult.payload,
      activeSection === "sources" ? "sources" : undefined,
      editBaseline,
    );
  }

  const [typing, setTyping] = useState(false);
  const autosave = useProfileAutosave({
    value:
      draftDiffers &&
      draftProfileResult.payload &&
      draftSearchPreferencesResult.payload
        ? {
            profile: draftProfileResult.payload,
            goals: draftSearchPreferencesResult.payload,
            baseline: editBaseline,
          }
        : null,
    // Keep the preserved draft until text AND deferred visual writes finish.
    // The form hook rebases disjoint changes and still flags true overlaps.
    // Never flush an unresolved background conflict on unmount.
    blocked: hasBackgroundConflict || importPending,
    flushOnUnmount: !hasBackgroundConflict,
    preserve: props.onPreserveEdits
      ? ({ profile, goals, baseline }) =>
          props.onPreserveEdits!(profile, goals, baseline)
      : undefined,
    save: ({ profile: nextProfile, goals, baseline }) => {
      expectOwnSave(nextProfile, goals);
      return onSaveAll(nextProfile, goals, undefined, baseline);
    },
  });
  const blockNavigation =
    hasBackgroundConflict ||
    Boolean(
      autosave.error ||
      draftProfileResult.validationMessage ||
      draftSearchPreferencesResult.validationMessage,
    );
  useEffect(() => {
    onProfileSurfaceDirtyChange(hasUserDraftChanges, blockNavigation);
    return () => onProfileSurfaceDirtyChange(false);
  }, [hasUserDraftChanges, blockNavigation, onProfileSurfaceDirtyChange]);

  // The leave dialog's Save: autosave's own write, now. A draft that cannot
  // be saved as it stands (a field to fix, a change made elsewhere to settle
  // first) stays, and the page already says why.
  const saveBeforeLeaving = async (): Promise<boolean> => {
    if (hasBackgroundConflict) return false;
    if (!draftDiffers) return true;
    if (!draftProfileResult.payload || !draftSearchPreferencesResult.payload)
      return false;
    return autosave.saveNow();
  };
  const leaveSave = useRef(saveBeforeLeaving);
  leaveSave.current = saveBeforeLeaving;
  const { onLeaveSaveChange, onLeaveDiscardChange } = props;
  useEffect(() => {
    if (!onLeaveSaveChange) return;
    onLeaveSaveChange(() => leaveSave.current());
    return () => onLeaveSaveChange(null);
  }, [onLeaveSaveChange]);
  const leaveDiscard = useRef(() => {
    autosave.cancel();
    void props.onDiscardEdits?.();
  });
  leaveDiscard.current = () => {
    autosave.cancel();
    void props.onDiscardEdits?.();
  };
  useEffect(() => {
    if (!onLeaveDiscardChange) return;
    onLeaveDiscardChange(() => leaveDiscard.current());
    return () => onLeaveDiscardChange(null);
  }, [onLeaveDiscardChange]);

  function handleResumeIdentityChoice(choice: "profile_name" | "resume_name") {
    const profileResult = buildCanonicalAwareProfilePayload({
      draftValues: profileForm.getValues(),
      dirtyFields: profileForm.formState.dirtyFields,
      latestResumeImportReviewCandidates,
      profile,
    });
    const preferencesResult = buildSearchPreferencesPayload(
      searchPreferences,
      preferencesForm.getValues(),
    );
    if (!profileResult.payload || !preferencesResult.payload) {
      setValidationMessage(
        profileResult.validationMessage ??
          preferencesResult.validationMessage ??
          "Save the valid profile fields before choosing a resume name.",
      );
      return;
    }

    const nextProfile =
      choice === "profile_name"
        ? {
            ...profileResult.payload,
            resumeIdentityOwnership: describeResumeIdentityOwnershipChoice(
              profileResult.payload,
            ).acknowledgement,
          }
        : useResumeSourceNameForProfile(profileResult.payload);
    setValidationMessage(null);
    expectOwnSave(nextProfile, preferencesResult.payload);
    void onSaveAll(nextProfile, preferencesResult.payload, undefined, editBaseline);
  }

  function handleReviewImportSuggestion(
    candidate: ResumeImportFieldCandidateSummary,
  ) {
    const { section } = getProfileImportSuggestionDestination(candidate);
    if (!section) {
      void getNeedsYouSuggestionPath(candidate).then((path) => navigate(path));
      return;
    }
    pendingImportSuggestionRef.current = candidate;
    setActiveSection(section);
    setImportSuggestionFocusRequest((current) => current + 1);
  }

  function handleSectionChange(section: ProfileSection) {
    setActiveSection(section);
    const nextSearchParams = new URLSearchParams(searchParams);
    nextSearchParams.set("section", section);
    nextSearchParams.delete("focus");
    setSearchParams(nextSearchParams, {
      replace: true,
      state: location.state as unknown,
    });
  }

  // A merge that kept the person's edits needs nothing from them, so it is
  // a toast; a conflict needs a choice and stays as the box below (ADR 0042).
  const { showToast } = useToast();
  useEffect(() => {
    if (!backgroundMergeNotice || hasBackgroundConflict) return;
    showToast({
      id: "profile-background-merge",
      title: "Profile updated in the background",
      description:
        "Your latest edits were kept while the saved profile updated.",
    });
  }, [backgroundMergeNotice, hasBackgroundConflict, showToast]);

  // F80/F17: the resume strip belongs to the tabs its resume fills (Basics,
  // Work history, Background, Files), not to Job sites, Preferences, or Saved
  // answers unless an import, error, or pending suggestion needs attention.
  const hasResumeImportActivity =
    importPending ||
    Boolean(props.importError) ||
    actionableReviewCandidateCount > 0 ||
    resumeDetailsOpen;
  const hideResumePanelForTab =
    activeSection === "sources" ||
    ((activeSection === "preferences" || activeSection === "answers") &&
      !hasResumeImportActivity);
  const resumePanel =
    hideResumePanelForTab ? null : (
      <ProfileResumePanel
        {...(props.sourceInfo ? { sourceInfo: props.sourceInfo } : {})}
        // The resume is shown once: this strip, which swaps in
        // the full import summary (imported details, timeline
        // repairs) on Details instead of repeating it at the foot
        // of Basics.
        compact={!resumeDetailsOpen}
        onToggleDetails={() => setResumeDetailsOpen((open) => !open)}
        importDisabledReason={importResumeGuardMessage}
        importError={props.importError ?? null}
        {...(props.onDismissImportError
          ? { onDismissImportError: props.onDismissImportError }
          : {})}
        isProfileReady={profileSetupState.status === "completed"}
        isAnalyzeProfilePending={pendingActions.analyzeProfile}
        isImportResumePending={importPending}
        latestResumeImportReviewCandidates={latestResumeImportReviewCandidates}
        latestResumeImportRun={latestResumeImportRun}
        resumeImportProgress={importProgress}
        onAnalyzeProfileFromResume={onAnalyzeProfileFromResume}
        onApplyTimelineRepairAction={(proposalId, action) => {
          if (!latestResumeImportRun) {
            return Promise.reject(
              new Error("The resume import run is no longer available."),
            );
          }
          return onApplyResumeTimelineRepairAction(
            latestResumeImportRun.id,
            proposalId,
            action,
          );
        }}
        onImportResume={onImportResume}
        {...(props.onRetryInterruptedImport
          ? {
              onRetryInterruptedImport: props.onRetryInterruptedImport,
            }
          : {})}
        onReviewImportSuggestion={handleReviewImportSuggestion}
        profileForm={profileForm}
        profile={overviewProfile}
      />
    );

  return (
    <LockedScreenLayout
      bottomContent={
        backgroundMergeNotice && hasBackgroundConflict ? (
          <div
            className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-(--surface-panel-border) border-l-2 border-l-(--warning-border) bg-(--surface-panel) px-4 py-2 text-sm leading-6 text-foreground sm:px-5"
            role="status"
          >
            <span className="flex min-w-0 items-center gap-2">
              <span
                aria-hidden="true"
                className="size-1.5 shrink-0 rounded-full bg-(--warning-text)"
              />
              <span>{backgroundMergeNotice}</span>
            </span>
            {hasBackgroundConflict ? (
              <Button
                onClick={() => {
                  discardEditsAndReloadCanonical();
                  void props.onDiscardEdits?.();
                }}
                size="compact"
                type="button"
                variant="outline"
              >
                Discard my edits and reload
              </Button>
            ) : null}
          </div>
        ) : undefined
      }
      contentClassName="grid min-h-0 grid-rows-[minmax(0,1fr)_auto] gap-2 pb-1 xl:overflow-clip"
      topClassName="grid gap-2 pb-1"
      topContent={
        <>
          <PageHeaderStack
            title="Profile"
            description="Everything Job Finder knows about you. Edit any field or ask the assistant."
            statusItems={profileStatusItems}
            actions={
              <>
                {/* The save status, in the title row ("Saving…", "Profile
                      saved.", an error with Try again): it changes words,
                      never height, so nothing below it moves. */}
                <div
                  className="flex min-w-0 max-w-[28rem] items-center gap-2 text-sm text-foreground-muted"
                  data-profile-save-status
                  role="status"
                >
                  {autosave.error ? (
                    <>
                      <span className="min-w-0 truncate" title={autosave.error}>
                        {autosave.error}
                      </span>
                      <Button
                        onClick={autosave.retry}
                        size="toolbar"
                        variant="outline"
                      >
                        Try again
                      </Button>
                    </>
                  ) : (
                    <span className="min-w-0 truncate">
                      {validationMessage ??
                        draftProfileResult.validationMessage ??
                        draftSearchPreferencesResult.validationMessage ??
                        (pendingActions.profileMutation || draftDiffers
                          ? "Saving…"
                          : typing
                            ? "Not saved yet. Press Enter or leave the field to add it."
                            : ((props.actionState.message &&
                              (resumePanel === null ||
                                props.actionState.message !== props.importError)
                                ? props.actionState.message
                                : null) ?? "Changes save automatically."))}
                    </span>
                  )}
                </div>
                <AskAssistantButton
                  prompt={starterQuestion ?? undefined}
                  mention={{
                    kind: "profile_section",
                    id: copilotSection,
                    label: `Profile: ${copilotSection}`,
                  }}
                />
              </>
            }
          />
          {profileSetupState.status === "completed" ? (
            <ProfileReadyBanner
              completedAt={profileSetupState.completedAt}
              completionIdentity={`${profile.id}:${profileSetupState.completedAt ?? "completed"}`}
            />
          ) : null}
        </>
      }
    >
      <section
        className="grid min-h-124 min-w-0 grid-cols-[minmax(0,1fr)] gap-(--gap-content) xl:h-full xl:min-h-0"
        // Text typed into a field that keeps it until the field is left (a
        // skill, a list entry) is not in the draft yet: the save line says
        // so instead of "Profile saved." beside it.
        onBlur={() => setTyping(false)}
        onInput={({ target }) => {
          if (
            target instanceof HTMLInputElement &&
            target.hasAttribute("data-profile-list-input")
          )
            setTyping(Boolean(target.value.trim()));
        }}
        onKeyDown={({ key, target }) => {
          if (
            key === "Enter" &&
            target instanceof HTMLInputElement &&
            target.hasAttribute("data-profile-list-input")
          )
            setTyping(false);
        }}
      >
        {/* One column no wider than the page: an auto column took the tab
            strip's and the resume strip's whole width, running them and the
            card past the window's edge at larger text. */}
        <div className="grid min-h-0 min-w-0 grid-cols-[minmax(0,1fr)] gap-2 xl:grid-rows-[auto_minmax(0,1fr)]">
          {/* Clip without creating a scroll owner between the tabs and the
              route scroller, so the tabs stay pinned as the profile moves. */}
          <div className="sticky top-0 z-30 bg-(--background)">
            <ProfileSectionTabs
              activeSection={activeSection}
              onSectionChange={handleSectionChange}
              panelId={activeSectionPanelId}
              sections={sections}
            />
          </div>

          <div className="surface-panel-shell relative flex min-h-0 flex-col overflow-hidden rounded-(--radius-field) border border-(--surface-panel-border-active-soft)">
            {/* The compact strip heads the card, outside the scroller, so it
                runs to the card's edge instead of stopping at the scroll
                lane. The collapsed Assistant is portalled into the pinned
                save footer, so the strip needs no launcher clearance. */}
            {resumeDetailsOpen ? null : resumePanel}
            <div
              className="min-h-0 flex-1 overflow-y-auto"
              data-locked-pane-scroll-region
              id={PROFILE_SECTION_SCROLL_AREA_ID}
            >
              {/* Open, the full import summary scrolls with the section. */}
              {resumeDetailsOpen && resumePanel ? (
                <div className="px-3 sm:px-4">{resumePanel}</div>
              ) : null}
              <div
                aria-labelledby={`${activeSection}-tab`}
                className="relative z-0 p-3 sm:px-4 sm:py-3"
                id={activeSectionPanelId}
                role="tabpanel"
              >
                {sectionReviewItems.length > 0 ? (
                  <div className="mb-4">
                    <ProfileSetupReviewQueueCard
                      compact
                      title="Review imported suggestions"
                      // Counts agree with the resume strip: it counts every
                      // suggestion; this card says how many are on this tab.
                      description={`${
                        sectionReviewItems.length <
                        actionableReviewCandidateCount
                          ? `${sectionReviewItems.length} of the ${actionableReviewCandidateCount} suggestions from your resume ${sectionReviewItems.length === 1 ? "is" : "are"} on this tab. `
                          : ""
                      }Compare each with your saved profile, then confirm or dismiss it.`}
                      actionsDisabledReason={
                        hasUserDraftChanges
                          ? "Save your profile changes before reviewing imported suggestions."
                          : pendingActions.profileMutation ||
                              pendingActions.profileSetup ||
                              resumeAnalysisPending
                            ? "Wait for the current profile update to finish."
                            : null
                      }
                      isReviewItemPending={pendingActions.profileReviewItem}
                      items={sectionReviewItems}
                      latestResumeImportReviewCandidates={
                        latestResumeImportReviewCandidates
                      }
                      profile={profile}
                      onApplyReviewAction={
                        props.onApplyProfileSetupReviewAction
                      }
                      getSavedValue={(item) => {
                        const candidate = item.sourceCandidateId
                          ? importCandidateById.get(item.sourceCandidateId)
                          : null;
                        if (candidate?.target.section === "experience") {
                          const saved = profile.experiences.find(
                            (record) =>
                              record.id === candidate.target.recordId ||
                              areEquivalentExperienceRecords(
                                record,
                                candidate.value,
                              ),
                          );
                          return saved
                            ? formatProfileSetupReviewValue({
                                ...saved,
                                isDraft: null,
                              })
                            : "No saved role matches this suggestion.";
                        }
                        if (candidate?.target.section === "education") {
                          const saved = profile.education.find(
                            (record) =>
                              record.id === candidate.target.recordId ||
                              areEquivalentEducationRecords(
                                record,
                                candidate.value,
                              ),
                          );
                          return saved
                            ? formatProfileSetupReviewValue({
                                ...saved,
                                isDraft: null,
                              })
                            : "No saved education matches this suggestion.";
                        }
                        return candidate
                          ? getSavedValueForImportSuggestion(
                              candidate,
                              profile,
                              searchPreferences,
                            )
                          : null;
                      }}
                      onEditReviewItem={(item) => {
                        const candidate = item.sourceCandidateId
                          ? importCandidateById.get(item.sourceCandidateId)
                          : null;
                        if (!candidate) return;
                        const recordId =
                          getImportSuggestionFormRecordId(candidate);
                        const section =
                          candidate.target.section === "experience"
                            ? "experience"
                            : candidate.target.section === "education"
                              ? "background"
                              : null;
                        if (recordId && section) {
                          setSuggestionFocusRecord({
                            section,
                            recordId,
                            signal: `${recordId}:${Date.now()}`,
                          });
                          // The row mounts in this click's commit; focus it
                          // on the next frame.
                          window.requestAnimationFrame(() => {
                            focusProfileImportSuggestion(candidate);
                          });
                          return;
                        }
                        focusProfileImportSuggestion(candidate);
                      }}
                    />
                  </div>
                ) : null}
                {activeSection === "basics" ? (
                  <div className="mb-3">
                    <ResumeIdentityChoiceNotice
                      onKeepResumeName={() =>
                        handleResumeIdentityChoice("resume_name")
                      }
                      onUseProfileName={() =>
                        handleResumeIdentityChoice("profile_name")
                      }
                      profile={identityChoiceProfile}
                    />
                  </div>
                ) : null}
                <div className="min-w-0">
                  {props.recordPaging}
                  {props.recordStatus ?? (
                    <ProfileActiveSectionContent
                      activeSection={activeSection}
                      requestedFileKind={searchParams.get("kind")}
                      requestedSourceFilter={searchParams.get("show")}
                      onSaveNow={() => {
                        void handleSaveAll();
                      }}
                      backgroundArrays={backgroundArrays}
                      experienceArray={experienceArray}
                      focusRecord={suggestionFocusRecord}
                      {...(props.experienceOptions
                        ? { experienceOptions: props.experienceOptions }
                        : {})}
                      {...(props.projectOptions
                        ? { projectOptions: props.projectOptions }
                        : {})}
                      isProfileMutationPending={pendingActions.profileMutation}
                      isSourceDebugPending={pendingActions.sourceDebug}
                      isSourceInstructionPending={
                        pendingActions.sourceInstruction
                      }
                      onRunSourceDebug={onRunSourceDebug}
                      onSaveSourceInstructionArtifact={
                        onSaveSourceInstructionArtifact
                      }
                      {...(onCheckSites ? { onCheckSites } : {})}
                      isSiteCheckRunning={isSiteCheckRunning}
                      preferencesForm={preferencesForm}
                      profileForm={profileForm}
                      sourceInstructionArtifacts={sourceInstructionArtifacts}
                    />
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>
    </LockedScreenLayout>
  );
}
