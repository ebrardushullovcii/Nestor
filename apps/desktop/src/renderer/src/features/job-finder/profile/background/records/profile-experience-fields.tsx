import { Controller } from "react-hook-form";
import { workModeValues } from "@nestor/contracts";
import { Checkbox } from "@renderer/components/ui/checkbox";
import { Field, FieldLabel } from "@renderer/components/ui/field";
import { CheckboxField } from "../../../shared/fields/checkbox-field";
import { FormSelect } from "../../../shared/fields/form-select";
import {
  formatStatusLabel,
  joinListInput,
  parseListInput,
} from "../../../shared/job-finder-utils";
import {
  ProfileAutoGrowTextarea,
  ProfileInput,
  ProfileMonthInput,
  profileSelectTriggerClassName,
} from "../../../shared/fields/profile-form-primitives";
import { ProfileOptionalSection } from "../profile-optional-section";
import { ProfileListEditor } from "./profile-list-editor";

import type {
  ProfileExperienceForm,
  ExperienceEditorRow,
} from "./profile-experience-types";

function buildEmploymentTypeOptions(
  currentValue: string,
): Array<{ label: string; value: string }> {
  const options: Array<{ label: string; value: string }> = [
    { label: "Not set", value: "" },
    ...EMPLOYMENT_TYPE_VALUES.map((value) => ({ label: value, value })),
  ];
  const trimmed = currentValue.trim();

  if (
    trimmed.length > 0 &&
    !options.some(
      (option) => option.value.toLowerCase() === trimmed.toLowerCase(),
    )
  ) {
    options.push({ label: trimmed, value: trimmed });
  }

  return options;
}

export function ProfileExperienceFields({
  entry,
  register,
  index,
  control,
  currentRole,
  setValue,
  watch,
}: {
  entry: ExperienceEditorRow;
  register: ProfileExperienceForm["register"];
  index: number;
  control: ProfileExperienceForm["control"];
  currentRole: boolean;
  setValue: ProfileExperienceForm["setValue"];
  watch: ProfileExperienceForm["watch"];
}) {
  return (
    <div className="grid gap-(--gap-content) md:grid-cols-2">
      <Field>
        <FieldLabel htmlFor={buildExperienceFieldId(entry.id, "company-name")}>
          Company
        </FieldLabel>
        <ProfileInput
          id={buildExperienceFieldId(entry.id, "company-name")}
          {...register(`records.experiences.${index}.companyName`)}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={buildExperienceFieldId(entry.id, "company-url")}>
          Company URL (optional)
        </FieldLabel>
        <ProfileInput
          id={buildExperienceFieldId(entry.id, "company-url")}
          {...register(`records.experiences.${index}.companyUrl`)}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={buildExperienceFieldId(entry.id, "title")}>
          Title
        </FieldLabel>
        <ProfileInput
          id={buildExperienceFieldId(entry.id, "title")}
          {...register(`records.experiences.${index}.title`)}
        />
      </Field>
      <Controller
        control={control}
        name={`records.experiences.${index}.employmentType`}
        render={({ field }) => {
          const fieldId = buildExperienceFieldId(entry.id, "employment-type");
          const currentValue = field.value ?? "";
          return (
            <div className="grid min-w-0 content-start gap-(--gap-field)">
              <FieldLabel htmlFor={fieldId}>Employment type</FieldLabel>
              {/* A four-value list, not free text: the old
                              placeholder was a comma list that read like the
                              value should be all four at once. */}
              <FormSelect
                onValueChange={field.onChange}
                options={buildEmploymentTypeOptions(currentValue)}
                placeholder="Not set"
                triggerClassName={profileSelectTriggerClassName}
                triggerId={fieldId}
                value={currentValue}
              />
            </div>
          );
        }}
      />
      <ProfileExperienceTimingFields
        entry={entry}
        index={index}
        register={register}
        control={control}
        currentRole={currentRole}
      />
      <ProfileExperienceNarrativeFields
        entry={entry}
        index={index}
        register={register}
        watch={watch}
        setValue={setValue}
      />
    </div>
  );
}

function buildExperienceFieldId(recordId: string, field: string) {
  return `experience-record-${recordId}-${field}`;
}

function buildWorkModeFieldId(recordId: string, workMode: string) {
  return `experience-record-${recordId}-work-mode-${workMode}`;
}

