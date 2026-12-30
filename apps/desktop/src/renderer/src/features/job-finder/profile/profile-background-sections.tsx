import type { ReactNode } from "react";
import type { UseFormReturn } from "react-hook-form";
import { cn } from "@renderer/lib/cn";
import { Button } from "@renderer/components/ui/button";
import { Field, FieldLabel } from "@renderer/components/ui/field";
import {
  formatProofBankExperienceOptions,
  type ProfileEditorValues,
  type ProofBankExperienceOption,
} from "./profile-editor";
import type { ProfileBackgroundArrays } from "./profile-field-array-types";
import { EmptyState } from "../shared/empty-state";
import {
  ProfileInput,
  ProfileTextarea,
  profileSelectTriggerClassName,
} from "../shared/profile-form-primitives";
import { ProfileRecordCard } from "./profile-record-card";
import { ProfileSectionHeader } from "../shared/profile-section-header";
import { Controller } from "react-hook-form";
import { candidateLinkKindValues } from "@nestor/contracts";
import { CheckboxField } from "../shared/checkbox-field";
import { FormSelect } from "../shared/form-select";
import { formatStatusLabel } from "../shared/job-finder-utils";
import { useProfileAppendedRecordOpenSignal } from "./use-profile-appended-record-open-signal";

export function joinProfileSummaryParts(
  parts: Array<string | null | undefined>,
) {
  return parts
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(" · ");
}

/**
 * A record card's subtitle: what the title does not already say. Parts that
 * repeat the title (`Portfolio | Portfolio`) or each other are dropped.
 */
export function joinRecordSubtitle(
  title: string | null | undefined,
  parts: Array<string | null | undefined>,
): string {
  const seen = new Set<string>();
  const normalizedTitle = title?.trim().toLowerCase();
  if (normalizedTitle) seen.add(normalizedTitle);
  const kept: string[] = [];
  for (const part of parts) {
    const trimmed = part?.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(trimmed);
  }
  return kept.join(" · ");
}

const LINK_KIND_LABEL: Record<(typeof candidateLinkKindValues)[number], string> =
  {
    portfolio: "Portfolio",
    linkedin: "LinkedIn",
    github: "GitHub",
    website: "Website",
    repository: "Repository",
    case_study: "Case study",
    other: "Other",
  };

/** A link type in the casing people know it by (`LinkedIn`, not `Linkedin`). */
export function formatLinkKindLabel(kind: string | null | undefined): string {
  if (!kind) return "";
  return (
    LINK_KIND_LABEL[kind as keyof typeof LINK_KIND_LABEL] ??
    formatStatusLabel(kind)
  );
}

