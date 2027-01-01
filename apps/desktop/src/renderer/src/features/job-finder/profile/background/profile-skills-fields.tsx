import type {
  UseFormSetValue,
  UseFormWatch,
  UseFormRegister,
} from "react-hook-form";
import { Field, FieldLabel } from "@renderer/components/ui/field";
import type { ProfileEditorValues } from "../editing/profile-editor";
import { joinListInput, parseListInput } from "../../shared/job-finder-utils";
import { ProfileOptionalSection } from "./profile-optional-section";
import {
  ProfileFieldHint,
  ProfileTextarea,
} from "../../shared/fields/profile-form-primitives";
import { ProfileListEditor } from "./records/profile-list-editor";
import { ProfileSectionHeader } from "../../shared/profile-section-header";
import { buildProfileCoreFieldId } from "../editing/fields/profile-core-field-id";
import { PROFILE_LATER_SECTION_CLASS } from "../editing/fields/profile-core-field-id";

export function ProfileSkillsFields({
  setValue,
  listFieldOptions,
  watch,
  hasDifferingSummaryVariants,
  shortSummaryDiffers,
  shortSummaryHintId,
  register,
  professionalStoryDiffers,
  professionalStoryHintId,
  careerThemesId,
  nextChapterSummaryId,
  leadershipSummaryId,
  careerTransitionSummaryId,
}: {
  setValue: UseFormSetValue<ProfileEditorValues>;
  listFieldOptions: {
    readonly shouldDirty: true;
    readonly shouldTouch: true;
    readonly shouldValidate: true;
  };
  watch: UseFormWatch<ProfileEditorValues>;
  hasDifferingSummaryVariants: boolean;
  shortSummaryDiffers: boolean;
  shortSummaryHintId: string;
  register: UseFormRegister<ProfileEditorValues>;
  professionalStoryDiffers: boolean;
  professionalStoryHintId: string;
  careerThemesId: string;
  nextChapterSummaryId: string;
  leadershipSummaryId: string;
  careerTransitionSummaryId: string;
}) {
  return (
    <section className={PROFILE_LATER_SECTION_CLASS}>
      <ProfileSectionHeader
        eyebrow="Your story"
        title="Positioning"
        description="How you describe the way you work. Your professional summary is edited once, in Basics above."
      />

      <article className="grid gap-4 border-t border-(--surface-panel-border) pt-5 first:border-t-0 first:pt-0">
        {/* One "Strengths": the field's own label, with its rule under
              it (it was a heading and the label again). */}
        <ProfileListEditor
          description="Short phrases about how you work. Resumes use these in your summary; named technologies belong in Skills further down."
          label="Strengths"
          onChange={(values) =>
            setValue("summary.strengths", joinListInput(values), {
              ...listFieldOptions,
              shouldValidate: false,
            })
          }
          placeholder="Add a strength"
          values={parseListInput(watch("summary.strengths"))}
        />
      </article>

      {/* One summary field owns the resume text. Older variants are never
            deleted silently: they stay retrievable here, and only while they
            actually differ from the summary above. */}
      {hasDifferingSummaryVariants ? (
        <ProfileSummaryVariants
          shortSummaryDiffers={shortSummaryDiffers}
          shortSummaryHintId={shortSummaryHintId}
          register={register}
          professionalStoryDiffers={professionalStoryDiffers}
          professionalStoryHintId={professionalStoryHintId}
        />
      ) : null}

      <ProfileOptionalSection
        description="Add the extra context that helps with targeted rewriting, without keeping the main summary path overloaded."
        title="More context for tailoring"
      >
        <div className="grid gap-(--gap-content) md:grid-cols-2">
          <Field>
            <FieldLabel htmlFor={careerThemesId}>Career themes</FieldLabel>
            <ProfileTextarea
              id={careerThemesId}
              className="min-h-(--textarea-tall) max-h-(--textarea-tall)"
              rows={4}
              {...register("summary.careerThemes")}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={nextChapterSummaryId}>Next chapter</FieldLabel>
            <ProfileTextarea
              id={nextChapterSummaryId}
              className="min-h-(--textarea-compact) max-h-(--textarea-compact)"
              rows={4}
              {...register("narrative.nextChapterSummary")}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={leadershipSummaryId}>
              Leadership experience
            </FieldLabel>
            <ProfileTextarea
              id={leadershipSummaryId}
              className="min-h-(--textarea-compact) max-h-(--textarea-compact)"
              rows={4}
              {...register("summary.leadershipSummary")}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={careerTransitionSummaryId}>
              Career transition context
            </FieldLabel>
            <ProfileTextarea
              id={careerTransitionSummaryId}
              className="min-h-(--textarea-compact) max-h-(--textarea-compact)"
              rows={4}
              {...register("narrative.careerTransitionSummary")}
            />
          </Field>
          <Field className="md:col-span-2">
            <FieldLabel htmlFor={buildProfileCoreFieldId("industry-focus")}>
              Industry focus
            </FieldLabel>
            <ProfileTextarea
              id={buildProfileCoreFieldId("industry-focus")}
              className="min-h-(--textarea-compact) max-h-(--textarea-compact)"
              rows={4}
              {...register("summary.domainFocusSummary")}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={buildProfileCoreFieldId("differentiators")}>
              Differentiators
            </FieldLabel>
            <ProfileTextarea
              id={buildProfileCoreFieldId("differentiators")}
              className="min-h-(--textarea-compact) max-h-(--textarea-compact)"
              rows={4}
              {...register("narrative.differentiators")}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={buildProfileCoreFieldId("motivation-themes")}>
              Motivation themes
            </FieldLabel>
            <ProfileTextarea
              id={buildProfileCoreFieldId("motivation-themes")}
              className="min-h-(--textarea-compact) max-h-(--textarea-compact)"
              rows={4}
              {...register("narrative.motivationThemes")}
            />
          </Field>
        </div>
      </ProfileOptionalSection>
    </section>
  );
}

