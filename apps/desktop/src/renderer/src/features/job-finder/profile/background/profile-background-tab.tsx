import type { UseFormReturn } from "react-hook-form";
import { Button } from "@renderer/components/ui/button";
import { EmptyState } from "../../shared/notices/empty-state";
import type { ProfileEditorValues } from "../editing/profile-editor";
import type { ProfileBackgroundArrays } from "../basics/profile-field-array-types";
import {
  joinProfileSummaryParts,
  joinRecordSubtitle,
  ProfileBackgroundProofBankSection,
  ProfileBackgroundSupportingDetailSection,
} from "./profile-background-sections";
import { formatRecordMonth } from "./profile-experience-tab";
import { ProfileRemoveMenu } from "./records/profile-remove-menu";
import { ProfileRecordCard } from "./records/profile-record-card";
import { ProfileSectionHeader } from "../../shared/profile-section-header";
import { useProfileAppendedRecordOpenSignal } from "../editing/fields/use-profile-appended-record-open-signal";
import {
  buildEducationFormFingerprint,
  getProfileFormRecordOrigin,
} from "../editing/review/profile-editor-review-candidates";
import {
  SUGGESTION_STATUS_LABEL,
  useRevealedSuggestionRows,
} from "../resume/suggestions/use-revealed-suggestion-rows";
import { ProfileEducationFields } from "./records/profile-education-fields";
import { ProfileCertificationFields } from "./records/profile-certification-fields";

interface ProfileBackgroundTabProps {
  backgroundArrays: ProfileBackgroundArrays;
  experienceOptions?: readonly { value: string; label: string }[];
  /** An education row a review item asked to edit; opens (and shows) it. */
  focusEducationRecordId?: string | null;
  focusEducationOpenSignal?: string | null;
  projectOptions?: readonly { value: string; label: string }[];
  isProfileSetupPending?: boolean;
  profileForm: UseFormReturn<ProfileEditorValues>;
}

export function ProfileBackgroundTab({
  backgroundArrays,
  experienceOptions,
  focusEducationRecordId = null,
  focusEducationOpenSignal = null,
  projectOptions,
  isProfileSetupPending = false,
  profileForm,
}: ProfileBackgroundTabProps) {
  const { certificationArray } = backgroundArrays;
  const timeline = useBackgroundTimelineRows(
    backgroundArrays,
    profileForm,
    focusEducationRecordId,
  );
  const { handleAddEducation, handleAddCertification } = timeline;

  return (
    // One column no wider than the pane: an auto column grew to the
    // sections' own width at larger text, running the fields past the edge.
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <section className="grid content-start gap-(--gap-card)">
        <ProfileSectionHeader
          eyebrow="Background"
          title="Education and credentials"
          description="Schools, certifications, and other credentials."
          action={
            <div className="flex flex-wrap items-stretch gap-2.5">
              <Button
                disabled={isProfileSetupPending}
                pending={isProfileSetupPending}
                onClick={handleAddEducation}
                size="compact"
                type="button"
                variant="soft"
              >
                Add education
              </Button>
              <Button
                disabled={isProfileSetupPending}
                pending={isProfileSetupPending}
                onClick={handleAddCertification}
                size="compact"
                type="button"
                variant="soft"
              >
                Add certification
              </Button>
            </div>
          }
        />

        <div className="grid gap-4">
          <BackgroundTimelineRecords
            timeline={timeline}
            certificationArray={certificationArray}
            focus={{
              id: focusEducationRecordId,
              signal: focusEducationOpenSignal,
            }}
            profileForm={profileForm}
            pending={isProfileSetupPending}
          />
        </div>
      </section>

      <ProfileBackgroundSupportingDetailSection
        backgroundArrays={backgroundArrays}
        isProfileSetupPending={isProfileSetupPending}
        profileForm={profileForm}
      />
      <ProfileBackgroundProofBankSection
        backgroundArrays={backgroundArrays}
        {...(experienceOptions ? { experienceOptions } : {})}
        {...(projectOptions ? { projectOptions } : {})}
        isProfileSetupPending={isProfileSetupPending}
        profileForm={profileForm}
      />
    </div>
  );
}

function buildEducationFieldId(recordId: string, field: string) {
  return `education-record-${recordId}-${field}`;
}

function buildCertificationFieldId(recordId: string, field: string) {
  return `certification-record-${recordId}-${field}`;
}

