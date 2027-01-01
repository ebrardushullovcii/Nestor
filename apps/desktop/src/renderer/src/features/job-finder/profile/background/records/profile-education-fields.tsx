import type { UseFormRegister } from "react-hook-form";
import { Field, FieldLabel } from "@renderer/components/ui/field";
import type { ProfileEditorValues } from "../../editing/profile-editor";
import type { ProfileBackgroundArrays } from "../../basics/profile-field-array-types";
import {
  ProfileInput,
  ProfileMonthInput,
  ProfileTextarea,
} from "../../../shared/fields/profile-form-primitives";

export function ProfileEducationFields({
  buildEducationFieldId,
  entry,
  register,
  index,
}: {
  buildEducationFieldId: (recordId: string, field: string) => string;
  entry: ProfileBackgroundArrays["educationArray"]["fields"][number];
  register: UseFormRegister<ProfileEditorValues>;
  index: number;
}) {
  return (
    <div className="grid gap-(--gap-content) md:grid-cols-2 md:items-start">
      <Field>
        <FieldLabel htmlFor={buildEducationFieldId(entry.id, "school-name")}>
          School
        </FieldLabel>
        <ProfileInput
          id={buildEducationFieldId(entry.id, "school-name")}
          {...register(`records.education.${index}.schoolName`)}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={buildEducationFieldId(entry.id, "degree")}>
          Degree
        </FieldLabel>
        <ProfileInput
          id={buildEducationFieldId(entry.id, "degree")}
          {...register(`records.education.${index}.degree`)}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={buildEducationFieldId(entry.id, "field-of-study")}>
          Field of study
        </FieldLabel>
        <ProfileInput
          id={buildEducationFieldId(entry.id, "field-of-study")}
          {...register(`records.education.${index}.fieldOfStudy`)}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={buildEducationFieldId(entry.id, "location")}>
          Location
        </FieldLabel>
        <ProfileInput
          id={buildEducationFieldId(entry.id, "location")}
          {...register(`records.education.${index}.location`)}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={buildEducationFieldId(entry.id, "start-date")}>
          Start date
        </FieldLabel>
        <ProfileMonthInput
          id={buildEducationFieldId(entry.id, "start-date")}
          {...register(`records.education.${index}.startDate`)}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={buildEducationFieldId(entry.id, "end-date")}>
          End date
        </FieldLabel>
        <ProfileMonthInput
          id={buildEducationFieldId(entry.id, "end-date")}
          {...register(`records.education.${index}.endDate`)}
        />
      </Field>
      <Field className="md:col-span-2">
        <FieldLabel htmlFor={buildEducationFieldId(entry.id, "summary")}>
          Highlights
        </FieldLabel>
        <ProfileTextarea
          id={buildEducationFieldId(entry.id, "summary")}
          className="min-h-(--textarea-compact) max-h-(--textarea-compact)"
          rows={4}
          {...register(`records.education.${index}.summary`)}
        />
      </Field>
    </div>
  );
}
