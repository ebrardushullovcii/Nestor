import type { UseFormRegister } from "react-hook-form";
import type { UseFormReturn } from "react-hook-form";
import { Button } from "@renderer/components/ui/button";
import { Field, FieldLabel } from "@renderer/components/ui/field";
import type {
  ProfileEditorValues,
  ProofBankExperienceOption,
} from "../../editing/profile-editor";
import type { ProfileBackgroundArrays } from "../../basics/profile-field-array-types";
import { EmptyState } from "../../../shared/notices/empty-state";
import {
  ProfileInput,
  ProfileTextarea,
} from "../../../shared/fields/profile-form-primitives";
import { ProfileRecordCard } from "../records/profile-record-card";
import { ProfileSectionHeader } from "../../../shared/profile-section-header";
import { useProfileAppendedRecordOpenSignal } from "../../editing/fields/use-profile-appended-record-open-signal";
import { joinProfileSummaryParts } from "../records/profile-record-display";
import type { ProofBankProjectOption } from "./profile-proof-provenance";
import {
  deriveExperienceOptionsFromForm,
  deriveProjectOptionsFromForm,
  describeActiveProofProvenance,
} from "./profile-proof-provenance";
import { ProofBankProvenanceFields } from "./proof-bank-provenance-fields";
import { ProfileSupportingRecordHeader } from "./profile-supporting-detail-group";

type ProofBankSectionProps = {
  backgroundArrays: ProfileBackgroundArrays;
  experienceOptions?: readonly ProofBankExperienceOption[];
  projectOptions?: readonly ProofBankProjectOption[];
  isProfileSetupPending: boolean;
  profileForm: UseFormReturn<ProfileEditorValues>;
};

export function ProfileBackgroundProofBankSection(
  props: ProofBankSectionProps,
) {
  const { proofBankArray } = props.backgroundArrays;
  const { register, watch } = props.profileForm;
  const experienceOptions =
    props.experienceOptions ??
    deriveExperienceOptionsFromForm(watch("records.experiences"));
  const projectOptions =
    props.projectOptions ?? deriveProjectOptionsFromForm(watch("projects"));
  const {
    forgetAppendedRecord,
    getAppendedRecordOpenSignal,
    markAppendedRecord,
  } = useProfileAppendedRecordOpenSignal();

  function buildProofFieldId(recordId: string, field: string) {
    return `proof-record-${recordId}-${field}`;
  }

  function handleAddProof() {
    const recordId = `proof_${crypto.randomUUID().slice(0, 8)}`;
    proofBankArray.append({
      id: recordId,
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
    });
    markAppendedRecord(recordId);
  }

  function handleRemoveProof(index: number) {
    forgetAppendedRecord(proofBankArray.fields[index]?.id ?? "");
    proofBankArray.remove(index);
  }

  return (
    <section className="grid content-start gap-(--gap-card)">
      <ProfileSectionHeader
        eyebrow="Saved evidence"
        title="Reusable proof and case studies"
        description="Capture the strongest claims, metrics, and supporting links once so resumes and future applications can reuse them safely."
        action={
          <Button
            disabled={props.isProfileSetupPending}
            pending={props.isProfileSetupPending}
            onClick={handleAddProof}
            size="compact"
            type="button"
            variant="soft"
          >
            Add evidence
          </Button>
        }
      />

      <div className="grid gap-4">
        {proofBankArray.fields.length > 0 ? (
          proofBankArray.fields.map((entry, index) => (
            <ProfileRecordCard
              id={`proof-record-${entry.id}`}
              key={entry.fieldKey}
              defaultOpen={index === 0}
              forceOpenSignal={getAppendedRecordOpenSignal(entry.id)}
              summary={joinProfileSummaryParts([
                describeActiveProofProvenance({
                  experienceId: watch(`proofBank.${index}.experienceId`),
                  employerName: watch(`proofBank.${index}.employerName`),
                  roleTitle: watch(`proofBank.${index}.roleTitle`),
                  projectIds: watch(`proofBank.${index}.projectIds`),
                  experienceOptions,
                  projectOptions,
                }).summary,
                watch(`proofBank.${index}.title`),
                watch(`proofBank.${index}.heroMetric`),
              ])}
              title={
                watch(`proofBank.${index}.title`)?.trim() ||
                `Proof ${index + 1}`
              }
            >
              <ProfileSupportingRecordHeader
                label="Proof details"
                pending={props.isProfileSetupPending}
                onRemove={() => handleRemoveProof(index)}
              />
              <ProfileProofBankFields
                buildProofFieldId={buildProofFieldId}
                entry={entry}
                register={register}
                index={index}
                experienceOptions={experienceOptions}
                props={props}
                projectOptions={projectOptions}
              />
            </ProfileRecordCard>
          ))
        ) : (
          <EmptyState
            description="Add reusable proof points here when you want resumes and apply help to reuse verified wins instead of rewording the same story each time."
            title="No proof saved yet"
          />
        )}
      </div>
    </section>
  );
}