function useBackgroundTimelineRows(
  backgroundArrays: ProfileBackgroundArrays,
  profileForm: ProfileBackgroundTabProps["profileForm"],
  focusEducationRecordId: string | null,
) {
  const { certificationArray, educationArray } = backgroundArrays;
  const { watch } = profileForm;
  const isEducationRowShown = useRevealedSuggestionRows(focusEducationRecordId);
  // An imported school that is not saved yet is not part of the profile: it
  // stays out of the list until the person opens it from its review item or
  // has already changed it.
  const shownEducationRows = educationArray.fields.flatMap((entry, index) => {
    const value = watch(`records.education.${index}`);
    const origin = value
      ? getProfileFormRecordOrigin(value, buildEducationFormFingerprint(value))
      : "saved";
    return isEducationRowShown(entry.id, origin)
      ? [{ entry, index, origin }]
      : [];
  });
  const {
    forgetAppendedRecord,
    getAppendedRecordOpenSignal,
    markAppendedRecord,
  } = useProfileAppendedRecordOpenSignal();

  function handleAddEducation() {
    const recordId = `education_${crypto.randomUUID().slice(0, 8)}`;
    educationArray.append({
      id: recordId,
      schoolName: "",
      degree: "",
      fieldOfStudy: "",
      location: "",
      startDate: "",
      endDate: "",
      summary: "",
    });
    markAppendedRecord(recordId);
  }

  function handleAddCertification() {
    const recordId = `certification_${crypto.randomUUID().slice(0, 8)}`;
    certificationArray.append({
      id: recordId,
      name: "",
      issuer: "",
      issueDate: "",
      expiryDate: "",
      credentialUrl: "",
    });
    markAppendedRecord(recordId);
  }

  function handleRemoveEducation(index: number) {
    forgetAppendedRecord(educationArray.fields[index]?.id ?? "");
    educationArray.remove(index);
  }

  function handleRemoveCertification(index: number) {
    forgetAppendedRecord(certificationArray.fields[index]?.id ?? "");
    certificationArray.remove(index);
  }

  return {
    shownEducationRows,
    getAppendedRecordOpenSignal,
    handleAddEducation,
    handleAddCertification,
    handleRemoveEducation,
    handleRemoveCertification,
  };
}

function BackgroundTimelineRecords({
  timeline,
  certificationArray,
  focus,
  profileForm,
  pending: isProfileSetupPending,
}: {
  timeline: ReturnType<typeof useBackgroundTimelineRows>;
  certificationArray: ProfileBackgroundArrays["certificationArray"];
  focus: { id: string | null; signal: string | null };
  profileForm: ProfileBackgroundTabProps["profileForm"];
  pending: boolean;
}) {
  const { register, watch } = profileForm;
  const {
    shownEducationRows,
    getAppendedRecordOpenSignal,
    handleRemoveEducation,
    handleRemoveCertification,
  } = timeline;
  const { id: focusEducationRecordId, signal: focusEducationOpenSignal } =
    focus;
  return (
    <>
      {" "}
      {shownEducationRows.length > 0 ? (
        shownEducationRows.map(({ entry, index, origin }, position) => (
          <ProfileRecordCard
            id={`education-record-${entry.id}`}
            key={entry.fieldKey}
            defaultOpen={position === 0 || entry.id === focusEducationRecordId}
            forceOpenSignal={
              entry.id === focusEducationRecordId
                ? focusEducationOpenSignal
                : getAppendedRecordOpenSignal(entry.id)
            }
            statusLabel={
              origin === "saved" ? undefined : SUGGESTION_STATUS_LABEL
            }
            summary={joinProfileSummaryParts([
              // The card title already shows the degree (or the school
              // when there is no degree); repeating it here printed the
              // degree twice.
              watch(`records.education.${index}.degree`)?.trim()
                ? watch(`records.education.${index}.schoolName`)
                : null,
              [
                formatRecordMonth(
                  watch(`records.education.${index}.startDate`),
                ),
                formatRecordMonth(watch(`records.education.${index}.endDate`)),
              ]
                .filter(Boolean)
                .join(" – "),
            ])}
            title={
              watch(`records.education.${index}.degree`)?.trim() ||
              watch(`records.education.${index}.schoolName`)?.trim() ||
              `Education ${index + 1}`
            }
          >
            {origin === "saved" ? null : (
              <p
                className="text-sm leading-6 text-foreground-soft"
                data-profile-suggested-record
              >
                Suggested from your resume. It is not in your profile until you
                confirm it; any change you make here adds it when you save.
              </p>
            )}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-(length:--text-field-label) font-medium text-foreground-muted">
                Education details
              </p>
              {/* An untouched suggestion has nothing to remove: Dismiss
                      in its review item is how it goes away. */}
              {origin !== "suggestion" ? (
                <ProfileRemoveMenu
                  label="Education record actions"
                  disabled={isProfileSetupPending}
                  pending={isProfileSetupPending}
                  onRemove={() => handleRemoveEducation(index)}
                />
              ) : null}
            </div>
            <ProfileEducationFields
              buildEducationFieldId={buildEducationFieldId}
              entry={entry}
              register={register}
              index={index}
            />
          </ProfileRecordCard>
        ))
      ) : (
        <EmptyState
          description="Add schools and qualifications here so they are easy to review later."
          title="No education records yet"
        />
      )}
      {certificationArray.fields.map((entry, index) => (
        <ProfileRecordCard
          id={`certification-record-${entry.id}`}
          key={entry.fieldKey}
          defaultOpen={index === 0 && shownEducationRows.length === 0}
          forceOpenSignal={getAppendedRecordOpenSignal(entry.id)}
          summary={joinRecordSubtitle(
            watch(`records.certifications.${index}.name`),
            [watch(`records.certifications.${index}.issuer`)],
          )}
          title={
            watch(`records.certifications.${index}.name`)?.trim() ||
            `Certification ${index + 1}`
          }
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-(length:--text-field-label) font-medium text-foreground-muted">
              Certification details
            </p>
            <ProfileRemoveMenu
              label="Certification actions"
              disabled={isProfileSetupPending}
              pending={isProfileSetupPending}
              onRemove={() => handleRemoveCertification(index)}
            />
          </div>
          <ProfileCertificationFields
            buildCertificationFieldId={buildCertificationFieldId}
            entry={entry}
            register={register}
            index={index}
          />
        </ProfileRecordCard>
      ))}
    </>
  );
}
