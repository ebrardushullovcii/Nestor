import type { UseFormRegister } from "react-hook-form";
import type { Control } from "react-hook-form";
import { FieldLabel } from "@renderer/components/ui/field";
import type { ProfileEditorValues } from "./profile-editor";
import {
  ProfileInput,
  ProfileTextarea,
} from "../shared/profile-form-primitives";
import { PROFILE_WORK_CONSTRAINT_COPY } from "./profile-work-constraints-copy";
import { BooleanSelectField } from "./profile-boolean-select";

export function ProfileRelocationFields({
  profileControl,
  preferredRelocationRegionsId,
  register,
}: {
  profileControl: Control<ProfileEditorValues>;
  preferredRelocationRegionsId: "profile-setup-field-eligibility-preferred-relocation-regions";
  register: UseFormRegister<ProfileEditorValues>;
}) {
  return (
    <article className="surface-card-tint grid gap-4 rounded-(--radius-panel) border border-(--surface-panel-border) p-4">
      <h3 className="font-semibold text-(--text-headline)">
        Relocation and travel
      </h3>
      <div className="grid gap-(--gap-content) md:grid-cols-2 md:items-start">
        <BooleanSelectField
          control={profileControl}
          description={
            PROFILE_WORK_CONSTRAINT_COPY.willingToRelocate.description
          }
          id="profile-setup-field-eligibility-willing-to-relocate"
          label={PROFILE_WORK_CONSTRAINT_COPY.willingToRelocate.label}
          name="eligibility.willingToRelocate"
        />
        <BooleanSelectField
          control={profileControl}
          description={PROFILE_WORK_CONSTRAINT_COPY.willingToTravel.description}
          id="profile-setup-field-eligibility-willing-to-travel"
          label={PROFILE_WORK_CONSTRAINT_COPY.willingToTravel.label}
          name="eligibility.willingToTravel"
        />
        <div className="grid min-w-0 content-start gap-(--gap-field) h-full">
          <FieldLabel htmlFor={preferredRelocationRegionsId}>
            {PROFILE_WORK_CONSTRAINT_COPY.preferredRelocationRegions.label}
          </FieldLabel>
          <ProfileTextarea
            aria-describedby={`${preferredRelocationRegionsId}-help`}
            className="min-h-(--textarea-tall) max-h-(--textarea-tall)"
            id={preferredRelocationRegionsId}
            placeholder={
              PROFILE_WORK_CONSTRAINT_COPY.preferredRelocationRegions
                .placeholder
            }
            rows={4}
            {...register("eligibility.preferredRelocationRegions")}
          />
          <p
            className="text-xs leading-5 text-foreground-muted"
            id={`${preferredRelocationRegionsId}-help`}
          >
            {
              PROFILE_WORK_CONSTRAINT_COPY.preferredRelocationRegions
                .description
            }
          </p>
        </div>
      </div>
    </article>
  );
}

export function ProfileStartDateFields({
  noticePeriodId,
  register,
  availableStartDateId,
}: {
  noticePeriodId: string;
  register: UseFormRegister<ProfileEditorValues>;
  availableStartDateId: "profile-setup-field-eligibility-available-start-date";
}) {
  return (
    <article className="surface-card-tint grid gap-4 rounded-(--radius-panel) border border-(--surface-panel-border) p-4">
      <h3 className="font-semibold text-(--text-headline)">Availability</h3>
      <div className="grid gap-(--gap-content) md:grid-cols-2 md:items-start">
        <div className="grid min-w-0 content-start gap-(--gap-field) h-full">
          <FieldLabel htmlFor={noticePeriodId}>Notice period (days)</FieldLabel>
          <ProfileInput
            id={noticePeriodId}
            min="0"
            step="1"
            type="number"
            {...register("eligibility.noticePeriodDays")}
          />
        </div>
        <div className="grid min-w-0 content-start gap-(--gap-field) h-full">
          <FieldLabel htmlFor={availableStartDateId}>
            Available start date
          </FieldLabel>
          <ProfileInput
            id={availableStartDateId}
            placeholder="Leave blank if flexible"
            {...register("eligibility.availableStartDate")}
          />
        </div>
      </div>
    </article>
  );
}
