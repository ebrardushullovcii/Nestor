import type { Control } from "react-hook-form";
import { workModeValues } from "@nestor/contracts";
import type { UseFormReturn } from "react-hook-form";
import { Controller } from "react-hook-form";
import { CheckboxField } from "../../shared/fields/checkbox-field";
import type { SearchPreferencesEditorValues } from "../editing/profile-editor";
import { formatStatusLabel } from "../../shared/job-finder-utils";
import { PROFILE_WORK_CONSTRAINT_COPY } from "./profile-work-constraints-copy";
import { ProfilePayFields } from "./profile-pay-fields";

export function ProfileTargetHoursFields({
  control,
  props,
}: {
  control: Control<SearchPreferencesEditorValues>;
  props: { preferencesForm: UseFormReturn<SearchPreferencesEditorValues> };
}) {
  return (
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
          These values guide job matching. When Settings lets Job Finder answer
          pay questions, application forms get your expected pay from this
          range, in the form&apos;s own currency, period and tax basis.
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
  );
}
