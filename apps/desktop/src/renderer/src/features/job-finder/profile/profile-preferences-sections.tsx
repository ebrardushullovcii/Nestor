import { ProfileHoursField } from "./profile-hours-field";
import { PROFILE_SUGGESTION_FIELD_IDS } from "./profile-import-suggestion-navigation";
import { workModeValues } from "@nestor/contracts";
import type { UseFormReturn } from "react-hook-form";
import { Controller } from "react-hook-form";
import { CheckboxField } from "../shared/checkbox-field";
import type { SearchPreferencesEditorValues } from "./profile-editor";
import {
  formatStatusLabel,
  joinListInput,
  parseListInput,
} from "../shared/job-finder-utils";
import {
  ProfileInput,
  profileSelectTriggerClassName,
} from "../shared/profile-form-primitives";
import {
  parseProfileLocationDraft,
  ProfileListEditor,
} from "./profile-list-editor";
import { PROFILE_WORK_CONSTRAINT_COPY } from "./profile-work-constraints-copy";
import { ProfileSectionHeader } from "../shared/profile-section-header";
import { ProfilePayFields } from "./profile-pay-fields";

export function ProfilePreferencesTargetingSection(props: {
  preferencesForm: UseFormReturn<SearchPreferencesEditorValues>;
}) {
  const { control, register, setValue, watch } = props.preferencesForm;
  const listFieldOptions = {
    shouldDirty: true,
    shouldTouch: true,
    shouldValidate: true,
  } as const;

  return (
    <section className="grid content-start gap-(--gap-card)">
      <ProfileSectionHeader
        eyebrow="Job targets"
        title="Job preferences"
        description="Use this section to specify the roles, locations, and companies to focus on."
      />

      <article
        className="grid gap-4 border-t border-(--surface-panel-border) pt-5 first:border-t-0 first:pt-0"
        id="profile-target-roles"
      >
        <h3
          className="scroll-mt-4 text-base font-semibold text-(--text-headline) outline-none"
          id="profile-target-roles-heading"
          tabIndex={-1}
        >
          Target roles
        </h3>
        <div className="grid gap-(--gap-content) md:grid-cols-2 md:items-start">
          <ProfileListEditor
            inputId="profile-setup-field-search-preferences-target-roles"
            label="Target roles"
            draftParser={parseProfileLocationDraft}
            onChange={(values) =>
              setValue("targetRoles", joinListInput(values), listFieldOptions)
            }
            placeholder="Add a target role"
            values={parseListInput(watch("targetRoles"))}
          />
          <ProfileListEditor
            inputId={PROFILE_SUGGESTION_FIELD_IDS.jobFamilies}
            label="Related role areas"
            onChange={(values) =>
              setValue("jobFamilies", joinListInput(values), listFieldOptions)
            }
            placeholder="Add a related role area"
            values={parseListInput(watch("jobFamilies"))}
          />
          <ProfileListEditor
            inputId={PROFILE_SUGGESTION_FIELD_IDS.seniorityLevels}
            label="Seniority levels"
            onChange={(values) =>
              setValue(
                "seniorityLevels",
                joinListInput(values),
                listFieldOptions,
              )
            }
            placeholder="Add a seniority level"
            values={parseListInput(watch("seniorityLevels"))}
          />
          <ProfileHoursField
            onChange={(values) =>
              setValue(
                "employmentTypes",
                joinListInput(values),
                listFieldOptions,
              )
            }
            values={parseListInput(watch("employmentTypes"))}
          />
          <label className="grid gap-1 text-sm">
            Shifts
            <select
              className={profileSelectTriggerClassName}
              {...register("shiftPreference")}
            >
              <option value="any">Any shift</option>
              <option value="day">Day shifts only</option>
              <option value="night">Night shifts only</option>
            </select>
          </label>
          <div className="grid gap-2">
            <p className="text-sm font-medium">Hours per week</p>
            <div className="grid grid-cols-2 gap-3">
              <label className="grid gap-1 text-sm">
                Minimum weekly hours
                <ProfileInput
                  type="number"
                  min={0}
                  max={168}
                  step="any"
                  {...register("minimumWeeklyHours")}
                />
              </label>
              <label className="grid gap-1 text-sm">
                Maximum weekly hours
                <ProfileInput
                  type="number"
                  min={0}
                  max={168}
                  step="any"
                  {...register("maximumWeeklyHours")}
                />
              </label>
            </div>
            <p className="text-xs text-foreground-muted">
              Leave blank if flexible. Job assessments explain conflicts with
              your shifts or hours.
            </p>
          </div>
        </div>
      </article>

      <article className="grid gap-4 border-t border-(--surface-panel-border) pt-5 first:border-t-0 first:pt-0">
        <h3 className="font-semibold text-(--text-headline)">
          Location preferences
        </h3>
        <div className="grid gap-(--gap-content) md:grid-cols-2 md:items-start">
          <ProfileListEditor
            draftParser={parseProfileLocationDraft}
            inputId="profile-setup-field-search-preferences-locations"
            label="Preferred locations"
            onChange={(values) =>
              setValue("locations", joinListInput(values), listFieldOptions)
            }
            placeholder="Add a preferred location"
            values={parseListInput(watch("locations"))}
          />
          <ProfileListEditor
            draftParser={parseProfileLocationDraft}
            label="Excluded locations"
            onChange={(values) =>
              setValue(
                "excludedLocations",
                joinListInput(values),
                listFieldOptions,
              )
            }
            placeholder="Add an excluded location"
            values={parseListInput(watch("excludedLocations"))}
          />
        </div>
      </article>

      <article className="grid gap-4 border-t border-(--surface-panel-border) pt-5 first:border-t-0 first:pt-0">
        <h3 className="font-semibold text-(--text-headline)">
          Company preferences
        </h3>
        <div className="grid gap-(--gap-content) md:grid-cols-2 md:items-start">
          <ProfileListEditor
            label="Industries"
            onChange={(values) =>
              setValue(
                "targetIndustries",
                joinListInput(values),
                listFieldOptions,
              )
            }
            placeholder="Add an industry"
            values={parseListInput(watch("targetIndustries"))}
          />
          <ProfileListEditor
            label="Company stages or sizes"
            onChange={(values) =>
              setValue(
                "targetCompanyStages",
                joinListInput(values),
                listFieldOptions,
              )
            }
            placeholder="Add a company stage or size"
            values={parseListInput(watch("targetCompanyStages"))}
          />
          <ProfileListEditor
            label="Preferred companies"
            onChange={(values) =>
              setValue(
                "companyWhitelist",
                joinListInput(values),
                listFieldOptions,
              )
            }
            placeholder="Add a preferred company"
            values={parseListInput(watch("companyWhitelist"))}
          />
          <ProfileListEditor
            label="Companies to exclude"
            onChange={(values) =>
              setValue(
                "companyBlacklist",
                joinListInput(values),
                listFieldOptions,
              )
            }
            placeholder="Add a company to exclude"
            values={parseListInput(watch("companyBlacklist"))}
          />
        </div>
      </article>

      <article
        className="grid gap-4 border-t border-(--surface-panel-border) pt-5 first:border-t-0 first:pt-0 scroll-mt-4 sm:scroll-mt-[4rem] xl:scroll-mt-4"
        id="profile-work-modes"
      >
        <div className="grid gap-1">
          <h3
            className="scroll-mt-4 text-base font-semibold text-(--text-headline) outline-none sm:scroll-mt-[4rem] xl:scroll-mt-4"
            id="profile-work-modes-heading"
            tabIndex={-1}
          >
            Where you work and pay
          </h3>
          <p className="text-sm leading-relaxed text-foreground-muted">
            These values guide job matching. When Settings lets Job Finder
            answer pay questions, application forms get your expected pay from
            this range, in the form&apos;s own currency, period and tax basis.
          </p>
        </div>
        <div className="grid gap-(--gap-content) md:grid-cols-2 md:items-start">
          <fieldset
            aria-describedby="profile-work-modes-description"
            className="grid gap-(--gap-field) md:col-span-2"
            id="profile-setup-field-search-preferences-work-modes"
          >
            <legend className="text-(length:--text-field-label) font-medium tracking-(--tracking-label) text-muted-foreground">
              {PROFILE_WORK_CONSTRAINT_COPY.workModes.label}
            </legend>
            <p
              className="text-sm leading-6 text-foreground-soft"
              id="profile-work-modes-description"
            >
              {PROFILE_WORK_CONSTRAINT_COPY.workModes.description}
            </p>
            <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
              {workModeValues.map((workMode) => (
                <Controller
                  key={workMode}
                  control={control}
                  name="workModes"
                  render={({ field }) => {
                    const selectedWorkModes = field.value ?? [];
                    return (
                      <CheckboxField
                        checked={selectedWorkModes.includes(workMode)}
                        label={formatStatusLabel(workMode)}
                        onCheckedChange={(checked) =>
                          field.onChange(
                            checked
                              ? [...selectedWorkModes, workMode]
                              : selectedWorkModes.filter(
                                  (value) => value !== workMode,
                                ),
                          )
                        }
                      />
                    );
                  }}
                />
              ))}
            </div>
          </fieldset>

          {/* The resume approach (original, light, tailored, aggressive) and
              how broadly a search collects live under Settings, AI behavior,
              with every other choice about how the AI works. */}
          <ProfilePayFields preferencesForm={props.preferencesForm} />
        </div>
      </article>
    </section>
  );
}
