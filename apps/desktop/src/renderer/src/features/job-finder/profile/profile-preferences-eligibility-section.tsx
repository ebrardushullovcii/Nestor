import { useId } from "react";
import type { UseFormReturn } from "react-hook-form";
import type { ProfileEditorValues } from "./profile-editor";
import { ProfileSectionHeader } from "../shared/profile-section-header";
import type { ProfileBackgroundArrays } from "./profile-field-array-types";
import {
  ProfileWorkAuthorizationFields,
  ProfileLimitedPermissionSection,
} from "./profile-work-authorization-fields";
import {
  ProfileRelocationFields,
  ProfileStartDateFields,
} from "./profile-work-availability-fields";
import { ProfileApplicationContactFields } from "./profile-application-contact-fields";

export function ProfilePreferencesEligibilitySection(props: {
  limitedPermissionArray: ProfileBackgroundArrays["limitedPermissionArray"];
  busy: boolean;
  profileForm: UseFormReturn<ProfileEditorValues>;
}) {
  const { control: profileControl, register, getValues } = props.profileForm;
  const authorizedWorkCountriesId =
    "profile-setup-field-eligibility-authorized-work-countries";
  const preferredRelocationRegionsId =
    "profile-setup-field-eligibility-preferred-relocation-regions";
  const securityClearanceId = useId();
  const ownWordsId =
    "profile-setup-field-eligibility-work-authorization-in-own-words";
  const noticePeriodId = useId();
  const availableStartDateId =
    "profile-setup-field-eligibility-available-start-date";
  const preferredApplicationEmailId =
    "profile-setup-field-application-identity-preferred-email";
  const preferredApplicationPhoneId =
    "profile-setup-field-application-identity-preferred-phone";
  const preferredApplicationLinksId =
    "profile-setup-field-application-identity-preferred-links";
  return (
    <section
      id="profile-work-eligibility"
      className="grid content-start gap-(--gap-card) scroll-mt-4"
    >
      <ProfileSectionHeader
        eyebrow="Preferences"
        title="Work eligibility"
        description="Record only legal work-authorization facts you know. Leave unknown answers Not set; Job Finder will not guess from your resume or your preferred work mode."
      />

      <ProfileWorkAuthorizationFields
        authorizedWorkCountriesId={authorizedWorkCountriesId}
        register={register}
        profileControl={profileControl}
        ownWordsId={ownWordsId}
        getValues={getValues}
        props={props}
      />

      <ProfileLimitedPermissionSection
        getValues={getValues}
        securityClearanceId={securityClearanceId}
        register={register}
      />

      <ProfileRelocationFields
        profileControl={profileControl}
        preferredRelocationRegionsId={preferredRelocationRegionsId}
        register={register}
      />

      <ProfileStartDateFields
        noticePeriodId={noticePeriodId}
        register={register}
        availableStartDateId={availableStartDateId}
      />

      <ProfileApplicationContactFields
        preferredApplicationEmailId={preferredApplicationEmailId}
        register={register}
        preferredApplicationPhoneId={preferredApplicationPhoneId}
        preferredApplicationLinksId={preferredApplicationLinksId}
        props={props}
      />
    </section>
  );
}
