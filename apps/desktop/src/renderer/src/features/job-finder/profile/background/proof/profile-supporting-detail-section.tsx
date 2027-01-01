import type { UseFormReturn } from "react-hook-form";
import { Button } from "@renderer/components/ui/button";
import type { ProfileEditorValues } from "../../editing/profile-editor";
import type { ProfileBackgroundArrays } from "../../basics/profile-field-array-types";
import { EmptyState } from "../../../shared/notices/empty-state";
import { ProfileSectionHeader } from "../../../shared/profile-section-header";
import { useProfileAppendedRecordOpenSignal } from "../../editing/fields/use-profile-appended-record-open-signal";
import { ProfileProjectRecords } from "../records/profile-project-records";
import { ProfileLinkRecords } from "../records/profile-link-records";
import { ProfileLanguageRecords } from "../records/profile-language-records";

type SupportingDetailsProps = {
  backgroundArrays: ProfileBackgroundArrays;
  isProfileSetupPending: boolean;
  profileForm: UseFormReturn<ProfileEditorValues>;
};

export function ProfileBackgroundSupportingDetailSection(
  props: SupportingDetailsProps,
) {
  const { languageArray, linkArray, projectArray } = props.backgroundArrays;
  const { control, register, watch } = props.profileForm;
  const appended = useProfileAppendedRecordOpenSignal();
  const { getAppendedRecordOpenSignal } = appended;
  const { handleAddProject, handleAddLink, handleAddLanguage } =
    createSupportingRows(props.backgroundArrays, appended.markAppendedRecord);
  const { handleRemoveProject, handleRemoveLink, handleRemoveLanguage } =
    removeSupportingRows(props.backgroundArrays, appended.forgetAppendedRecord);
  return (
    <section
      className="grid content-start gap-(--gap-card)"
      id="profile-projects"
    >
      <ProfileSectionHeader
        eyebrow="Supporting detail"
        headingId="profile-projects-heading"
        title="Projects, links, and languages"
        description="Use these records to add proof, public links, and language details without turning the page into one long form."
        action={
          <div className="flex flex-wrap items-stretch gap-2.5">
            <Button
              disabled={props.isProfileSetupPending}
              pending={props.isProfileSetupPending}
              onClick={handleAddProject}
              size="compact"
              type="button"
              variant="soft"
            >
              Add project
            </Button>
            <Button
              disabled={props.isProfileSetupPending}
              pending={props.isProfileSetupPending}
              onClick={handleAddLink}
              size="compact"
              type="button"
              variant="soft"
            >
              Add link
            </Button>
            <Button
              disabled={props.isProfileSetupPending}
              pending={props.isProfileSetupPending}
              onClick={handleAddLanguage}
              size="compact"
              type="button"
              variant="soft"
            >
              Add language
            </Button>
          </div>
        }
      />

      <div className="grid gap-4">
        {projectArray.fields.length > 0 ? (
          <ProfileProjectRecords
            projectArray={projectArray}
            getAppendedRecordOpenSignal={getAppendedRecordOpenSignal}
            watch={watch}
            props={props}
            handleRemoveProject={handleRemoveProject}
            buildProjectFieldId={buildProjectFieldId}
            register={register}
          />
        ) : null}

        {linkArray.fields.length > 0 ? (
          <ProfileLinkRecords
            linkArray={linkArray}
            projectArray={projectArray}
            getAppendedRecordOpenSignal={getAppendedRecordOpenSignal}
            watch={watch}
            props={props}
            handleRemoveLink={handleRemoveLink}
            buildLinkFieldId={buildLinkFieldId}
            register={register}
            control={control}
          />
        ) : null}

        {languageArray.fields.length > 0 ? (
          <ProfileLanguageRecords
            languageArray={languageArray}
            projectArray={projectArray}
            linkArray={linkArray}
            getAppendedRecordOpenSignal={getAppendedRecordOpenSignal}
            watch={watch}
            props={props}
            handleRemoveLanguage={handleRemoveLanguage}
            buildLanguageFieldId={buildLanguageFieldId}
            register={register}
            control={control}
          />
        ) : null}

        {projectArray.fields.length === 0 &&
        linkArray.fields.length === 0 &&
        languageArray.fields.length === 0 ? (
          <EmptyState
            description="Add projects, links, and languages here when they help support applications."
            title="Nothing added here yet"
          />
        ) : null}
      </div>
    </section>
  );
}

function buildProjectFieldId(recordId: string, field: string) {
  return `project-record-${recordId}-${field}`;
}

function buildLinkFieldId(recordId: string, field: string) {
  return `link-record-${recordId}-${field}`;
}

function buildLanguageFieldId(recordId: string, field: string) {
  return `language-record-${recordId}-${field}`;
}

function createSupportingRows(
  { languageArray, linkArray, projectArray }: ProfileBackgroundArrays,
  markAppendedRecord: (recordId: string) => void,
) {
  function handleAddProject() {
    const recordId = `project_${crypto.randomUUID().slice(0, 8)}`;
    projectArray.append({
      id: recordId,
      name: "",
      projectType: "",
      summary: "",
      role: "",
      skills: "",
      outcome: "",
      projectUrl: "",
      repositoryUrl: "",
      caseStudyUrl: "",
    });
    markAppendedRecord(recordId);
  }

  function handleAddLink() {
    const recordId = `link_${crypto.randomUUID().slice(0, 8)}`;
    linkArray.append({
      id: recordId,
      label: "",
      url: "",
      kind: "",
    });
    markAppendedRecord(recordId);
  }

  function handleAddLanguage() {
    const recordId = `language_${crypto.randomUUID().slice(0, 8)}`;
    languageArray.append({
      id: recordId,
      language: "",
      proficiency: "",
      interviewPreference: false,
      notes: "",
    });
    markAppendedRecord(recordId);
  }

  return { handleAddProject, handleAddLink, handleAddLanguage };
}
function removeSupportingRows(
  { languageArray, linkArray, projectArray }: ProfileBackgroundArrays,
  forgetAppendedRecord: (recordId: string) => void,
) {
  function handleRemoveProject(index: number) {
    forgetAppendedRecord(projectArray.fields[index]?.id ?? "");
    projectArray.remove(index);
  }

  function handleRemoveLink(index: number) {
    forgetAppendedRecord(linkArray.fields[index]?.id ?? "");
    linkArray.remove(index);
  }

  function handleRemoveLanguage(index: number) {
    forgetAppendedRecord(languageArray.fields[index]?.id ?? "");
    languageArray.remove(index);
  }

  return { handleRemoveProject, handleRemoveLink, handleRemoveLanguage };
}
