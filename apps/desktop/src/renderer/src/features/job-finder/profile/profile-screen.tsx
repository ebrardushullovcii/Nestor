import { LockedScreenLayout } from "../shared/layout/locked-screen-layout";
import { useProfileScreenForms } from "./profile-screen-hooks";
import type { ProfileScreenProps } from "./profile-screen-props";
import {
  useProfileNavigationState,
  useProfileNavigationEffects,
} from "./use-profile-navigation";
import {
  withStoredRecordProgress,
  useProfileMergeToast,
  ProfileBackgroundConflictNotice,
  ProfileScreenLayout,
  ProfileScreenSection,
} from "./profile-screen-layout";
import {
  buildProfileSectionReview,
  getReviewDisabledReason,
  ProfileSectionImportSuggestions,
} from "./resume/suggestions/profile-section-import-suggestions";
import {
  buildProfileResumeImportState,
  buildProfileResumePanel,
  getProfileResumePlacement,
  ProfileResumeLink,
} from "./profile-screen-resume";
import {
  useProfileStatusItems,
  buildProfileSaveStatus,
  ProfileScreenHeader,
} from "./profile-screen-header";
import { useProfileEditorAssistant } from "./editing/review/use-profile-editor-assistant";
import {
  buildProfileSaveActions,
  useProfileDraftPersistence,
} from "./profile-screen-save";

export function ProfileScreen(props: ProfileScreenProps) {
  const {
    onProfileSurfaceDraftEdited,
    profile,
    searchPreferences,
    latestResumeImportReviewCandidates,
  } = props;
  const navigation = useProfileNavigationState();
  const forms = useProfileScreenForms({
    latestResumeImportReviewCandidates,
    ...(onProfileSurfaceDraftEdited
      ? { onDraftEdited: onProfileSurfaceDraftEdited }
      : {}),
    profile,
    searchPreferences,
  });
  const sections = withStoredRecordProgress(
    forms.sections,
    props.recordSummary,
  );
  const { activeSection } = navigation;
  useProfileNavigationEffects(navigation);
  const review = buildProfileSectionReview(
    props.profileSetupState,
    latestResumeImportReviewCandidates,
    activeSection,
  );
  const importState = buildProfileResumeImportState(props);
  const profileStatusItems = useProfileStatusItems(
    props,
    forms.readiness,
    review.pendingSetupItems,
    importState.resumeAnalysisPending,
  );
  const assistant = useProfileEditorAssistant(
    props.profileSetupState,
    forms,
    activeSection,
  );
  const save = buildProfileSaveActions(props, forms, activeSection);
  const persistence = useProfileDraftPersistence(
    props,
    forms,
    importState.importPending,
  );
  useProfileMergeToast(forms);
  const resumePlacement = getProfileResumePlacement(
    props,
    activeSection,
    importState.importPending,
  );
  const toggleResumeDetails = () =>
    navigation.setResumeDetailsOpen((open) => !open);
  const resumePanel = buildProfileResumePanel(
    props,
    {
      placement: resumePlacement,
      open: navigation.resumeDetailsOpen,
      toggle: toggleResumeDetails,
      onReview: navigation.handleReviewImportSuggestion,
    },
    importState,
    forms,
  );
  return (
    <LockedScreenLayout
      bottomContent={
        forms.backgroundMergeNotice && forms.hasBackgroundConflict ? (
          <ProfileBackgroundConflictNotice
            message={forms.backgroundMergeNotice}
            onDiscard={() => {
              forms.discardEditsAndReloadCanonical();
              void props.onDiscardEdits?.();
            }}
          />
        ) : undefined
      }
      contentClassName="grid min-h-0 grid-rows-[minmax(0,1fr)_auto] gap-2 pb-1 xl:overflow-clip"
      topClassName="grid gap-2 pb-1"
      topContent={
        <ProfileScreenHeader
          props={props}
          statusItems={profileStatusItems}
          assistant={assistant}
          saveStatus={buildProfileSaveStatus(
            props,
            forms,
            persistence.typing,
            resumePanel === null,
          )}
          autosave={persistence.autosave}
        />
      }
    >
      <ProfileScreenLayout
        navigation={navigation}
        sections={sections}
        resumePanel={resumePanel}
        resumeLink={
          resumePlacement === "link" ? (
            <ProfileResumeLink
              open={navigation.resumeDetailsOpen}
              onToggle={toggleResumeDetails}
              reviewCount={review.actionableReviewCandidateCount}
            />
          ) : null
        }
        setTyping={persistence.setTyping}
      >
        <ProfileSectionImportSuggestions
          props={props}
          review={review}
          onEdit={navigation.editSuggestion}
          disabledReason={getReviewDisabledReason(
            forms.hasUserDraftChanges,
            props.pendingActions,
            importState.resumeAnalysisPending,
          )}
        />
        <ProfileScreenSection
          props={props}
          navigation={navigation}
          forms={forms}
          save={save}
        />
      </ProfileScreenLayout>
    </LockedScreenLayout>
  );
}
