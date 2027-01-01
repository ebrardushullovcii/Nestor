import type { UseFormSetValue, UseFormWatch } from "react-hook-form";
import type { ProfileEditorValues } from "../editing/profile-editor";
import { joinListInput, parseListInput } from "../../shared/job-finder-utils";
import { ProfileOptionalSection } from "../background/profile-optional-section";
import { ProfileListEditor } from "../background/records/profile-list-editor";
import { PROFILE_SUGGESTION_FIELD_IDS } from "../resume/suggestions/profile-import-suggestion-navigation";
import { ProfileSectionHeader } from "../../shared/profile-section-header";
import { PROFILE_LATER_SECTION_CLASS } from "../editing/fields/profile-core-field-id";

export function ProfileNarrativeFields({
  setValue,
  listFieldOptions,
  watch,
}: {
  setValue: UseFormSetValue<ProfileEditorValues>;
  listFieldOptions: {
    readonly shouldDirty: true;
    readonly shouldTouch: true;
    readonly shouldValidate: true;
  };
  watch: UseFormWatch<ProfileEditorValues>;
}) {
  return (
    <section className={PROFILE_LATER_SECTION_CLASS}>
      {/* One heading and one hint: the section title, then the field's own
            label. A second "Main skills" title and a second explanation
            repeated the same sentence three times over. */}
      <ProfileSectionHeader
        title="Skills"
        description="Main skills is the one list resumes and application forms read. The optional groupings below only change wording order."
      />

      <article className="grid gap-4">
        <ProfileListEditor
          inputId={PROFILE_SUGGESTION_FIELD_IDS.skills}
          label="Main skills"
          onChange={(values) =>
            setValue("profileSkills", joinListInput(values), listFieldOptions)
          }
          placeholder="Add a skill"
          values={parseListInput(watch("profileSkills"))}
        />
      </article>

      <ProfileOptionalSection
        description="Ways to group the same skills. Nothing here adds a skill to your resume on its own; Main skills above stays the source of truth."
        title="Optional skill groupings"
      >
        <div className="grid gap-(--gap-content) md:grid-cols-2">
          <ProfileListEditor
            label="Skills to emphasize for target roles"
            onChange={(values) =>
              setValue(
                "skillGroups.highlightedSkills",
                joinListInput(values),
                listFieldOptions,
              )
            }
            placeholder="Add a highlighted skill"
            values={parseListInput(watch("skillGroups.highlightedSkills"))}
          />
          <ProfileListEditor
            label="Core strengths"
            onChange={(values) =>
              setValue(
                "skillGroups.coreSkills",
                joinListInput(values),
                listFieldOptions,
              )
            }
            placeholder="Add a core strength"
            values={parseListInput(watch("skillGroups.coreSkills"))}
          />
          <ProfileListEditor
            label="Tools and platforms"
            onChange={(values) =>
              setValue(
                "skillGroups.tools",
                joinListInput(values),
                listFieldOptions,
              )
            }
            placeholder="Add a tool"
            values={parseListInput(watch("skillGroups.tools"))}
          />
          <ProfileListEditor
            label="Languages and frameworks"
            onChange={(values) =>
              setValue(
                "skillGroups.languagesAndFrameworks",
                joinListInput(values),
                listFieldOptions,
              )
            }
            placeholder="Add a language or framework"
            values={parseListInput(watch("skillGroups.languagesAndFrameworks"))}
          />
          <ProfileListEditor
            label="Soft skills"
            onChange={(values) =>
              setValue(
                "skillGroups.softSkills",
                joinListInput(values),
                listFieldOptions,
              )
            }
            placeholder="Add a soft skill"
            values={parseListInput(watch("skillGroups.softSkills"))}
          />
        </div>
      </ProfileOptionalSection>
    </section>
  );
}
