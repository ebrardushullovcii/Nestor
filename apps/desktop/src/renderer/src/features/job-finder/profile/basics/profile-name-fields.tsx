import type { UseFormRegister } from "react-hook-form";
import { Field, FieldLabel } from "@renderer/components/ui/field";
import type { ProfileEditorValues } from "../editing/profile-editor";
import {
  ProfileFieldHint,
  ProfileInput,
} from "../../shared/fields/profile-form-primitives";
import { BasicsGroup } from "./profile-basics-group";

export function ProfileNameFields({
  storedName,
  firstName,
  middleName,
  lastName,
  fieldId,
  register,
}: {
  storedName: string | undefined;
  firstName: string;
  middleName: string;
  lastName: string;
  fieldId: (field: string) => string;
  register: UseFormRegister<ProfileEditorValues>;
}) {
  return (
    <BasicsGroup title="Name and headline">
      {storedName && !firstName && !middleName && !lastName ? (
        <ProfileFieldHint>
          Your saved name is {storedName}. Leave the name fields blank to keep
          it.
        </ProfileFieldHint>
      ) : null}
      <div className="grid gap-(--gap-content) md:grid-cols-3">
        <Field>
          <FieldLabel htmlFor={fieldId("first-name")}>First name</FieldLabel>
          <ProfileInput
            id={fieldId("first-name")}
            placeholder="Your first name"
            {...register("identity.firstName")}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={fieldId("middle-name")}>Middle name</FieldLabel>
          <ProfileInput
            id={fieldId("middle-name")}
            placeholder="Optional"
            {...register("identity.middleName")}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={fieldId("last-name")}>Last name</FieldLabel>
          <ProfileInput
            id={fieldId("last-name")}
            placeholder="Your last name"
            {...register("identity.lastName")}
          />
        </Field>
      </div>
      <div className="grid gap-(--gap-content) md:grid-cols-3">
        <Field>
          <FieldLabel htmlFor={fieldId("preferred-name")}>
            Preferred full name
          </FieldLabel>
          <ProfileInput
            id={fieldId("preferred-name")}
            placeholder="Name on resumes"
            {...register("identity.preferredDisplayName")}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={fieldId("headline")}>Headline</FieldLabel>
          <ProfileInput
            id={fieldId("headline")}
            {...register("identity.headline")}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={fieldId("years-experience")}>
            Years of experience
          </FieldLabel>
          <ProfileInput
            id={fieldId("years-experience")}
            min="0"
            step="1"
            type="number"
            {...register("identity.yearsExperience")}
          />
        </Field>
      </div>
    </BasicsGroup>
  );
}
