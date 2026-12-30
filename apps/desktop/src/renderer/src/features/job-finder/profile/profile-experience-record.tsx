import { Button } from "@renderer/components/ui/button";
import { ProfileRecordCard } from "./profile-record-card";
import type { useProfileAppendedRecordOpenSignal } from "./use-profile-appended-record-open-signal";
import { SUGGESTION_STATUS_LABEL } from "./use-revealed-suggestion-rows";
import { ProfileExperienceFields } from "./profile-experience-fields";
import type {
  ProfileExperienceForm,
  ExperienceRecordRow,
} from "./profile-experience-types";

const RECORD_MONTH_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/** "2021-03" reads as "Mar 2021" on a card; anything else stays as typed. */
export function formatRecordMonth(value: string | undefined): string {
  if (!value) {
    return "";
  }
  const match = value.trim().match(/^(\d{4})-(\d{2})(?:-\d{2})?$/);
  if (!match) {
    return value.trim();
  }
  const month = RECORD_MONTH_NAMES[Number.parseInt(match[2] ?? "", 10) - 1];
  return month ? `${month} ${match[1]}` : value.trim();
}

function buildRoleSummary(
  index: number,
  watch: ProfileExperienceForm["watch"],
) {
  const title = watch(`records.experiences.${index}.title`)?.trim();
  const company = watch(`records.experiences.${index}.companyName`)?.trim();
  const location = watch(`records.experiences.${index}.location`)?.trim();
  const startDate = watch(`records.experiences.${index}.startDate`)?.trim();
  const endDate = watch(`records.experiences.${index}.endDate`)?.trim();
  const isCurrent = watch(`records.experiences.${index}.isCurrent`);
  // The card heading already shows the role title (or the company when
  // there is no title), so the subtitle must not repeat it verbatim.
  const cardTitle = title || company || `Role ${index + 1}`;
  const primaryLine =
    [title, company]
      .filter((value) => value && value !== cardTitle)
      .join(" - ") || "";
  const detailLine = [
    location,
    [
      formatRecordMonth(startDate),
      isCurrent ? "Present" : formatRecordMonth(endDate),
    ]
      .filter(Boolean)
      .join(" to "),
  ]
    .filter(Boolean)
    .join(" · ");

  if (primaryLine && detailLine) {
    // A middle dot, not a full stop: "DataHub. Remote, CA | Dec 2021 to
    // Feb 2026" read as a sentence that had ended, then carried on.
    return `${primaryLine} · ${detailLine}`;
  }

  return primaryLine || detailLine || "";
}

export function renderProfileExperienceRow(
  { entry, index, origin }: ExperienceRecordRow,
  position: number,
  profileForm: ProfileExperienceForm,
  {
    focusRecordId,
    focusRecordOpenSignal,
    getAppendedRecordOpenSignal,
    isProfileSetupPending,
    handleRemoveExperience,
  }: {
    focusRecordId: string | null;
    focusRecordOpenSignal: string | null;
    getAppendedRecordOpenSignal: ReturnType<
      typeof useProfileAppendedRecordOpenSignal
    >["getAppendedRecordOpenSignal"];
    isProfileSetupPending: boolean;
    handleRemoveExperience: (index: number) => void;
  },
) {
  const { watch, register, control, setValue } = profileForm;
  const isSuggestion = origin !== "saved";
  const currentRole = watch(`records.experiences.${index}.isCurrent`);
  const recordTitle =
    watch(`records.experiences.${index}.title`)?.trim() ||
    watch(`records.experiences.${index}.companyName`)?.trim() ||
    `Role ${index + 1}`;

  return (
    <ProfileRecordCard
      id={`experience-record-${entry.id}`}
      key={entry.fieldKey}
      defaultOpen={position === 0 || currentRole || entry.id === focusRecordId}
      forceOpenSignal={
        entry.id === focusRecordId
          ? focusRecordOpenSignal
          : getAppendedRecordOpenSignal(entry.id)
      }
      statusLabel={isSuggestion ? SUGGESTION_STATUS_LABEL : undefined}
      summary={buildRoleSummary(index, watch)}
      title={recordTitle}
    >
      {isSuggestion ? (
        <p
          className="text-sm leading-6 text-foreground-soft"
          data-profile-suggested-record
        >
          Suggested from your resume. It is not in your work history until you
          confirm it; any change you make here adds it when you save.
        </p>
      ) : null}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="text-(length:--text-field-label) font-medium text-foreground-muted">
          Role details
        </p>
        {/* An untouched suggestion has nothing to remove: Dismiss
                      in its review item is how it goes away. */}
        {origin !== "suggestion" ? (
          <Button
            aria-label={`Remove ${recordTitle}`}
            className="text-foreground-soft hover:text-destructive"
            disabled={isProfileSetupPending}
            pending={isProfileSetupPending}
            onClick={() => handleRemoveExperience(index)}
            size="compact"
            type="button"
            variant="ghost"
          >
            Remove
          </Button>
        ) : null}
      </div>

      <ProfileExperienceFields
        entry={entry}
        register={register}
        index={index}
        control={control}
        currentRole={currentRole}
        setValue={setValue}
        watch={watch}
      />
    </ProfileRecordCard>
  );
}
