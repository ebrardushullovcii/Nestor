import type {
  UseFormSetValue,
  UseFormWatch,
  UseFormRegister,
} from "react-hook-form";
import { ProfileHoursField } from "./profile-hours-field";
import { PROFILE_SUGGESTION_FIELD_IDS } from "../resume/suggestions/profile-import-suggestion-navigation";
import type { SearchPreferencesEditorValues } from "../editing/profile-editor";
import { joinListInput, parseListInput } from "../../shared/job-finder-utils";
import {
  ProfileInput,
  profileSelectTriggerClassName,
} from "../../shared/fields/profile-form-primitives";
import {
  parseProfileLocationDraft,
  ProfileListEditor,
} from "../background/records/profile-list-editor";

export function ProfileTargetRoleFields({
  setValue,
  listFieldOptions,
  watch,
  register,
}: {
  setValue: UseFormSetValue<SearchPreferencesEditorValues>;
  listFieldOptions: {
    readonly shouldDirty: true;
    readonly shouldTouch: true;
    readonly shouldValidate: true;
  };
  watch: UseFormWatch<SearchPreferencesEditorValues>;
  register: UseFormRegister<SearchPreferencesEditorValues>;
}) {
  return (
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
            setValue("seniorityLevels", joinListInput(values), listFieldOptions)
          }
          placeholder="Add a seniority level"
          values={parseListInput(watch("seniorityLevels"))}
        />
        <ProfileHoursField
          onChange={(values) =>
            setValue("employmentTypes", joinListInput(values), listFieldOptions)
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
            Leave blank if flexible. Job assessments explain conflicts with your
            shifts or hours.
          </p>
        </div>
      </div>
    </article>
  );
}
