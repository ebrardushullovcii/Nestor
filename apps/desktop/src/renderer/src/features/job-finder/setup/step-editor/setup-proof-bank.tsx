import type { UseFormReturn } from "react-hook-form";
import { Button } from "@renderer/components/ui/button";

import { Field, FieldLabel } from "@renderer/components/ui/field";

import type { ProfileEditorValues } from "../../profile/editing/profile-editor";
import type { ProfileBackgroundArrays } from "../../profile/basics/profile-field-array-types";
import {
  ProfileInput,
  ProfileTextarea,
} from "../../shared/fields/profile-form-primitives";

import { ProfileRecordCard } from "../../profile/background/records/profile-record-card";
import {
  ProofBankProvenanceFields,
  deriveExperienceOptionsFromForm,
  deriveProjectOptionsFromForm,
  describeActiveProofProvenance,
  joinProfileSummaryParts,
} from "../../profile/background/profile-background-sections";

export function SetupProofBank(props: {
  backgroundArrays: ProfileBackgroundArrays;
  isProfileSetupPending: boolean;
  profileForm: UseFormReturn<ProfileEditorValues>;
}) {
  const experienceOptions = deriveExperienceOptionsFromForm(
    props.profileForm.watch("records.experiences"),
  );
  const projectOptions = deriveProjectOptionsFromForm(
    props.profileForm.watch("projects"),
  );

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-foreground">
            Saved evidence
          </p>
          <p className="text-sm text-foreground-soft">
            Save an achievement with numbers once and reuse it everywhere.
          </p>
        </div>
        <Button
          disabled={props.isProfileSetupPending}
          onClick={() =>
            props.backgroundArrays.proofBankArray.append({
              id: `proof_${crypto.randomUUID().slice(0, 8)}`,
              title: "",
              claim: "",
              heroMetric: "",
              supportingContext: "",
              experienceId: "",
              employerName: "",
              roleTitle: "",
              roleFamilies: "",
              projectIds: "",
              linkIds: "",
            })
          }
          type="button"
          variant="soft"
        >
          Add evidence
        </Button>
      </div>

      {props.backgroundArrays.proofBankArray.fields.length > 0 ? (
        props.backgroundArrays.proofBankArray.fields.map((entry, index) => (
          <SetupProofCard
            key={entry.fieldKey}
            entry={entry}
            index={index}
            editor={props}
            options={{ experienceOptions, projectOptions }}
          />
        ))
      ) : (
        <p
          className="text-sm leading-6 text-foreground-muted"
          data-profile-setup-proof-bank-empty
        >
          Nothing saved yet — choose Add evidence to record an achievement with
          numbers.
        </p>
      )}
    </div>
  );
}

function SetupProofCard({
  entry,
  index,
  editor: props,
  options,
}: {
  entry: ProfileBackgroundArrays["proofBankArray"]["fields"][number];
  index: number;
  editor: Parameters<typeof SetupProofBank>[0];
  options: {
    experienceOptions: ReturnType<typeof deriveExperienceOptionsFromForm>;
    projectOptions: ReturnType<typeof deriveProjectOptionsFromForm>;
  };
}) {
  const { experienceOptions, projectOptions } = options;
  return (
    <ProfileRecordCard
      id={`proof-record-${entry.id}`}
      summary={
        joinProfileSummaryParts([
          describeActiveProofProvenance({
            experienceId: props.profileForm.watch(
              `proofBank.${index}.experienceId`,
            ),
            employerName: props.profileForm.watch(
              `proofBank.${index}.employerName`,
            ),
            roleTitle: props.profileForm.watch(`proofBank.${index}.roleTitle`),
            projectIds: props.profileForm.watch(
              `proofBank.${index}.projectIds`,
            ),
            experienceOptions,
            projectOptions,
          }).summary,
          props.profileForm.watch(`proofBank.${index}.heroMetric`) ||
            props.profileForm.watch(`proofBank.${index}.claim`) ||
            props.profileForm.watch(`proofBank.${index}.supportingContext`),
        ]) || "Add the claim and strongest supporting detail."
      }
      title={
        props.profileForm.watch(`proofBank.${index}.title`)?.trim() ||
        `Proof ${index + 1}`
      }
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="text-(length:--text-field-label) font-medium text-foreground-muted">
          Proof details
        </p>
        <Button
          disabled={props.isProfileSetupPending}
          onClick={() => props.backgroundArrays.proofBankArray.remove(index)}
          size="compact"
          type="button"
          variant="ghost"
        >
          Remove
        </Button>
      </div>
      <div className="grid gap-(--gap-content) md:grid-cols-2 md:items-start">
        <Field>
          <FieldLabel htmlFor={`proof-record-${entry.id}-title`}>
            Title
          </FieldLabel>
          <ProfileInput
            id={`proof-record-${entry.id}-title`}
            {...props.profileForm.register(`proofBank.${index}.title`)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={`proof-record-${entry.id}-hero-metric`}>
            Hero metric
          </FieldLabel>
          <ProfileInput
            id={`proof-record-${entry.id}-hero-metric`}
            {...props.profileForm.register(`proofBank.${index}.heroMetric`)}
          />
        </Field>
        <ProofBankProvenanceFields
          entryId={entry.id}
          experienceOptions={experienceOptions}
          index={index}
          profileForm={props.profileForm}
          projectOptions={projectOptions}
        />
        <Field className="md:col-span-2">
          <FieldLabel htmlFor={`proof-record-${entry.id}-claim`}>
            Claim
          </FieldLabel>
          <ProfileTextarea
            id={`proof-record-${entry.id}-claim`}
            rows={4}
            {...props.profileForm.register(`proofBank.${index}.claim`)}
          />
        </Field>
        <Field className="md:col-span-2">
          <FieldLabel htmlFor={`proof-record-${entry.id}-supporting-context`}>
            Supporting context
          </FieldLabel>
          <ProfileTextarea
            id={`proof-record-${entry.id}-supporting-context`}
            rows={4}
            {...props.profileForm.register(
              `proofBank.${index}.supportingContext`,
            )}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={`proof-record-${entry.id}-role-families`}>
            Relevant role families
          </FieldLabel>
          <ProfileTextarea
            id={`proof-record-${entry.id}-role-families`}
            rows={4}
            {...props.profileForm.register(`proofBank.${index}.roleFamilies`)}
          />
        </Field>
      </div>
    </ProfileRecordCard>
  );
}
