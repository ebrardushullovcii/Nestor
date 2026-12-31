import { useId } from "react";
import { useWatch } from "react-hook-form";
import type { UseFormReturn } from "react-hook-form";
import type { ProfileEditorValues } from "../editing/profile-editor";
import {
  ProfileBasicsFields,
  ProfileMorePersonalDetailsSection,
} from "./profile-basics-fields";
import { ProfileSkillsFields } from "../background/profile-skills-fields";
import { ProfileNarrativeFields } from "./profile-narrative-fields";

interface ProfileCoreTabProps {
  profileForm: UseFormReturn<ProfileEditorValues>;
}

export function ProfileCoreTab({ profileForm }: ProfileCoreTabProps) {
  const { control, register, setValue, watch } = profileForm;
  const listFieldOptions = {
    shouldDirty: true,
    shouldTouch: true,
    shouldValidate: true,
  } as const;
  const shortSummaryHintId = useId();
  const professionalStoryHintId = useId();
  const careerThemesId = useId();
  const nextChapterSummaryId = useId();
  const leadershipSummaryId = useId();
  const careerTransitionSummaryId = useId();
  const fullSummary = useWatch({ control, name: "summary.fullSummary" }) ?? "";
  const shortSummary =
    useWatch({ control, name: "summary.shortValueProposition" }) ?? "";
  const professionalStory =
    useWatch({ control, name: "narrative.professionalStory" }) ?? "";
  const isSameSummaryText = (left: string, right: string) =>
    left.trim().replace(/\s+/g, " ").toLowerCase() ===
    right.trim().replace(/\s+/g, " ").toLowerCase();
  const shortSummaryDiffers =
    shortSummary.trim().length > 0 &&
    !isSameSummaryText(shortSummary, fullSummary);
  const professionalStoryDiffers =
    professionalStory.trim().length > 0 &&
    !isSameSummaryText(professionalStory, fullSummary);
  const hasDifferingSummaryVariants =
    shortSummaryDiffers || professionalStoryDiffers;

  return (
    // One column no wider than the pane: an auto column grew to the
    // sections' own width at larger text, running the fields past the edge.
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <section className="grid content-start gap-(--gap-card)">
        {/* The Basics tab's own groups ("Name and headline", "Contact", …)
            are the visible headings; a "Personal details" title above them
            stacked two headings before the first field. Kept for assistive
            tech so the section still has a name. */}
        <h2 className="sr-only">Personal details</h2>

        {/* One shared field list with guided setup › Basics: same fields,
            same order, same labels. */}
        <ProfileBasicsFields
          idPrefix="profile-core-field"
          profileForm={profileForm}
        />

        <ProfileMorePersonalDetailsSection
          idPrefix="profile-core-field"
          profileForm={profileForm}
        />
      </section>

      <ProfileSkillsFields
        setValue={setValue}
        listFieldOptions={listFieldOptions}
        watch={watch}
        hasDifferingSummaryVariants={hasDifferingSummaryVariants}
        shortSummaryDiffers={shortSummaryDiffers}
        shortSummaryHintId={shortSummaryHintId}
        register={register}
        professionalStoryDiffers={professionalStoryDiffers}
        professionalStoryHintId={professionalStoryHintId}
        careerThemesId={careerThemesId}
        nextChapterSummaryId={nextChapterSummaryId}
        leadershipSummaryId={leadershipSummaryId}
        careerTransitionSummaryId={careerTransitionSummaryId}
      />

      <ProfileNarrativeFields
        setValue={setValue}
        listFieldOptions={listFieldOptions}
        watch={watch}
      />
    </div>
  );
}
