import { useId } from "react";

import type { UseFormReturn } from "react-hook-form";
import { Controller } from "react-hook-form";

import { Disclosure } from "@renderer/components/ui/disclosure";

import { FieldLabel } from "@renderer/components/ui/field";

import { FormSelect } from "../../shared/fields/form-select";

import type { BooleanSelectValue } from "../../shared/job-finder-types";
import type { ProfileEditorValues } from "../../profile/editing/profile-editor";
import {
  ProfileTextarea,
  profileSelectTriggerClassName,
} from "../../shared/fields/profile-form-primitives";

import { PROFILE_WORK_CONSTRAINT_COPY } from "../../profile/preferences/profile-work-constraints-copy";

import { SETUP_BLOCK_CLASS } from "./setup-target-block";
const booleanSelectOptions = [
  { label: "Not set", value: "" },
  { label: "Yes", value: "yes" },
  { label: "No", value: "no" },
] as const;

function SetupBooleanField(props: {
  control: UseFormReturn<ProfileEditorValues>["control"];
  description?: string;
  id?: string;
  label: string;
  name:
    | "eligibility.remoteEligible"
    | "eligibility.requiresVisaSponsorship"
    | "eligibility.willingToRelocate"
    | "eligibility.willingToTravel";
}) {
  const generatedId = useId();
  const fieldId = props.id ?? generatedId;
  const descriptionId = `${fieldId}-help`;

  return (
    <Controller
      control={props.control}
      name={props.name}
      render={({ field }) => (
        <div className="grid min-w-0 content-start gap-(--gap-field) h-full">
          <FieldLabel htmlFor={fieldId}>{props.label}</FieldLabel>
          <FormSelect
            onValueChange={(value) =>
              field.onChange(value as BooleanSelectValue)
            }
            options={booleanSelectOptions.map((option) => ({ ...option }))}
            placeholder="Not set"
            {...(props.description
              ? { triggerAriaDescribedBy: descriptionId }
              : {})}
            triggerClassName={profileSelectTriggerClassName}
            triggerId={fieldId}
            value={field.value}
          />
          {props.description ? (
            <p
              className="text-(length:--text-body) leading-6 text-foreground"
              id={descriptionId}
            >
              {props.description}
            </p>
          ) : null}
        </div>
      )}
    />
  );
}

export function SetupRelocationFields(props: {
  profileForm: UseFormReturn<ProfileEditorValues>;
  locationPreferencesId: string;
}) {
  const { locationPreferencesId } = props;
  const willingToRelocateId =
    "profile-setup-field-eligibility-willing-to-relocate";
  const willingToTravelId = "profile-setup-field-eligibility-willing-to-travel";

  return (
    <Disclosure
      className={SETUP_BLOCK_CLASS}
      contentClassName="pt-0"
      data-profile-setup-block="more-about-you"
      size="block"
      summary={
        <span className="grid gap-1">
          <span className="text-sm font-semibold text-foreground">
            More about you{" "}
            <span className="font-normal text-foreground-soft">(optional)</span>
          </span>
          <span
            className="text-sm font-normal leading-6 text-foreground-soft"
            data-profile-setup-work-details-intro
          >
            Relocation and travel. Leave Not set if you don&apos;t know.
          </span>
        </span>
      }
    >
      <div className="grid gap-(--gap-content) pt-4 md:grid-cols-2">
        <div className="grid min-w-0 content-start gap-(--gap-field)">
          <FieldLabel htmlFor={locationPreferencesId}>
            {PROFILE_WORK_CONSTRAINT_COPY.preferredRelocationRegions.label}
          </FieldLabel>
          <ProfileTextarea
            id={locationPreferencesId}
            placeholder={
              PROFILE_WORK_CONSTRAINT_COPY.preferredRelocationRegions
                .placeholder
            }
            rows={3}
            {...props.profileForm.register(
              "eligibility.preferredRelocationRegions",
            )}
          />
        </div>
        <SetupBooleanField
          control={props.profileForm.control}
          description={
            PROFILE_WORK_CONSTRAINT_COPY.willingToRelocate.description
          }
          id={willingToRelocateId}
          label={PROFILE_WORK_CONSTRAINT_COPY.willingToRelocate.label}
          name="eligibility.willingToRelocate"
        />
        <SetupBooleanField
          control={props.profileForm.control}
          description={PROFILE_WORK_CONSTRAINT_COPY.willingToTravel.description}
          id={willingToTravelId}
          label={PROFILE_WORK_CONSTRAINT_COPY.willingToTravel.label}
          name="eligibility.willingToTravel"
        />
      </div>
    </Disclosure>
  );
}
