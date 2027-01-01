import { useFormState, useWatch } from "react-hook-form";
import type { UseFormReturn } from "react-hook-form";
import { getProfileEmailValidationMessage } from "../editing/profile-editor";
import type { ProfileEditorValues } from "../editing/profile-editor";
import { ProfileNameFields } from "./profile-name-fields";
import { ProfilePrimaryContactFields } from "./profile-contact-fields";
import {
  ProfileBirthdayFields,
  ProfileAddressFields,
} from "./profile-personal-fields";
import { ProfilePublicLinkFields } from "../background/proof/profile-public-link-fields";
import { ProfileSummaryField } from "./profile-summary-field";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/u;

function formatProfileDisplayedLocation(input: {
  city: string;
  country: string;
  region: string;
}): string {
  return [input.city, input.region, input.country]
    .map((part) => part.trim())
    .filter(Boolean)
    .join(", ");
}

export function ProfileBasicsFields(props: {
  /** Namespaces the field ids so setup and Profile never collide. */
  idPrefix: string;
  profileForm: UseFormReturn<ProfileEditorValues>;
}) {
  const { control, register, setValue } = props.profileForm;
  const fieldId = (field: string) => `${props.idPrefix}-${field}`;
  const [storedName, firstName, middleName, lastName] = useWatch({
    control,
    name: [
      "identity.storedFullName",
      "identity.firstName",
      "identity.middleName",
      "identity.lastName",
    ],
  });
  const emailValue = useWatch({ control, name: "identity.email" });
  const emailValidationMessage = getProfileEmailValidationMessage(emailValue);
  const emailErrorId = `${fieldId("email")}-error`;
  const summaryHintId = `${fieldId("professional-summary")}-hint`;
  const personalHintId = `${fieldId("personal")}-hint`;
  const citizenshipHintId = `${fieldId("citizenship")}-hint`;
  const backupPhoneHintId = `${fieldId("backup-phone")}-hint`;
  // The picker holds YYYY-MM-DD; a date imported as the resume wrote it
  // stays readable and editable as text instead of showing an empty picker.
  const dateOfBirth = (
    useWatch({ control, name: "identity.dateOfBirth" }) ?? ""
  ).trim();
  const dateOfBirthType =
    !dateOfBirth || ISO_DATE.test(dateOfBirth) ? "date" : "text";
  const city = useWatch({ control, name: "identity.currentCity" }) ?? "";
  const region = useWatch({ control, name: "identity.currentRegion" }) ?? "";
  const country = useWatch({ control, name: "identity.currentCountry" }) ?? "";
  const storedLocation = (
    useWatch({ control, name: "identity.currentLocation" }) ?? ""
  ).trim();
  const { dirtyFields } = useFormState({
    control,
    name: [
      "identity.currentCity",
      "identity.currentRegion",
      "identity.currentCountry",
    ],
  });
  const hasEditedLocationParts = Boolean(
    dirtyFields.identity?.currentCity ||
    dirtyFields.identity?.currentRegion ||
    dirtyFields.identity?.currentCountry,
  );
  // Mirrors `buildProfileUpdatePayload`: the stored line stays authoritative
  // until one of the parts it is built from is actually edited. Composing the
  // hint unconditionally made it contradict the record it described — an
  // imported "Cedar Park, TX 78613" was announced as "Cedar Park, TX, United
  // States" even though nothing on the page had changed and nothing would be
  // saved.
  const displayedLocation =
    !hasEditedLocationParts && storedLocation
      ? storedLocation
      : formatProfileDisplayedLocation({
          city,
          country,
          region,
        });

  return (
    <div className="grid gap-(--gap-card)">
      <ProfileNameFields
        storedName={storedName}
        firstName={firstName}
        middleName={middleName}
        lastName={lastName}
        fieldId={fieldId}
        register={register}
      />

      <ProfilePrimaryContactFields
        fieldId={fieldId}
        emailValidationMessage={emailValidationMessage}
        emailErrorId={emailErrorId}
        register={register}
        backupPhoneHintId={backupPhoneHintId}
      />

      <ProfileBirthdayFields
        fieldId={fieldId}
        personalHintId={personalHintId}
        dateOfBirthType={dateOfBirthType}
        register={register}
        citizenshipHintId={citizenshipHintId}
      />

      <ProfileAddressFields
        fieldId={fieldId}
        register={register}
        displayedLocation={displayedLocation}
      />

      <ProfilePublicLinkFields
        fieldId={fieldId}
        profileForm={props.profileForm}
      />

      <ProfileSummaryField
        fieldId={fieldId}
        summaryHintId={summaryHintId}
        register={register}
        setValue={setValue}
      />
    </div>
  );
}

export { ProfileMorePersonalDetailsSection } from "./profile-contact-fields";
