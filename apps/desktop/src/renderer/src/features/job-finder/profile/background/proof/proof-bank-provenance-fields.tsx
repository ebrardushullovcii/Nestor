import type { UseFormReturn } from "react-hook-form";
import { Field, FieldLabel } from "@renderer/components/ui/field";
import type {
  ProfileEditorValues,
  ProofBankExperienceOption,
} from "../../editing/profile-editor";
import {
  ProfileInput,
  profileSelectTriggerClassName,
} from "../../../shared/fields/profile-form-primitives";
import { Controller } from "react-hook-form";
import { FormSelect } from "../../../shared/fields/form-select";
import type { ProofBankProjectOption } from "./profile-proof-provenance";
import { describeActiveProofProvenance } from "./profile-proof-provenance";

export function ProofBankProvenanceFields(props: {
  entryId: string;
  index: number;
  profileForm: UseFormReturn<ProfileEditorValues>;
  experienceOptions: readonly ProofBankExperienceOption[];
  projectOptions?: readonly ProofBankProjectOption[];
}) {
  const { control, register, watch } = props.profileForm;
  const experienceId = watch(`proofBank.${props.index}.experienceId`);
  const employerName = watch(`proofBank.${props.index}.employerName`);
  const roleTitle = watch(`proofBank.${props.index}.roleTitle`);
  const projectIds = watch(`proofBank.${props.index}.projectIds`);
  const scope = describeActiveProofProvenance({
    experienceId,
    employerName,
    roleTitle,
    projectIds,
    experienceOptions: props.experienceOptions,
    ...(props.projectOptions ? { projectOptions: props.projectOptions } : {}),
  });

  function buildProofFieldId(field: string) {
    return `proof-record-${props.entryId}-${field}`;
  }

  return (
    <>
      <Controller
        control={control}
        name={`proofBank.${props.index}.experienceId`}
        render={({ field }) => {
          const currentValue = field.value ?? "";
          const options = [
            {
              label: "None / independent or unattributed",
              value: "",
            },
            ...props.experienceOptions,
            ...(currentValue &&
            !props.experienceOptions.some(
              (option) => option.value === currentValue,
            )
              ? [
                  {
                    label: `Missing or draft experience (${currentValue})`,
                    value: currentValue,
                  },
                ]
              : []),
          ];
          return (
            <Field className="md:col-span-2">
              <FieldLabel htmlFor={buildProofFieldId("experience-id")}>
                Linked work experience
              </FieldLabel>
              <FormSelect
                onValueChange={field.onChange}
                options={options}
                placeholder="None / independent or unattributed"
                triggerClassName={profileSelectTriggerClassName}
                triggerId={buildProofFieldId("experience-id")}
                value={currentValue}
              />
              <p className="text-xs text-foreground-muted">{scope.detail}</p>
            </Field>
          );
        }}
      />
      <Field>
        <FieldLabel htmlFor={buildProofFieldId("employer-name")}>
          Employer (optional)
        </FieldLabel>
        <ProfileInput
          id={buildProofFieldId("employer-name")}
          placeholder="Example: Northwind Systems"
          {...register(`proofBank.${props.index}.employerName`)}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={buildProofFieldId("role-title")}>
          Role title (optional)
        </FieldLabel>
        <ProfileInput
          id={buildProofFieldId("role-title")}
          placeholder="Example: Senior Backend Engineer"
          {...register(`proofBank.${props.index}.roleTitle`)}
        />
      </Field>
    </>
  );
}
