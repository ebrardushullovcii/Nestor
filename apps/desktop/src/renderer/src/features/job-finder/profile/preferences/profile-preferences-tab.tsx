import type { UseFormReturn } from "react-hook-form";
import { Link } from "react-router-dom";
import type {
  ProfileEditorValues,
  SearchPreferencesEditorValues,
} from "../editing/profile-editor";
import { JOB_FINDER_SETTINGS_RESUME_LEVEL_HREF } from "../../shared/navigation/job-finder-route-hrefs";
import { ProfilePreferencesEligibilitySection } from "./profile-preferences-eligibility-section";

import { ProfileSectionHeader } from "../../shared/profile-section-header";
import type { ProfileBackgroundArrays } from "../basics/profile-field-array-types";
import { ProfileTargetRoleFields } from "./profile-target-role-fields";
import { ProfileTargetLocationFields } from "./profile-target-location-fields";
import { ProfileTargetCompanyFields } from "./profile-target-company-fields";
import { ProfileTargetHoursFields } from "./profile-target-hours-fields";

interface ProfilePreferencesTabProps {
  busy: boolean;
  limitedPermissionArray: ProfileBackgroundArrays["limitedPermissionArray"];
  preferencesForm: UseFormReturn<SearchPreferencesEditorValues>;
  profileForm: UseFormReturn<ProfileEditorValues>;
}

export function ProfilePreferencesTab({
  busy,
  limitedPermissionArray,
  preferencesForm,
  profileForm,
}: ProfilePreferencesTabProps) {
  return (
    // One column no wider than the pane: an auto column grew to the
    // sections' own width at larger text, running the fields past the edge.
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <ProfilePreferencesEligibilitySection
        busy={busy}
        limitedPermissionArray={limitedPermissionArray}
        profileForm={profileForm}
      />
      <ProfilePreferencesTargetingSection preferencesForm={preferencesForm} />
      {/* The resume level moved to Settings › Resumes, beside the template
          and font: split across two screens, people could not find it. */}
      <section className="grid min-w-0 gap-2" data-profile-resume-level-link>
        <ProfileSectionHeader
          title="Resume level"
          description="The resume level, template and font are together in Settings, under Resumes."
        />
        <Link
          className="w-fit text-(length:--text-small) text-(--link) underline underline-offset-2 hover:text-(--link-hover)"
          to={JOB_FINDER_SETTINGS_RESUME_LEVEL_HREF}
        >
          Open resume settings
        </Link>
      </section>
    </div>
  );
}

function ProfilePreferencesTargetingSection(props: {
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
