import type { UseFormWatch, UseFormRegister, Control } from "react-hook-form";
import { Field, FieldLabel } from "@renderer/components/ui/field";
import type { ProfileEditorValues } from "../../editing/profile-editor";
import type { ProfileBackgroundArrays } from "../../basics/profile-field-array-types";
import {
  ProfileInput,
  ProfileTextarea,
} from "../../../shared/fields/profile-form-primitives";
import { ProfileRecordCard } from "./profile-record-card";
import { Controller } from "react-hook-form";
import { CheckboxField } from "../../../shared/fields/checkbox-field";
import { joinRecordSubtitle } from "./profile-record-display";
import {
  SupportingDetailGroup,
  ProfileSupportingRecordHeader,
} from "../proof/profile-supporting-detail-group";

export function ProfileLanguageRecords({
  languageArray,
  projectArray,
  linkArray,
  getAppendedRecordOpenSignal,
  watch,
  props,
  handleRemoveLanguage,
  buildLanguageFieldId,
  register,
  control,
}: {
  languageArray: ProfileBackgroundArrays["languageArray"];
  projectArray: ProfileBackgroundArrays["projectArray"];
  linkArray: ProfileBackgroundArrays["linkArray"];
  getAppendedRecordOpenSignal: (recordId: string) => string | null;
  watch: UseFormWatch<ProfileEditorValues>;
  props: { isProfileSetupPending: boolean };
  handleRemoveLanguage: (index: number) => void;
  buildLanguageFieldId: (recordId: string, field: string) => string;
  register: UseFormRegister<ProfileEditorValues>;
  control: Control<ProfileEditorValues>;
}) {
  return (
    <SupportingDetailGroup
      count={languageArray.fields.length}
      first={projectArray.fields.length === 0 && linkArray.fields.length === 0}
      id="profile-background-languages-heading"
      title="Languages"
    >
      {languageArray.fields.map((entry, index) => (
        <ProfileRecordCard
          id={`language-record-${entry.id}`}
          key={entry.fieldKey}
          defaultOpen={
            index === 0 &&
            projectArray.fields.length === 0 &&
            linkArray.fields.length === 0
          }
          forceOpenSignal={getAppendedRecordOpenSignal(entry.id)}
          summary={joinRecordSubtitle(watch(`languages.${index}.language`), [
            watch(`languages.${index}.proficiency`),
          ])}
          title={
            watch(`languages.${index}.language`)?.trim() ||
            `Language ${index + 1}`
          }
        >
          <ProfileSupportingRecordHeader
            label="Language details"
            pending={props.isProfileSetupPending}
            onRemove={() => handleRemoveLanguage(index)}
          />
          <div className="grid gap-(--gap-content) md:grid-cols-2 md:items-start">
            <Field>
              <FieldLabel htmlFor={buildLanguageFieldId(entry.id, "language")}>
                Language
              </FieldLabel>
              <ProfileInput
                id={buildLanguageFieldId(entry.id, "language")}
                {...register(`languages.${index}.language`)}
              />
            </Field>
            <Field>
              <FieldLabel
                htmlFor={buildLanguageFieldId(entry.id, "proficiency")}
              >
                Proficiency
              </FieldLabel>
              <ProfileInput
                id={buildLanguageFieldId(entry.id, "proficiency")}
                {...register(`languages.${index}.proficiency`)}
              />
            </Field>
            <Controller
              control={control}
              name={`languages.${index}.interviewPreference`}
              render={({ field }) => (
                <CheckboxField
                  checked={field.value}
                  inputId={buildLanguageFieldId(
                    entry.id,
                    "interview-preference",
                  )}
                  label="Can interview in this language"
                  onCheckedChange={field.onChange}
                />
              )}
            />
            <Field className="md:col-span-2">
              <FieldLabel htmlFor={buildLanguageFieldId(entry.id, "notes")}>
                Context (optional)
              </FieldLabel>
              <ProfileTextarea
                id={buildLanguageFieldId(entry.id, "notes")}
                className="min-h-(--textarea-compact) max-h-(--textarea-compact)"
                rows={4}
                {...register(`languages.${index}.notes`)}
              />
            </Field>
          </div>
        </ProfileRecordCard>
      ))}
    </SupportingDetailGroup>
  );
}
