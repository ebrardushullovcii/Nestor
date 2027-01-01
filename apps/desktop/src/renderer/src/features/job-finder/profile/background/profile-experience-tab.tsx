import { Button } from "@renderer/components/ui/button";
import { EmptyState } from "../../shared/notices/empty-state";
import { ProfileSectionHeader } from "../../shared/profile-section-header";
import { useProfileAppendedRecordOpenSignal } from "../editing/fields/use-profile-appended-record-open-signal";
import {
  buildExperienceFormFingerprint,
  getProfileFormRecordOrigin,
} from "../editing/review/profile-editor-review-candidates";
import { useRevealedSuggestionRows } from "../resume/suggestions/use-revealed-suggestion-rows";
import type { ProfileExperienceTabProps } from "./records/profile-experience-types";
import { renderProfileExperienceRow } from "./records/profile-experience-record";

export function ProfileExperienceTab({
  isProfileSetupPending = false,
  experienceArray,
  focusRecordId = null,
  focusRecordOpenSignal = null,
  profileForm,
  onContinueWithoutWorkHistory,
}: ProfileExperienceTabProps) {
  const { watch } = profileForm;
  const isRowShown = useRevealedSuggestionRows(focusRecordId);
  // An imported role that is not saved yet is not part of the work history:
  // it stays out of the list until the person opens it from its review item
  // or has already changed it.
  const shownRows = experienceArray.fields.flatMap((entry, index) => {
    const value = watch(`records.experiences.${index}`);
    const origin = value
      ? getProfileFormRecordOrigin(value, buildExperienceFormFingerprint(value))
      : "saved";
    return isRowShown(entry.id, origin) ? [{ entry, index, origin }] : [];
  });
  const hasWorkHistory = shownRows.length > 0;
  const {
    forgetAppendedRecord,
    getAppendedRecordOpenSignal,
    markAppendedRecord,
  } = useProfileAppendedRecordOpenSignal();

  function handleAddExperience() {
    const recordId = `experience_${crypto.randomUUID().slice(0, 8)}`;
    experienceArray.append({
      id: recordId,
      companyName: "",
      companyUrl: "",
      title: "",
      employmentType: "",
      location: "",
      workMode: [],
      startDate: "",
      endDate: "",
      isCurrent: false,
      summary: "",
      achievements: "",
      skills: "",
      domainTags: "",
      peopleManagementScope: "",
      ownershipScope: "",
    });
    // New cards must open immediately; mount-only defaultOpen no longer opens
    // rows appended below the first one.
    markAppendedRecord(recordId);
  }

  function handleRemoveExperience(index: number) {
    forgetAppendedRecord(experienceArray.fields[index]?.id ?? "");
    experienceArray.remove(index);
  }

  return (
    <section
      className="grid grid-cols-[minmax(0,1fr)] content-start gap-(--gap-card)"
      id="profile-setup-experience"
    >
      <ProfileSectionHeader
        eyebrow="Work history"
        title="Work history"
        description="One card per role. Expand a card to edit its details."
        action={
          hasWorkHistory ? (
            <Button
              disabled={isProfileSetupPending}
              pending={isProfileSetupPending}
              onClick={handleAddExperience}
              size="compact"
              type="button"
              variant="soft"
            >
              Add experience
            </Button>
          ) : undefined
        }
      />

      <div className="grid gap-4">
        {hasWorkHistory ? (
          shownRows.map((row, position) =>
            renderProfileExperienceRow(row, position, profileForm, {
              focusRecordId,
              focusRecordOpenSignal,
              getAppendedRecordOpenSignal,
              isProfileSetupPending,
              handleRemoveExperience,
            }),
          )
        ) : (
          <EmptyState
            className="min-h-0"
            description="No formal roles yet is a fine place to start. Add one now if you have it, or move on and add it whenever you are ready."
            title="No work history yet"
          >
            <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
              <Button
                disabled={isProfileSetupPending}
                pending={isProfileSetupPending}
                onClick={handleAddExperience}
                size="compact"
                type="button"
                variant="soft"
              >
                Add experience
              </Button>
              {onContinueWithoutWorkHistory ? (
                <Button
                  disabled={isProfileSetupPending}
                  onClick={onContinueWithoutWorkHistory}
                  size="compact"
                  type="button"
                  variant="ghost"
                >
                  Continue without adding a role
                </Button>
              ) : null}
            </div>
          </EmptyState>
        )}
      </div>
    </section>
  );
}

export { formatRecordMonth } from "./records/profile-experience-record";