function ProfileExperienceNarrativeFields({
  entry,
  index,
  register,
  watch,
  setValue,
}: {
  entry: ExperienceEditorRow;
  index: number;
  register: ProfileExperienceForm["register"];
  watch: ProfileExperienceForm["watch"];
  setValue: ProfileExperienceForm["setValue"];
}) {
  return (
    <>
      {" "}
      <div className="md:col-span-2">
        <ProfileOptionalSection
          title="Team, ownership and industries"
          description="Add scope when it helps explain this role."
        >
          <Field>
            <FieldLabel
              htmlFor={buildExperienceFieldId(
                entry.id,
                "people-management-scope",
              )}
            >
              Team scope (optional)
            </FieldLabel>
            <ProfileInput
              id={buildExperienceFieldId(entry.id, "people-management-scope")}
              {...register(
                `records.experiences.${index}.peopleManagementScope`,
              )}
            />
          </Field>
          <Field>
            <FieldLabel
              htmlFor={buildExperienceFieldId(entry.id, "ownership-scope")}
            >
              Ownership or budget scope (optional)
            </FieldLabel>
            <ProfileInput
              id={buildExperienceFieldId(entry.id, "ownership-scope")}
              {...register(`records.experiences.${index}.ownershipScope`)}
            />
          </Field>
          <Field className="md:col-span-2">
            <FieldLabel
              htmlFor={buildExperienceFieldId(entry.id, "domain-tags")}
            >
              Industries or domains
            </FieldLabel>
            <ProfileAutoGrowTextarea
              id={buildExperienceFieldId(entry.id, "domain-tags")}
              placeholder="Example: Healthcare, Payments"
              rows={2}
              {...register(`records.experiences.${index}.domainTags`)}
            />
          </Field>
        </ProfileOptionalSection>
      </div>
      <Field className="md:col-span-2">
        <FieldLabel htmlFor={buildExperienceFieldId(entry.id, "summary")}>
          Role overview
        </FieldLabel>
        <ProfileAutoGrowTextarea
          id={buildExperienceFieldId(entry.id, "summary")}
          placeholder="Optional. One or two lines about the role itself; achievements go below."
          rows={2}
          {...register(`records.experiences.${index}.summary`)}
        />
      </Field>
      <ProfileListEditor
        className="md:col-span-2"
        displayMode="rows"
        emptyMessage="No achievements added yet."
        label="Achievements"
        onChange={(values) =>
          setValue(
            `records.experiences.${index}.achievements`,
            joinListInput(values),
            { shouldDirty: true, shouldTouch: true },
          )
        }
        placeholder="Add one achievement"
        values={parseListInput(
          watch(`records.experiences.${index}.achievements`),
        )}
      />
      <ProfileListEditor
        className="md:col-span-2"
        emptyMessage="No skills added yet."
        label="Skills used"
        onChange={(values) =>
          setValue(
            `records.experiences.${index}.skills`,
            joinListInput(values),
            { shouldDirty: true, shouldTouch: true },
          )
        }
        placeholder="Add one skill"
        values={parseListInput(watch(`records.experiences.${index}.skills`))}
      />
    </>
  );
}

function ProfileExperienceTimingFields({
  entry,
  index,
  register,
  control,
  currentRole,
}: {
  entry: ExperienceEditorRow;
  index: number;
  register: ProfileExperienceForm["register"];
  control: ProfileExperienceForm["control"];
  currentRole: boolean;
}) {
  return (
    <>
      {" "}
      <Field>
        <FieldLabel htmlFor={buildExperienceFieldId(entry.id, "location")}>
          Location
        </FieldLabel>
        <ProfileInput
          id={buildExperienceFieldId(entry.id, "location")}
          placeholder="City or region shown on this role"
          {...register(`records.experiences.${index}.location`)}
        />
      </Field>
      <fieldset
        className="grid min-w-0 gap-(--gap-field)"
        id={buildExperienceFieldId(entry.id, "work-mode")}
      >
        {/* Same casing as the field labels beside it. */}
        <legend className="text-(length:--text-field-label) font-medium tracking-(--tracking-label) text-muted-foreground">
          Work mode at this job
        </legend>
        {/* A preference row, not a table header: the boxed
                        checkboxes drew a rule segment above every option. */}
        <div className="flex min-h-10 flex-wrap items-center gap-x-5 gap-y-2">
          {workModeValues.map((workMode) => (
            <Controller
              key={workMode}
              control={control}
              name={`records.experiences.${index}.workMode`}
              render={({ field }) => (
                <label
                  className="flex items-center gap-2 text-(length:--text-field) text-foreground-soft"
                  htmlFor={buildWorkModeFieldId(entry.id, workMode)}
                >
                  <Checkbox
                    checked={field.value.includes(workMode)}
                    id={buildWorkModeFieldId(entry.id, workMode)}
                    onCheckedChange={(checked) =>
                      field.onChange(
                        checked === true
                          ? [...field.value, workMode]
                          : field.value.filter((value) => value !== workMode),
                      )
                    }
                  />
                  <span>{formatStatusLabel(workMode)}</span>
                </label>
              )}
            />
          ))}
        </div>
      </fieldset>
      <Controller
        control={control}
        name={`records.experiences.${index}.isCurrent`}
        render={({ field }) => (
          <CheckboxField
            checked={field.value}
            className="md:col-span-2"
            inputId={buildExperienceFieldId(entry.id, "is-current")}
            label="Current role"
            onCheckedChange={field.onChange}
          />
        )}
      />
      <Field>
        <FieldLabel htmlFor={buildExperienceFieldId(entry.id, "start-date")}>
          Start date
        </FieldLabel>
        <ProfileMonthInput
          id={buildExperienceFieldId(entry.id, "start-date")}
          {...register(`records.experiences.${index}.startDate`)}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={buildExperienceFieldId(entry.id, "end-date")}>
          End date
        </FieldLabel>
        <ProfileMonthInput
          id={buildExperienceFieldId(entry.id, "end-date")}
          disabled={currentRole}
          {...register(`records.experiences.${index}.endDate`)}
        />
      </Field>
    </>
  );
}

/**
 * Employment type is a short fixed list. An unrecognised stored value (an
 * older import, or a value typed before this became a select) is preserved as
 * its own option instead of being silently dropped.
 */
const EMPLOYMENT_TYPE_VALUES = [
  "Full-time",
  "Part-time",
  "Contract",
  "Internship",
  "Temporary",
  "Freelance",
  "Self-employed",
] as const;
