import type { UseFormReturn } from "react-hook-form";
import type { SearchPreferencesEditorValues } from "../editing/profile-editor";
import { ProfileSectionHeader } from "../../shared/profile-section-header";
import { ProfileTargetRoleFields } from "./profile-target-role-fields";
import { ProfileTargetLocationFields } from "./profile-target-location-fields";
import { ProfileTargetCompanyFields } from "./profile-target-company-fields";
import { ProfileTargetHoursFields } from "./profile-target-hours-fields";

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

      <ProfileTargetRoleFields
        setValue={setValue}
        listFieldOptions={listFieldOptions}
        watch={watch}
        register={register}
      />

      <ProfileTargetLocationFields
        setValue={setValue}
        listFieldOptions={listFieldOptions}
        watch={watch}
      />

      <ProfileTargetCompanyFields
        setValue={setValue}
        listFieldOptions={listFieldOptions}
        watch={watch}
      />

      <ProfileTargetHoursFields control={control} props={props} />
    </section>
  );
}
