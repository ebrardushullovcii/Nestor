import { ProfileRemoveMenu } from "../background/records/profile-remove-menu";
import type { UseFormRegister, UseFormGetValues } from "react-hook-form";
import type { Control, UseFormReturn } from "react-hook-form";
import { Controller } from "react-hook-form";
import { Button } from "@renderer/components/ui/button";
import { ProfileOptionalSection } from "../background/profile-optional-section";
import { FieldLabel } from "@renderer/components/ui/field";
import type { ProfileEditorValues } from "../editing/profile-editor";
import {
  ProfileInput,
  ProfileTextarea,
  profileSelectTriggerClassName,
} from "../../shared/fields/profile-form-primitives";
import {
  PROFILE_WORK_CONSTRAINT_COPY,
  workAuthorizationInOwnWordsExample,
} from "./profile-work-constraints-copy";
import type { ProfileBackgroundArrays } from "../basics/profile-field-array-types";
import { BooleanSelectField } from "../basics/profile-boolean-select";

export function ProfileWorkAuthorizationFields({
  authorizedWorkCountriesId,
  register,
  profileControl,
  ownWordsId,
  getValues,
  props,
}: {
  authorizedWorkCountriesId: "profile-setup-field-eligibility-authorized-work-countries";
  register: UseFormRegister<ProfileEditorValues>;
  profileControl: Control<ProfileEditorValues>;
  ownWordsId: "profile-setup-field-eligibility-work-authorization-in-own-words";
  getValues: UseFormGetValues<ProfileEditorValues>;
  props: {
    limitedPermissionArray: ProfileBackgroundArrays["limitedPermissionArray"];
    busy: boolean;
    profileForm: UseFormReturn<ProfileEditorValues>;
  };
}) {
  return (
    <article className="grid gap-4">
      <h3 className="font-semibold text-(--text-headline)">Authorization</h3>
      <div className="grid gap-(--gap-content) md:grid-cols-2 md:items-start">
        <div className="grid min-w-0 content-start gap-(--gap-field) h-full">
          <FieldLabel htmlFor={authorizedWorkCountriesId}>
            {PROFILE_WORK_CONSTRAINT_COPY.authorizedWorkCountries.label}
          </FieldLabel>
          <ProfileTextarea
            aria-describedby={`${authorizedWorkCountriesId}-help`}
            className="min-h-(--textarea-tall) max-h-(--textarea-tall)"
            id={authorizedWorkCountriesId}
            placeholder={
              PROFILE_WORK_CONSTRAINT_COPY.authorizedWorkCountries.placeholder
            }
            rows={4}
            {...register("eligibility.authorizedWorkCountries")}
          />
          <p
            className="text-xs leading-5 text-foreground-muted"
            id={`${authorizedWorkCountriesId}-help`}
          >
            {PROFILE_WORK_CONSTRAINT_COPY.authorizedWorkCountries.description}
          </p>
        </div>
        <BooleanSelectField
          control={profileControl}
          description={
            PROFILE_WORK_CONSTRAINT_COPY.requiresVisaSponsorship.description
          }
          id="profile-setup-field-eligibility-requires-visa-sponsorship"
          label={PROFILE_WORK_CONSTRAINT_COPY.requiresVisaSponsorship.label}
          name="eligibility.requiresVisaSponsorship"
        />
        <BooleanSelectField
          control={profileControl}
          description={PROFILE_WORK_CONSTRAINT_COPY.remoteEligible.description}
          id="profile-setup-field-eligibility-remote-eligible"
          label={PROFILE_WORK_CONSTRAINT_COPY.remoteEligible.label}
          name="eligibility.remoteEligible"
        />
        <div className="grid min-w-0 content-start gap-(--gap-field) h-full">
          <FieldLabel htmlFor={ownWordsId}>
            {PROFILE_WORK_CONSTRAINT_COPY.workAuthorizationInOwnWords.label}
          </FieldLabel>
          <ProfileTextarea
            aria-describedby={`${ownWordsId}-help`}
            className="min-h-(--textarea-tall) max-h-(--textarea-tall)"
            id={ownWordsId}
            placeholder={workAuthorizationInOwnWordsExample(
              getValues("identity.currentCountry") || null,
            )}
            rows={4}
            {...register("eligibility.workAuthorizationInOwnWords")}
          />
          <p
            className="text-xs leading-5 text-foreground-muted"
            id={`${ownWordsId}-help`}
          >
            {
              PROFILE_WORK_CONSTRAINT_COPY.workAuthorizationInOwnWords
                .description
            }
          </p>
        </div>
      </div>
      <ProfileLimitedWorkPermissionEditor
        props={props}
        register={register}
        profileControl={profileControl}
      />
    </article>
  );
}

