import type { UseFormWatch, UseFormRegister } from "react-hook-form";
import { Field, FieldLabel } from "@renderer/components/ui/field";
import type { ProfileEditorValues } from "../../editing/profile-editor";
import type { ProfileBackgroundArrays } from "../../basics/profile-field-array-types";
import {
  ProfileInput,
  ProfileTextarea,
} from "../../../shared/fields/profile-form-primitives";
import { ProfileRecordCard } from "./profile-record-card";
import { joinRecordSubtitle, formatDisplayUrl } from "./profile-record-display";
import {
  SupportingDetailGroup,
  ProfileSupportingRecordHeader,
} from "../proof/profile-supporting-detail-group";

export function ProfileProjectRecords({
  projectArray,
  getAppendedRecordOpenSignal,
  watch,
  props,
  handleRemoveProject,
  buildProjectFieldId,
  register,
}: {
  projectArray: ProfileBackgroundArrays["projectArray"];
  getAppendedRecordOpenSignal: (recordId: string) => string | null;
  watch: UseFormWatch<ProfileEditorValues>;
  props: { isProfileSetupPending: boolean };
  handleRemoveProject: (index: number) => void;
  buildProjectFieldId: (recordId: string, field: string) => string;
  register: UseFormRegister<ProfileEditorValues>;
}) {
  return (
    <SupportingDetailGroup
      count={projectArray.fields.length}
      first
      id="profile-background-projects-heading"
      title="Projects"
    >
      {projectArray.fields.map((entry, index) => (
        <ProfileRecordCard
          id={`project-record-${entry.id}`}
          key={entry.fieldKey}
          defaultOpen={index === 0}
          forceOpenSignal={getAppendedRecordOpenSignal(entry.id)}
          summary={joinRecordSubtitle(watch(`projects.${index}.name`), [
            watch(`projects.${index}.projectType`),
            watch(`projects.${index}.role`),
            formatDisplayUrl(
              watch(`projects.${index}.projectUrl`) ||
                watch(`projects.${index}.repositoryUrl`),
            ),
          ])}
          title={
            watch(`projects.${index}.name`)?.trim() || `Project ${index + 1}`
          }
        >
          <ProfileSupportingRecordHeader
            label="Project details"
            pending={props.isProfileSetupPending}
            onRemove={() => handleRemoveProject(index)}
          />
          <div className="grid gap-(--gap-content) md:grid-cols-2 md:items-start">
            <Field>
              <FieldLabel htmlFor={buildProjectFieldId(entry.id, "name")}>
                Project name
              </FieldLabel>
              <ProfileInput
                id={buildProjectFieldId(entry.id, "name")}
                {...register(`projects.${index}.name`)}
              />
            </Field>
            <Field>
              <FieldLabel
                htmlFor={buildProjectFieldId(entry.id, "project-type")}
              >
                Project type
              </FieldLabel>
              <ProfileInput
                id={buildProjectFieldId(entry.id, "project-type")}
                {...register(`projects.${index}.projectType`)}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={buildProjectFieldId(entry.id, "role")}>
                Role
              </FieldLabel>
              <ProfileInput
                id={buildProjectFieldId(entry.id, "role")}
                {...register(`projects.${index}.role`)}
              />
            </Field>
            <Field>
              <FieldLabel
                htmlFor={buildProjectFieldId(entry.id, "project-url")}
              >
                Project URL
              </FieldLabel>
              <ProfileInput
                id={buildProjectFieldId(entry.id, "project-url")}
                {...register(`projects.${index}.projectUrl`)}
              />
            </Field>
            <Field>
              <FieldLabel
                htmlFor={buildProjectFieldId(entry.id, "repository-url")}
              >
                Repository URL (optional)
              </FieldLabel>
              <ProfileInput
                id={buildProjectFieldId(entry.id, "repository-url")}
                {...register(`projects.${index}.repositoryUrl`)}
              />
            </Field>
            <Field>
              <FieldLabel
                htmlFor={buildProjectFieldId(entry.id, "case-study-url")}
              >
                Case study URL (optional)
              </FieldLabel>
              <ProfileInput
                id={buildProjectFieldId(entry.id, "case-study-url")}
                {...register(`projects.${index}.caseStudyUrl`)}
              />
            </Field>
            <Field className="md:col-span-2">
              <FieldLabel htmlFor={buildProjectFieldId(entry.id, "skills")}>
                Skills used
              </FieldLabel>
              <ProfileTextarea
                id={buildProjectFieldId(entry.id, "skills")}
                className="min-h-(--textarea-compact) max-h-(--textarea-compact)"
                rows={4}
                {...register(`projects.${index}.skills`)}
              />
            </Field>
            <Field className="md:col-span-2">
              <FieldLabel htmlFor={buildProjectFieldId(entry.id, "summary")}>
                Summary
              </FieldLabel>
              <ProfileTextarea
                id={buildProjectFieldId(entry.id, "summary")}
                className="min-h-(--textarea-compact) max-h-(--textarea-compact)"
                rows={4}
                {...register(`projects.${index}.summary`)}
              />
            </Field>
            <Field className="md:col-span-2">
              <FieldLabel htmlFor={buildProjectFieldId(entry.id, "outcome")}>
                Impact
              </FieldLabel>
              <ProfileTextarea
                id={buildProjectFieldId(entry.id, "outcome")}
                className="min-h-(--textarea-compact) max-h-(--textarea-compact)"
                rows={4}
                {...register(`projects.${index}.outcome`)}
              />
            </Field>
          </div>
        </ProfileRecordCard>
      ))}
    </SupportingDetailGroup>
  );
}
