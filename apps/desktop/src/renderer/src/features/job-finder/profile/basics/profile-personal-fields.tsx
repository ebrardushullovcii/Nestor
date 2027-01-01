import type { UseFormRegister } from "react-hook-form";
import { Field, FieldLabel } from "@renderer/components/ui/field";
import type { ProfileEditorValues } from "../editing/profile-editor";
import {
  ProfileFieldHint,
  ProfileInput,
} from "../../shared/fields/profile-form-primitives";
import {
  PROFILE_BASICS_PERSONAL_HINT,
  PROFILE_BASICS_CITIZENSHIP_HINT,
} from "./profile-basics-copy";
import { BasicsGroup } from "./profile-basics-group";

export function ProfileBirthdayFields({
  fieldId,
  personalHintId,
  dateOfBirthType,
  register,
  citizenshipHintId,
}: {
  fieldId: (field: string) => string;
  personalHintId: string;
  dateOfBirthType: "text" | "date";
  register: UseFormRegister<ProfileEditorValues>;
  citizenshipHintId: string;
}) {
  return (
    <BasicsGroup title="Date of birth and citizenship">
      <div className="grid gap-(--gap-content) md:grid-cols-2">
        <Field>
          <FieldLabel htmlFor={fieldId("date-of-birth")}>
            Date of birth
          </FieldLabel>
          <ProfileInput
            aria-describedby={personalHintId}
            id={fieldId("date-of-birth")}
            placeholder="YYYY-MM-DD"
            type={dateOfBirthType}
            {...register("identity.dateOfBirth")}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={fieldId("citizenship")}>Citizenship</FieldLabel>
          <ProfileInput
            aria-describedby={`${citizenshipHintId} ${personalHintId}`}
            id={fieldId("citizenship")}
            placeholder="Passport country first, e.g. Portugal, Brazil"
            {...register("identity.citizenshipCountries")}
          />
          <ProfileFieldHint id={citizenshipHintId}>
            {PROFILE_BASICS_CITIZENSHIP_HINT}
          </ProfileFieldHint>
        </Field>
      </div>
      <ProfileFieldHint id={personalHintId}>
        {PROFILE_BASICS_PERSONAL_HINT}
      </ProfileFieldHint>
    </BasicsGroup>
  );
}

export function ProfileAddressFields({
  fieldId,
  register,
  displayedLocation,
}: {
  fieldId: (field: string) => string;
  register: UseFormRegister<ProfileEditorValues>;
  displayedLocation: string;
}) {
  return (
    <BasicsGroup title="Address">
      <div className="grid gap-(--gap-content) md:grid-cols-3">
        <Field className="md:col-span-2">
          <FieldLabel htmlFor={fieldId("street-address")}>
            Street address
          </FieldLabel>
          <ProfileInput
            id={fieldId("street-address")}
            placeholder="Street and number, apartment"
            {...register("identity.streetAddress")}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={fieldId("postal-code")}>Postal code</FieldLabel>
          <ProfileInput
            id={fieldId("postal-code")}
            {...register("identity.postalCode")}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={fieldId("city")}>City</FieldLabel>
          <ProfileInput
            id={fieldId("city")}
            {...register("identity.currentCity")}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={fieldId("region")}>State or region</FieldLabel>
          <ProfileInput
            id={fieldId("region")}
            {...register("identity.currentRegion")}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={fieldId("country")}>Country</FieldLabel>
          <ProfileInput
            id={fieldId("country")}
            {...register("identity.currentCountry")}
          />
        </Field>
      </div>
      <ProfileFieldHint>
        {displayedLocation
          ? `City, region and country are shown on your profile and resumes as “${displayedLocation}”. Street and postal code are optional and only go into application forms that ask for your address. Job Finder does not use your address as a preferred search location unless you add it in Job targets.`
          : "City, region and country are shown on your profile and resumes. Street and postal code are optional and only go into application forms that ask for your address. Job Finder does not use your address as a preferred search location unless you add it in Job targets."}
      </ProfileFieldHint>
    </BasicsGroup>
  );
}
