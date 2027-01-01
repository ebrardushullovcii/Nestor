import { useEffect } from "react";
import type { ReactNode } from "react";
import { Button } from "@renderer/components/ui/button";
import { useToast } from "@renderer/components/ui/toast";
import { ProfileActiveSectionContent } from "./profile-active-section-content";
import { PROFILE_SECTION_SCROLL_AREA_ID } from "./editing/fields/profile-deep-link-focus";
import { ResumeIdentityChoiceNotice } from "./resume/resume-identity-choice-notice";
import { ProfileSectionTabs } from "./profile-section-tabs";
import type {
  ProfileScreenProps,
  ProfileScreenForms,
} from "./profile-screen-props";
import type { ProfileNavigation } from "./use-profile-navigation";
import type { ProfileSaveActions } from "./profile-screen-save";

export function withStoredRecordProgress(
  pageSections: ProfileScreenForms["sections"],
  summary: ProfileScreenProps["recordSummary"],
) {
  return pageSections.map((section) => {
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
}

export function useProfileMergeToast({
  backgroundMergeNotice,
  hasBackgroundConflict,
}: Pick<
  ProfileScreenForms,
  "backgroundMergeNotice" | "hasBackgroundConflict"
>) {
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
}

export function ProfileBackgroundConflictNotice({
  message,
  onDiscard,
}: {
  message: string;
  onDiscard: () => void;
}) {
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-(--surface-panel-border) border-l-2 border-l-(--warning-border) bg-(--surface-panel) px-4 py-2 text-sm leading-6 text-foreground sm:px-5"
      role="status"
    >
      <span className="flex min-w-0 items-center gap-2">
        <span
          aria-hidden="true"
          className="size-1.5 shrink-0 rounded-full bg-(--warning-text)"
        />
        <span>{message}</span>
      </span>
      <Button onClick={onDiscard} size="compact" type="button" variant="soft">
        Discard my edits and reload
      </Button>
    </div>
  );
}

export function ProfileScreenLayout({
  navigation,
  sections,
  resumePanel,
  resumeLink,
  setTyping,
  children,
}: {
  navigation: ProfileNavigation;
  sections: ProfileScreenForms["sections"];
  resumePanel: ReactNode;
  /** Beside the tabs, where the tab itself does not show the resume. */
  resumeLink: ReactNode;
  setTyping: (typing: boolean) => void;
  children: ReactNode;
}) {
  const { activeSection, handleSectionChange, resumeDetailsOpen } = navigation;
  const activeSectionPanelId = "profile-section-panel";
  return (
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
        <div className="sticky top-0 z-30 flex min-w-0 items-center justify-between gap-3 bg-(--background)">
          <div className="min-w-0">
            <ProfileSectionTabs
              activeSection={activeSection}
              onSectionChange={handleSectionChange}
              panelId={activeSectionPanelId}
              sections={sections}
            />
          </div>
          {resumeLink}
        </div>

        <div className="surface-panel-shell relative flex min-h-0 flex-col overflow-hidden rounded-(--radius-panel) border border-(--surface-panel-border)">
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
              {children}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

export function ProfileScreenSection({
  props,
  navigation,
  forms,
  save,
}: {
  props: Pick<
    ProfileScreenProps,
    | "pendingActions"
    | "onRunSourceDebug"
    | "onSaveSourceInstructionArtifact"
    | "onCheckSites"
    | "isSiteCheckRunning"
    | "experienceOptions"
    | "projectOptions"
    | "recordPaging"
    | "recordStatus"
    | "sourceInstructionArtifacts"
  >;
  navigation: ProfileNavigation;
  forms: ProfileScreenForms;
  save: ProfileSaveActions;
}) {
  const {
    pendingActions,
    onRunSourceDebug,
    onSaveSourceInstructionArtifact,
    onCheckSites,
    isSiteCheckRunning,
    sourceInstructionArtifacts,
  } = props;
  const {
    activeSection,
    suggestionFocusRecord,
    requestedFileKind,
    requestedSourceFilter,
  } = navigation;
  const { backgroundArrays, experienceArray, preferencesForm, profileForm } =
    forms;
  const { identityChoiceProfile, handleSaveAll, handleResumeIdentityChoice } =
    save;
  return (
    <>
      {" "}
      {activeSection === "basics" ? (
        <div className="mb-3">
          <ResumeIdentityChoiceNotice
            onKeepResumeName={() => handleResumeIdentityChoice("resume_name")}
            onUseProfileName={() => handleResumeIdentityChoice("profile_name")}
            profile={identityChoiceProfile}
          />
        </div>
      ) : null}
      <div className="min-w-0">
        {props.recordPaging}
        {props.recordStatus ?? (
          <ProfileActiveSectionContent
            activeSection={activeSection}
            requestedFileKind={requestedFileKind}
            requestedSourceFilter={requestedSourceFilter}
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
            isSourceInstructionPending={pendingActions.sourceInstruction}
            onRunSourceDebug={onRunSourceDebug}
            onSaveSourceInstructionArtifact={onSaveSourceInstructionArtifact}
            {...(onCheckSites ? { onCheckSites } : {})}
            isSiteCheckRunning={isSiteCheckRunning}
            preferencesForm={preferencesForm}
            profileForm={profileForm}
            sourceInstructionArtifacts={sourceInstructionArtifacts}
          />
        )}
      </div>
    </>
  );
}
