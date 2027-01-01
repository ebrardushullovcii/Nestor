import type { UseFormRegister } from "react-hook-form";
import { Field, FieldLabel } from "@renderer/components/ui/field";
import type { ProfileEditorValues } from "../../editing/profile-editor";
import type { ProfileBackgroundArrays } from "../../basics/profile-field-array-types";
import {
  ProfileInput,
  ProfileMonthInput,
} from "../../../shared/fields/profile-form-primitives";

export function ProfileCertificationFields({
  buildCertificationFieldId,
  entry,
  register,
  index,
}: {
  buildCertificationFieldId: (recordId: string, field: string) => string;
  entry: ProfileBackgroundArrays["certificationArray"]["fields"][number];
  register: UseFormRegister<ProfileEditorValues>;
  index: number;
}) {
  return (
    <div className="grid gap-(--gap-content) md:grid-cols-2 md:items-start">
      <Field>
        <FieldLabel htmlFor={buildCertificationFieldId(entry.id, "name")}>
          Name
        </FieldLabel>
        <ProfileInput
          id={buildCertificationFieldId(entry.id, "name")}
          {...register(`records.certifications.${index}.name`)}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={buildCertificationFieldId(entry.id, "issuer")}>
          Issuer
        </FieldLabel>
        <ProfileInput
          id={buildCertificationFieldId(entry.id, "issuer")}
          {...register(`records.certifications.${index}.issuer`)}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={buildCertificationFieldId(entry.id, "issue-date")}>
          Issue date
        </FieldLabel>
        <ProfileMonthInput
          id={buildCertificationFieldId(entry.id, "issue-date")}
          {...register(`records.certifications.${index}.issueDate`)}
        />
      </Field>
      <Field>
        <FieldLabel
          htmlFor={buildCertificationFieldId(entry.id, "expiry-date")}
        >
          Expiry date
        </FieldLabel>
        <ProfileMonthInput
          id={buildCertificationFieldId(entry.id, "expiry-date")}
          {...register(`records.certifications.${index}.expiryDate`)}
        />
      </Field>
      <Field className="md:col-span-2">
        <FieldLabel
          htmlFor={buildCertificationFieldId(entry.id, "credential-url")}
        >
          Credential URL
        </FieldLabel>
        <ProfileInput
          id={buildCertificationFieldId(entry.id, "credential-url")}
          {...register(`records.certifications.${index}.credentialUrl`)}
        />
      </Field>
    </div>
  );
}