/** A URL as people read it: host and path, no scheme, `www.` or end slash. */
export function formatDisplayUrl(url: string | null | undefined): string {
  const trimmed = url?.trim();
  if (!trimmed) return "";
  return trimmed
    .replace(/^[a-z][a-z0-9+.-]*:\/\//iu, "")
    .replace(/^www\./iu, "")
    .replace(/[?#].*$/u, "")
    .replace(/\/+$/u, "");
}

function SupportingDetailGroup(props: {
  children: ReactNode;
  count: number;
  first: boolean;
  id: string;
  title: string;
}) {
  return (
    <section
      aria-labelledby={props.id}
      className={cn(
        "grid gap-3",
        !props.first && "border-t border-(--surface-panel-border) pt-4",
      )}
    >
      <h3
        className="flex items-baseline gap-2 text-(length:--text-body) font-medium text-foreground"
        id={props.id}
      >
        {props.title}
        <span className="text-(length:--text-small) font-normal text-foreground-soft tabular-nums">
          {props.count}
        </span>
      </h3>
      {props.children}
    </section>
  );
}

export function ProfileBackgroundSupportingDetailSection(props: {
  backgroundArrays: ProfileBackgroundArrays;
  isProfileSetupPending: boolean;
  profileForm: UseFormReturn<ProfileEditorValues>;
}) {
  const { languageArray, linkArray, projectArray } = props.backgroundArrays;
  const { control, register, watch } = props.profileForm;
  const {
    forgetAppendedRecord,
    getAppendedRecordOpenSignal,
    markAppendedRecord,
  } = useProfileAppendedRecordOpenSignal();

  function buildProjectFieldId(recordId: string, field: string) {
    return `project-record-${recordId}-${field}`;
  }

  function buildLinkFieldId(recordId: string, field: string) {
    return `link-record-${recordId}-${field}`;
  }

  function buildLanguageFieldId(recordId: string, field: string) {
    return `language-record-${recordId}-${field}`;
  }

  function handleAddProject() {
    const recordId = `project_${crypto.randomUUID().slice(0, 8)}`;
    projectArray.append({
      id: recordId,
      name: "",
      projectType: "",
      summary: "",
      role: "",
      skills: "",
      outcome: "",
      projectUrl: "",
      repositoryUrl: "",
      caseStudyUrl: "",
    });
    markAppendedRecord(recordId);
  }

  function handleAddLink() {
    const recordId = `link_${crypto.randomUUID().slice(0, 8)}`;
    linkArray.append({
      id: recordId,
      label: "",
      url: "",
      kind: "",
    });
    markAppendedRecord(recordId);
  }

  function handleAddLanguage() {
    const recordId = `language_${crypto.randomUUID().slice(0, 8)}`;
    languageArray.append({
      id: recordId,
      language: "",
      proficiency: "",
      interviewPreference: false,
      notes: "",
    });
    markAppendedRecord(recordId);
  }

  function handleRemoveProject(index: number) {
    forgetAppendedRecord(projectArray.fields[index]?.id ?? "");
    projectArray.remove(index);
  }

  function handleRemoveLink(index: number) {
    forgetAppendedRecord(linkArray.fields[index]?.id ?? "");
    linkArray.remove(index);
  }

  function handleRemoveLanguage(index: number) {
    forgetAppendedRecord(languageArray.fields[index]?.id ?? "");
    languageArray.remove(index);
  }

  return (
    <section
      className="grid content-start gap-(--gap-card)"
      id="profile-projects"
    >
      <ProfileSectionHeader
        eyebrow="Supporting detail"
        headingId="profile-projects-heading"
        title="Projects, links, and languages"
        description="Use these records to add proof, public links, and language details without turning the page into one long form."
        action={
          <div className="flex flex-wrap items-stretch gap-2.5">
            <Button
              disabled={props.isProfileSetupPending}
              pending={props.isProfileSetupPending}
              onClick={handleAddProject}
              size="compact"
              type="button"
              variant="outline"
            >
              Add project
            </Button>
            <Button
              disabled={props.isProfileSetupPending}
              pending={props.isProfileSetupPending}
              onClick={handleAddLink}
              size="compact"
              type="button"
              variant="outline"
            >
              Add link
            </Button>
            <Button
              disabled={props.isProfileSetupPending}
              pending={props.isProfileSetupPending}
              onClick={handleAddLanguage}
              size="compact"
              type="button"
              variant="outline"
            >
              Add language
            </Button>
          </div>
        }
      />

      <div className="grid gap-4">
        {projectArray.fields.length > 0 ? (
          <SupportingDetailGroup
            count={projectArray.fields.length}
            first
            id="profile-background-projects-heading"
            title="Projects"
          >
            {projectArray.fields.map((entry, index) => (
              <ProfileRecordCard
                id={`project-record-${entry.id}`}
                key={entry.fieldKey}
                defaultOpen={index === 0}
                forceOpenSignal={getAppendedRecordOpenSignal(entry.id)}
                summary={joinRecordSubtitle(watch(`projects.${index}.name`), [
                  watch(`projects.${index}.projectType`),
                  watch(`projects.${index}.role`),
                  formatDisplayUrl(
                    watch(`projects.${index}.projectUrl`) ||
                      watch(`projects.${index}.repositoryUrl`),
                  ),
                ])}
                title={
                  watch(`projects.${index}.name`)?.trim() || `Project ${index + 1}`
                }
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <p className="text-(length:--text-field-label) font-medium text-foreground-muted">
                    Project details
                  </p>
                  <Button
                    className="text-foreground-soft hover:text-destructive"
                    disabled={props.isProfileSetupPending}
                    pending={props.isProfileSetupPending}
                    onClick={() => handleRemoveProject(index)}
                    size="compact"
                    type="button"
                    variant="ghost"
                  >
                    Remove
                  </Button>
                </div>
                <div className="grid gap-(--gap-content) md:grid-cols-2 md:items-start">
                  <Field>
                    <FieldLabel htmlFor={buildProjectFieldId(entry.id, "name")}>
                      Project name
                    </FieldLabel>
                    <ProfileInput
                      id={buildProjectFieldId(entry.id, "name")}
                      {...register(`projects.${index}.name`)}
                    />
                  </Field>
                  <Field>
                    <FieldLabel
                      htmlFor={buildProjectFieldId(entry.id, "project-type")}
                    >
                      Project type
                    </FieldLabel>
                    <ProfileInput
                      id={buildProjectFieldId(entry.id, "project-type")}
                      {...register(`projects.${index}.projectType`)}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor={buildProjectFieldId(entry.id, "role")}>
                      Role
                    </FieldLabel>
                    <ProfileInput
                      id={buildProjectFieldId(entry.id, "role")}
                      {...register(`projects.${index}.role`)}
                    />
                  </Field>
                  <Field>
                    <FieldLabel
                      htmlFor={buildProjectFieldId(entry.id, "project-url")}
                    >
                      Project URL
                    </FieldLabel>
                    <ProfileInput
                      id={buildProjectFieldId(entry.id, "project-url")}
                      {...register(`projects.${index}.projectUrl`)}
                    />
                  </Field>
                  <Field>
                    <FieldLabel
                      htmlFor={buildProjectFieldId(entry.id, "repository-url")}
                    >
                      Repository URL (optional)
                    </FieldLabel>
                    <ProfileInput
                      id={buildProjectFieldId(entry.id, "repository-url")}
                      {...register(`projects.${index}.repositoryUrl`)}
                    />
                  </Field>
                  <Field>
                    <FieldLabel
                      htmlFor={buildProjectFieldId(entry.id, "case-study-url")}
                    >
                      Case study URL (optional)
                    </FieldLabel>
                    <ProfileInput
                      id={buildProjectFieldId(entry.id, "case-study-url")}
                      {...register(`projects.${index}.caseStudyUrl`)}
                    />
                  </Field>
                  <Field className="md:col-span-2">
                    <FieldLabel htmlFor={buildProjectFieldId(entry.id, "skills")}>
                      Skills used
                    </FieldLabel>
                    <ProfileTextarea
                      id={buildProjectFieldId(entry.id, "skills")}
                      className="min-h-(--textarea-compact) max-h-(--textarea-compact)"
                      rows={4}
                      {...register(`projects.${index}.skills`)}
                    />
                  </Field>
                  <Field className="md:col-span-2">
                    <FieldLabel htmlFor={buildProjectFieldId(entry.id, "summary")}>
                      Summary
                    </FieldLabel>
                    <ProfileTextarea
                      id={buildProjectFieldId(entry.id, "summary")}
                      className="min-h-(--textarea-compact) max-h-(--textarea-compact)"
                      rows={4}
                      {...register(`projects.${index}.summary`)}
                    />
                  </Field>
                  <Field className="md:col-span-2">
                    <FieldLabel htmlFor={buildProjectFieldId(entry.id, "outcome")}>
                      Impact
                    </FieldLabel>
                    <ProfileTextarea
                      id={buildProjectFieldId(entry.id, "outcome")}
                      className="min-h-(--textarea-compact) max-h-(--textarea-compact)"
                      rows={4}
                      {...register(`projects.${index}.outcome`)}
                    />
                  </Field>
                </div>
              </ProfileRecordCard>
            ))}
          </SupportingDetailGroup>
        ) : null}

        {linkArray.fields.length > 0 ? (
          <SupportingDetailGroup
            count={linkArray.fields.length}
            first={projectArray.fields.length === 0}
            id="profile-background-links-heading"
            title="Links"
          >
            {linkArray.fields.map((entry, index) => (
              <ProfileRecordCard
                id={`link-record-${entry.id}`}
                key={entry.fieldKey}
                defaultOpen={index === 0 && projectArray.fields.length === 0}
                forceOpenSignal={getAppendedRecordOpenSignal(entry.id)}
                summary={joinRecordSubtitle(watch(`links.${index}.label`), [
                  formatLinkKindLabel(watch(`links.${index}.kind`)),
                  formatDisplayUrl(watch(`links.${index}.url`)),
                ])}
                title={
                  watch(`links.${index}.label`)?.trim() ||
                  formatLinkKindLabel(watch(`links.${index}.kind`)) ||
                  `Link ${index + 1}`
                }
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <p className="text-(length:--text-field-label) font-medium text-foreground-muted">
                    Link details
                  </p>
                  <Button
                    className="text-foreground-soft hover:text-destructive"
                    disabled={props.isProfileSetupPending}
                    pending={props.isProfileSetupPending}
                    onClick={() => handleRemoveLink(index)}
                    size="compact"
                    type="button"
                    variant="ghost"
                  >
                    Remove
                  </Button>
                </div>
                <div className="grid gap-(--gap-content) md:grid-cols-2 md:items-start">
                  <Field>
                    <FieldLabel htmlFor={buildLinkFieldId(entry.id, "label")}>
                      Label
                    </FieldLabel>
                    <ProfileInput
                      id={buildLinkFieldId(entry.id, "label")}
                      {...register(`links.${index}.label`)}
                    />
                  </Field>
                  <Controller
                    control={control}
                    name={`links.${index}.kind`}
                    render={({ field }) => (
                      <Field>
                        <FieldLabel htmlFor={buildLinkFieldId(entry.id, "kind")}>
                          Type
                        </FieldLabel>
                        <FormSelect
                          onValueChange={field.onChange}
                          options={[
                            { label: "Select type", value: "" },
                            ...candidateLinkKindValues.map((kind) => ({
                              label: formatLinkKindLabel(kind),
                              value: kind,
                            })),
                          ]}
                          placeholder="Select type"
                          triggerClassName={profileSelectTriggerClassName}
                          triggerId={buildLinkFieldId(entry.id, "kind")}
                          value={field.value}
                        />
                      </Field>
                    )}
                  />
                  <Field className="md:col-span-2">
                    <FieldLabel htmlFor={buildLinkFieldId(entry.id, "url")}>
                      URL
                    </FieldLabel>
                    <ProfileInput
                      id={buildLinkFieldId(entry.id, "url")}
                      {...register(`links.${index}.url`)}
                    />
                  </Field>
                </div>
              </ProfileRecordCard>
            ))}
          </SupportingDetailGroup>
        ) : null}

        {languageArray.fields.length > 0 ? (
          <SupportingDetailGroup
            count={languageArray.fields.length}
            first={
              projectArray.fields.length === 0 && linkArray.fields.length === 0
            }
            id="profile-background-languages-heading"
            title="Languages"
          >
            {languageArray.fields.map((entry, index) => (
              <ProfileRecordCard
                id={`language-record-${entry.id}`}
                key={entry.fieldKey}
                defaultOpen={
                  index === 0 &&
                  projectArray.fields.length === 0 &&
                  linkArray.fields.length === 0
                }
                forceOpenSignal={getAppendedRecordOpenSignal(entry.id)}
                summary={joinRecordSubtitle(watch(`languages.${index}.language`), [
                  watch(`languages.${index}.proficiency`),
                ])}
                title={
                  watch(`languages.${index}.language`)?.trim() ||
                  `Language ${index + 1}`
                }
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <p className="text-(length:--text-field-label) font-medium text-foreground-muted">
                    Language details
                  </p>
                  <Button
                    className="text-foreground-soft hover:text-destructive"
                    disabled={props.isProfileSetupPending}
                    pending={props.isProfileSetupPending}
                    onClick={() => handleRemoveLanguage(index)}
                    size="compact"
                    type="button"
                    variant="ghost"
                  >
                    Remove
                  </Button>
                </div>
                <div className="grid gap-(--gap-content) md:grid-cols-2 md:items-start">
                  <Field>
                    <FieldLabel
                      htmlFor={buildLanguageFieldId(entry.id, "language")}
                    >
                      Language
                    </FieldLabel>
                    <ProfileInput
                      id={buildLanguageFieldId(entry.id, "language")}
                      {...register(`languages.${index}.language`)}
                    />
                  </Field>
                  <Field>
                    <FieldLabel
                      htmlFor={buildLanguageFieldId(entry.id, "proficiency")}
                    >
                      Proficiency
                    </FieldLabel>
                    <ProfileInput
                      id={buildLanguageFieldId(entry.id, "proficiency")}
                      {...register(`languages.${index}.proficiency`)}
                    />
                  </Field>
                  <Controller
                    control={control}
                    name={`languages.${index}.interviewPreference`}
                    render={({ field }) => (
                      <CheckboxField
                        checked={field.value}
                        inputId={buildLanguageFieldId(
                          entry.id,
                          "interview-preference",
                        )}
                        label="Can interview in this language"
                        onCheckedChange={field.onChange}
                      />
                    )}
                  />
                  <Field className="md:col-span-2">
                    <FieldLabel htmlFor={buildLanguageFieldId(entry.id, "notes")}>
                      Context (optional)
                    </FieldLabel>
                    <ProfileTextarea
                      id={buildLanguageFieldId(entry.id, "notes")}
                      className="min-h-(--textarea-compact) max-h-(--textarea-compact)"
                      rows={4}
                      {...register(`languages.${index}.notes`)}
                    />
                  </Field>
                </div>
              </ProfileRecordCard>
            ))}
          </SupportingDetailGroup>
        ) : null}

        {projectArray.fields.length === 0 &&
        linkArray.fields.length === 0 &&
        languageArray.fields.length === 0 ? (
          <EmptyState
            description="Add projects, links, and languages here when they help support applications."
            title="Nothing added here yet"
          />
        ) : null}
      </div>
    </section>
  );
}

export type { ProofBankExperienceOption };

export type ProofBankProjectOption = {
  value: string;
  label: string;
};

export function deriveExperienceOptionsFromForm(
  experiences: ProfileEditorValues["records"]["experiences"] | undefined,
): ProofBankExperienceOption[] {
  return formatProofBankExperienceOptions(
    (experiences ?? []).filter((exp) => !exp.sourceCandidateId),
  );
}

export function deriveProjectOptionsFromForm(
  projects: ProfileEditorValues["projects"] | undefined,
): ProofBankProjectOption[] {
  return (projects ?? []).map((project) => ({
    value: project.id,
    label: project.name.trim() || project.id,
  }));
}

function parseProofProjectIds(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(/[\n,]+/u)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export function describeActiveProofProvenance(input: {
  experienceId: string | undefined;
  employerName: string | undefined;
  roleTitle: string | undefined;
  projectIds?: string | undefined;
  experienceOptions: readonly ProofBankExperienceOption[];
  projectOptions?: readonly ProofBankProjectOption[];
}): { summary: string | null; detail: string } {
  const experienceId = input.experienceId?.trim() ?? "";
  const employerName = input.employerName?.trim() ?? "";
  const roleTitle = input.roleTitle?.trim() ?? "";
  const parsedProjectIds = parseProofProjectIds(input.projectIds);
  const projectById = new Map(
    (input.projectOptions ?? []).map((project) => [project.value, project]),
  );
  const matchedProjectNames = parsedProjectIds
    .map((id) => projectById.get(id)?.label)
    .filter((label): label is string => Boolean(label));
  const projectSuffix =
    matchedProjectNames.length > 0
      ? ` (${matchedProjectNames.length === 1 ? "Project" : "Projects"}: ${matchedProjectNames.join(", ")})`
      : "";

  if (experienceId) {
    const matched = input.experienceOptions.find(
      (option) => option.value === experienceId,
    );
    if (matched) {
      return {
        summary: `${matched.label}${projectSuffix}`,
        detail: `Active attribution: ${matched.label}${projectSuffix} (linked work experience overrides manual employer/role until set to None).`,
      };
    }
    const fallbackManual = [employerName, roleTitle]
      .filter(Boolean)
      .join(" — ");
    return {
      summary:
        fallbackManual ||
        (matchedProjectNames.length > 0
          ? `${matchedProjectNames.length === 1 ? "Project" : "Projects"}: ${matchedProjectNames.join(", ")}`
          : `Missing/draft link (${experienceId})`),
      detail: `Linked work experience (${experienceId}) is missing or still a draft. Choose a saved role or "None / independent or unattributed" to clear it.`,
    };
  }
  if (employerName) {
    const manual = [employerName, roleTitle].filter(Boolean).join(" — ");
    return {
      summary: `${manual}${projectSuffix}`,
      detail: `Active attribution: ${manual}${projectSuffix}.`,
    };
  }
  if (parsedProjectIds.length > 0) {
    if (matchedProjectNames.length > 0) {
      const base = `${matchedProjectNames.length === 1 ? "Project" : "Projects"}: ${matchedProjectNames.join(", ")}`;
      const withRole = roleTitle ? `${base} — ${roleTitle}` : base;
      return {
        summary: withRole,
        detail: `Active attribution: ${withRole}.`,
      };
    }
    return {
      summary: `Missing project link (${parsedProjectIds.join(", ")})`,
      detail: `Linked project (${parsedProjectIds.join(", ")}) is missing. Update Related project IDs or link a saved work experience.`,
    };
  }
  if (roleTitle) {
    return {
      summary: `${roleTitle} (no employer named)`,
      detail: `Active attribution: ${roleTitle} (no employer named).`,
    };
  }
  return {
    summary: null,
    detail:
      "Active attribution: No explicit link saved (matches a saved role or project only if uniquely grounded in its achievements; otherwise shown as unattributed).",
  };
}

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

export function ProfileBackgroundProofBankSection(props: {
  backgroundArrays: ProfileBackgroundArrays;
  experienceOptions?: readonly ProofBankExperienceOption[];
  projectOptions?: readonly ProofBankProjectOption[];
  isProfileSetupPending: boolean;
  profileForm: UseFormReturn<ProfileEditorValues>;
}) {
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
            variant="outline"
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
              <div className="flex flex-wrap items-start justify-between gap-3">
                <p className="text-(length:--text-field-label) font-medium text-foreground-muted">
                  Proof details
                </p>
                <Button
                  className="text-foreground-soft hover:text-destructive"
                  disabled={props.isProfileSetupPending}
                  pending={props.isProfileSetupPending}
                  onClick={() => handleRemoveProof(index)}
                  size="compact"
                  type="button"
                  variant="ghost"
                >
                  Remove
                </Button>
              </div>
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
                  <FieldLabel
                    htmlFor={buildProofFieldId(entry.id, "hero-metric")}
                  >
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
                  <FieldLabel
                    htmlFor={buildProofFieldId(entry.id, "supporting-context")}
                  >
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
                  <FieldLabel
                    htmlFor={buildProofFieldId(entry.id, "role-families")}
                  >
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
                  <FieldLabel
                    htmlFor={buildProofFieldId(entry.id, "project-ids")}
                  >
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