function ProfileProofBankFields({
  buildProofFieldId,
  entry,
  register,
  index,
  experienceOptions,
  props,
  projectOptions,
}: {
  buildProofFieldId: (recordId: string, field: string) => string;
  entry: ProfileBackgroundArrays["proofBankArray"]["fields"][number];
  register: UseFormRegister<ProfileEditorValues>;
  index: number;
  experienceOptions: readonly ProofBankExperienceOption[];
  props: ProofBankSectionProps;
  projectOptions: readonly ProofBankProjectOption[];
}) {
  return (
    <div className="grid gap-(--gap-content) md:grid-cols-2 md:items-start">
      <Field>
        <FieldLabel htmlFor={buildProofFieldId(entry.id, "title")}>
          Title
        </FieldLabel>
        <ProfileInput
          id={buildProofFieldId(entry.id, "title")}
          placeholder="Example: Led cross-functional redesign"
          {...register(`proofBank.${index}.title`)}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={buildProofFieldId(entry.id, "hero-metric")}>
          Hero metric
        </FieldLabel>
        <ProfileInput
          id={buildProofFieldId(entry.id, "hero-metric")}
          placeholder="Example: Increased activation by 18%"
          {...register(`proofBank.${index}.heroMetric`)}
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
        <FieldLabel htmlFor={buildProofFieldId(entry.id, "claim")}>
          Claim
        </FieldLabel>
        <ProfileTextarea
          id={buildProofFieldId(entry.id, "claim")}
          className="min-h-(--textarea-compact) max-h-(--textarea-compact)"
          rows={4}
          {...register(`proofBank.${index}.claim`)}
        />
      </Field>
      <Field className="md:col-span-2">
        <FieldLabel htmlFor={buildProofFieldId(entry.id, "supporting-context")}>
          Supporting context
        </FieldLabel>
        <ProfileTextarea
          id={buildProofFieldId(entry.id, "supporting-context")}
          className="min-h-(--textarea-compact) max-h-(--textarea-compact)"
          rows={4}
          {...register(`proofBank.${index}.supportingContext`)}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={buildProofFieldId(entry.id, "role-families")}>
          Relevant role families
        </FieldLabel>
        <ProfileTextarea
          id={buildProofFieldId(entry.id, "role-families")}
          className="min-h-(--textarea-compact) max-h-(--textarea-compact)"
          placeholder="Comma-separated role families, e.g. frontend, fullstack"
          rows={4}
          {...register(`proofBank.${index}.roleFamilies`)}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={buildProofFieldId(entry.id, "project-ids")}>
          Related project IDs
        </FieldLabel>
        <ProfileTextarea
          id={buildProofFieldId(entry.id, "project-ids")}
          className="min-h-(--textarea-compact) max-h-(--textarea-compact)"
          placeholder="Copy project IDs from the cards above, one per line"
          rows={4}
          {...register(`proofBank.${index}.projectIds`)}
        />
      </Field>
      <Field className="md:col-span-2">
        <FieldLabel htmlFor={buildProofFieldId(entry.id, "link-ids")}>
          Related public link IDs
        </FieldLabel>
        <ProfileTextarea
          id={buildProofFieldId(entry.id, "link-ids")}
          className="min-h-(--textarea-compact) max-h-(--textarea-compact)"
          placeholder="Copy link IDs from the cards above, one per line"
          rows={4}
          {...register(`proofBank.${index}.linkIds`)}
        />
      </Field>
    </div>
  );
}
