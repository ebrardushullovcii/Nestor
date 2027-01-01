import { useId } from "react";
import type { Control } from "react-hook-form";
import { Controller } from "react-hook-form";
import { FieldLabel } from "@renderer/components/ui/field";
import { FormSelect } from "../../shared/fields/form-select";
import type { BooleanSelectValue } from "../../shared/job-finder-types";
import type { ProfileEditorValues } from "../editing/profile-editor";
import { profileSelectTriggerClassName } from "../../shared/fields/profile-form-primitives";
const booleanSelectOptions = [
  { label: "Not set", value: "" },
  { label: "Yes", value: "yes" },
  { label: "No", value: "no" },
];

export function BooleanSelectField(props: {
  control: Control<ProfileEditorValues>;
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
            options={booleanSelectOptions}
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
              className="text-xs leading-5 text-foreground-muted"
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
