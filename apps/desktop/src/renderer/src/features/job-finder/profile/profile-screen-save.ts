import { useEffect, useRef, useState } from "react";
import {
  describeResumeIdentityOwnershipChoice,
  useResumeSourceNameForProfile,
} from "@nestor/job-finder/resume-identity";
import { useProfileAutosave } from "./editing/drafts/use-profile-autosave";
import {
  buildProfilePayload,
  buildSearchPreferencesPayload,
} from "./editing/profile-editor";
import type { ProfileSection } from "./profile-screen-progress";
import { buildCanonicalAwareProfilePayload } from "./profile-screen-hooks";
import type {
  ProfileScreenProps,
  ProfileScreenForms,
} from "./profile-screen-props";

export function buildProfileSaveActions(
  props: Pick<
    ProfileScreenProps,
    | "profile"
    | "searchPreferences"
    | "latestResumeImportReviewCandidates"
    | "onSaveAll"
  >,
  forms: ProfileScreenForms,
  activeSection: ProfileSection,
) {
  const {
    profile,
    searchPreferences,
    latestResumeImportReviewCandidates,
    onSaveAll,
  } = props;
  const {
    profileForm,
    preferencesForm,
    overviewProfile,
    setValidationMessage,
    expectOwnSave,
    editBaseline,
  } = forms;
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
    void onSaveAll(
      nextProfile,
      preferencesResult.payload,
      undefined,
      editBaseline,
    );
  }

  return { identityChoiceProfile, handleSaveAll, handleResumeIdentityChoice };
}

export type ProfileSaveActions = ReturnType<typeof buildProfileSaveActions>;

export function useProfileDraftPersistence(
  props: Pick<
    ProfileScreenProps,
    | "onSaveAll"
    | "onProfileSurfaceDirtyChange"
    | "onPreserveEdits"
    | "onDiscardEdits"
    | "onLeaveSaveChange"
    | "onLeaveDiscardChange"
  >,
  forms: ProfileScreenForms,
  importPending: boolean,
) {
  const { onSaveAll, onProfileSurfaceDirtyChange } = props;
  const {
    draftDiffers,
    draftProfileResult,
    draftSearchPreferencesResult,
    editBaseline,
    hasBackgroundConflict,
    expectOwnSave,
    hasUserDraftChanges,
  } = forms;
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

  return { autosave, typing, setTyping };
}