function ProfileSummaryVariants({
  shortSummaryDiffers,
  shortSummaryHintId,
  register,
  professionalStoryDiffers,
  professionalStoryHintId,
}: {
  shortSummaryDiffers: boolean;
  shortSummaryHintId: string;
  register: UseFormRegister<ProfileEditorValues>;
  professionalStoryDiffers: boolean;
  professionalStoryHintId: string;
}) {
  return (
    <ProfileOptionalSection
      description="Older wordings kept from an earlier version of your profile. Nothing reads these automatically; copy anything you still want into the professional summary above."
      title="Previous versions"
    >
      <div className="grid gap-(--gap-content)">
        {shortSummaryDiffers ? (
          <Field>
            <FieldLabel htmlFor={buildProfileCoreFieldId("short-summary")}>
              Short summary
            </FieldLabel>
            <ProfileTextarea
              aria-describedby={shortSummaryHintId}
              id={buildProfileCoreFieldId("short-summary")}
              className="min-h-(--textarea-compact) max-h-(--textarea-compact)"
              rows={3}
              {...register("summary.shortValueProposition")}
            />
            <ProfileFieldHint id={shortSummaryHintId}>
              One or two lines, kept from an earlier profile version.
            </ProfileFieldHint>
          </Field>
        ) : null}
        {professionalStoryDiffers ? (
          <Field>
            <FieldLabel htmlFor={buildProfileCoreFieldId("professional-story")}>
              Professional story
            </FieldLabel>
            <ProfileTextarea
              aria-describedby={professionalStoryHintId}
              id={buildProfileCoreFieldId("professional-story")}
              className="min-h-(--textarea-default) max-h-(--textarea-default)"
              rows={5}
              {...register("narrative.professionalStory")}
            />
            <ProfileFieldHint id={professionalStoryHintId}>
              The longer background, used for cover letters and screener answers
              rather than the resume.
            </ProfileFieldHint>
          </Field>
        ) : null}
      </div>
    </ProfileOptionalSection>
  );
}