export function ProfileLimitedPermissionSection({
  getValues,
  securityClearanceId,
  register,
}: {
  getValues: UseFormGetValues<ProfileEditorValues>;
  securityClearanceId: string;
  register: UseFormRegister<ProfileEditorValues>;
}) {
  return (
    <ProfileOptionalSection
      defaultOpen={Boolean(getValues("eligibility.securityClearance"))}
      description="Only keep the screening details here that actually come up in your target roles."
      title="Extra screening details"
    >
      <div className="grid gap-(--gap-content) md:grid-cols-2 md:items-start">
        <div className="grid min-w-0 content-start gap-(--gap-field) h-full">
          <FieldLabel htmlFor={securityClearanceId}>
            Security clearance
          </FieldLabel>
          <ProfileInput
            id={securityClearanceId}
            {...register("eligibility.securityClearance")}
          />
        </div>
      </div>
    </ProfileOptionalSection>
  );
}

function ProfileLimitedWorkPermissionEditor({
  props,
  register,
  profileControl,
}: {
  props: {
    limitedPermissionArray: ProfileBackgroundArrays["limitedPermissionArray"];
    busy: boolean;
    profileForm: UseFormReturn<ProfileEditorValues>;
  };
  register: UseFormRegister<ProfileEditorValues>;
  profileControl: Control<ProfileEditorValues>;
}) {
  return (
    <div className="grid gap-3">
      <h4 className="text-sm font-medium">Limited work permission</h4>
      <p className="text-xs text-foreground-muted">
        Save student or other limited permits here. Job Finder checks these
        limits against each job and leaves uncertain authorization and
        sponsorship questions for you. Reusable answers do not override these
        limits.
      </p>
      {props.limitedPermissionArray.fields.map((permission, index) => (
        <div className="grid gap-3" key={permission.fieldKey}>
          <label className="grid gap-1 text-sm">
            Permit country
            <ProfileInput
              {...register(
                `eligibility.limitedWorkPermissions.${index}.country`,
              )}
              placeholder="Germany"
            />
          </label>
          <label className="grid gap-1 text-sm">
            Permit limits
            <ProfileTextarea
              {...register(
                `eligibility.limitedWorkPermissions.${index}.conditions`,
              )}
              placeholder="Student work permission; include hours, dates and other limits you know"
            />
          </label>
          <Controller
            control={profileControl}
            name={`eligibility.limitedWorkPermissions.${index}.requiresFutureSponsorship`}
            render={({ field }) => (
              <label className="grid gap-1 text-sm">
                Will you need sponsorship for future work in this country?
                <select className={profileSelectTriggerClassName} {...field}>
                  <option value="">Not set</option>
                  <option value="yes">Yes</option>
                  <option value="no">No</option>
                </select>
              </label>
            )}
          />
          <ProfileRemoveMenu
            label="Limited work permission actions"
            removeLabel="Remove permit"
            disabled={false}
            pending={false}
            onRemove={() => props.limitedPermissionArray.remove(index)}
          />
        </div>
      ))}
      <Button
        className="justify-self-start"
        disabled={props.busy}
        size="compact"
        type="button"
        variant="soft"
        onClick={() =>
          props.limitedPermissionArray.append({
            country: "",
            conditions: "",
            requiresFutureSponsorship: "",
          })
        }
      >
        Add limited permission
      </Button>
    </div>
  );
}
