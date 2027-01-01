import { ProfileHoursField } from "../../profile/preferences/profile-hours-field";

import { workModeValues } from "@nestor/contracts";

import type { UseFormReturn } from "react-hook-form";
import { Controller } from "react-hook-form";

import { CheckboxField } from "../../shared/fields/checkbox-field";

import {
  formatStatusLabel,
  joinListInput,
  parseListInput,
} from "../../shared/job-finder-utils";

import type {
  ProfileEditorValues,
  SearchPreferencesEditorValues,
} from "../../profile/editing/profile-editor";

import {
  parseProfileLocationDraft,
  ProfileListEditor,
} from "../../profile/background/records/profile-list-editor";
import { PROFILE_WORK_CONSTRAINT_COPY } from "../../profile/preferences/profile-work-constraints-copy";

import { SetupBlockHeading } from "./setup-target-block";
export function SetupSearchTargetFields(props: {
  preferencesForm: UseFormReturn<SearchPreferencesEditorValues>;
  profileForm: UseFormReturn<ProfileEditorValues>;
}) {
  const targetRolesId = "profile-setup-field-search-preferences-target-roles";
  const locationsId = "profile-setup-field-search-preferences-locations";
  const workModesGroupId = "profile-setup-field-search-preferences-work-modes";
  const workModesGuidanceId = `${workModesGroupId}-guidance`;
  const listFieldOptions = {
    shouldDirty: true,
    shouldTouch: true,
    shouldValidate: true,
  } as const;
  const workModes = props.preferencesForm.watch("workModes") ?? [];

  return (
    <section
      aria-labelledby="profile-setup-look-for-heading"
      className="grid gap-4"
      data-profile-setup-block="look-for"
    >
      <SetupBlockHeading
        help="Suggestions come from your resume. Change anything that is off."
        id="profile-setup-look-for-heading"
        title="What to look for"
      />
      <ProfileListEditor
        inputId={targetRolesId}
        label="Target roles"
        draftParser={parseProfileLocationDraft}
        onChange={(values) =>
          props.preferencesForm.setValue(
            "targetRoles",
            joinListInput(values),
            listFieldOptions,
          )
        }
        placeholder="Add a target role"
        values={parseListInput(props.preferencesForm.watch("targetRoles"))}
      />
      <div className="grid gap-(--gap-content) md:grid-cols-2">
        <ProfileListEditor
          label="Related role areas"
          onChange={(values) =>
            props.preferencesForm.setValue(
              "jobFamilies",
              joinListInput(values),
              listFieldOptions,
            )
          }
          placeholder="e.g. Teaching Assistant"
          values={parseListInput(props.preferencesForm.watch("jobFamilies"))}
        />
        <ProfileListEditor
          draftParser={parseProfileLocationDraft}
          inputId={locationsId}
          label="Preferred job locations"
          onChange={(values) =>
            props.preferencesForm.setValue(
              "locations",
              joinListInput(values),
              listFieldOptions,
            )
          }
          placeholder="Example: Hamburg; Remote"
          values={parseListInput(props.preferencesForm.watch("locations"))}
        />
      </div>
      <fieldset
        aria-describedby={workModesGuidanceId}
        className="grid gap-(--gap-field)"
        id={workModesGroupId}
      >
        <legend className="text-(length:--text-field-label) font-medium tracking-(--tracking-label) text-muted-foreground">
          {PROFILE_WORK_CONSTRAINT_COPY.workModes.label}
        </legend>
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {workModeValues.map((workMode) => (
            <Controller
              control={props.preferencesForm.control}
              key={workMode}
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
        {workModes.length === 0 ? (
          <p
            className="text-sm leading-6 text-(--warning-text)"
            id={workModesGuidanceId}
            role="status"
          >
            Choose at least one so searches know what to look for.
          </p>
        ) : workModes.includes("remote") &&
          props.profileForm.watch("eligibility.remoteEligible") === "" ? (
          <p
            className="text-sm leading-6 text-foreground-muted"
            id={workModesGuidanceId}
          >
            Remote is what you want; whether you may legally work remotely is
            asked under Where you can work.
          </p>
        ) : null}
      </fieldset>
      <ProfileHoursField
        values={parseListInput(props.preferencesForm.watch("employmentTypes"))}
        onChange={(values) =>
          props.preferencesForm.setValue(
            "employmentTypes",
            joinListInput(values),
            { shouldDirty: true, shouldTouch: true, shouldValidate: true },
          )
        }
      />
    </section>
  );
}
