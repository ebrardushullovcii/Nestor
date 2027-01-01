import type { UseFormRegister } from "react-hook-form";
import { useWatch } from "react-hook-form";
import type { UseFormReturn } from "react-hook-form";
import { Field, FieldLabel } from "@renderer/components/ui/field";
import { getProfileEmailValidationMessage } from "../editing/profile-editor";
import type { ProfileEditorValues } from "../editing/profile-editor";
import {
  ProfileFieldHint,
  ProfileInput,
} from "../../shared/fields/profile-form-primitives";
import { ProfileOptionalSection } from "../background/profile-optional-section";
import { PROFILE_BASICS_BACKUP_PHONE_HINT } from "./profile-basics-copy";
import { BasicsGroup } from "./profile-basics-group";
import { ProfileWebsiteField } from "../background/proof/profile-public-link-fields";

/**
 * Shared optional personal details (time zone, secondary email, extra website)
 * rendered under both Profile › Basics and Guided setup › Basics so imported
 * values can be reviewed and edited before saving on either surface.
 */
export function ProfileMorePersonalDetailsSection(props: {
  idPrefix: string;
  profileForm: UseFormReturn<ProfileEditorValues>;
}) {
  const { control, register } = props.profileForm;
  const fieldId = (field: string) => `${props.idPrefix}-${field}`;
  const secondaryEmailValue =
    useWatch({ control, name: "identity.secondaryEmail" }) ?? "";
  const secondaryEmailValidationMessage = getProfileEmailValidationMessage(
    secondaryEmailValue,
    "Secondary email",
  );
  const secondaryEmailErrorId = `${fieldId("secondary-email")}-error`;

  return (
    <ProfileOptionalSection
      description="Keep the main profile focused on the details Job Finder uses most often. Open this only when an application needs the extras."
      title="More personal details"
    >
      <div className="grid gap-(--gap-content) md:grid-cols-2">
        <Field>
          <FieldLabel htmlFor={fieldId("time-zone")}>Time zone</FieldLabel>
          <ProfileInput
            id={fieldId("time-zone")}
            placeholder="e.g. Europe/Berlin or CET (UTC+1)"
            {...register("identity.timeZone")}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={fieldId("secondary-email")}>
            Secondary email
          </FieldLabel>
          <ProfileInput
            aria-describedby={
              secondaryEmailValidationMessage
                ? secondaryEmailErrorId
                : undefined
            }
            aria-invalid={secondaryEmailValidationMessage ? true : undefined}
            id={fieldId("secondary-email")}
            inputMode="email"
            placeholder="Optional"
            type="email"
            {...register("identity.secondaryEmail")}
          />
          {secondaryEmailValidationMessage ? (
            <p
              className="text-xs leading-5 text-destructive"
              id={secondaryEmailErrorId}
              role="alert"
            >
              {secondaryEmailValidationMessage}
            </p>
          ) : null}
        </Field>
        <div className="md:col-span-2">
          <ProfileWebsiteField
            extra
            id={fieldId("extra-website")}
            profileForm={props.profileForm}
          />
        </div>
      </div>
    </ProfileOptionalSection>
  );
}

export function ProfilePrimaryContactFields({
  fieldId,
  emailValidationMessage,
  emailErrorId,
  register,
  backupPhoneHintId,
}: {
  fieldId: (field: string) => string;
  emailValidationMessage: string | null;
  emailErrorId: string;
  register: UseFormRegister<ProfileEditorValues>;
  backupPhoneHintId: string;
}) {
  return (
    <BasicsGroup title="Contact">
      <div className="grid gap-(--gap-content) md:grid-cols-3">
        <Field>
          <FieldLabel htmlFor={fieldId("email")}>Email</FieldLabel>
          <ProfileInput
            aria-describedby={emailValidationMessage ? emailErrorId : undefined}
            aria-invalid={emailValidationMessage ? true : undefined}
            id={fieldId("email")}
            inputMode="email"
            type="email"
            {...register("identity.email")}
          />
          {emailValidationMessage ? (
            <p
              className="text-xs leading-5 text-destructive"
              id={emailErrorId}
              role="alert"
            >
              {emailValidationMessage}
            </p>
          ) : null}
        </Field>
        <Field>
          <FieldLabel htmlFor={fieldId("phone")}>Phone</FieldLabel>
          <ProfileInput id={fieldId("phone")} {...register("identity.phone")} />
        </Field>
        <Field>
          <FieldLabel htmlFor={fieldId("backup-phone")}>
            Backup phone
          </FieldLabel>
          <ProfileInput
            aria-describedby={backupPhoneHintId}
            id={fieldId("backup-phone")}
            placeholder="Optional"
            {...register("identity.backupPhone")}
          />
        </Field>
      </div>
      <ProfileFieldHint id={backupPhoneHintId}>
        {PROFILE_BASICS_BACKUP_PHONE_HINT}
      </ProfileFieldHint>
    </BasicsGroup>
  );
}
