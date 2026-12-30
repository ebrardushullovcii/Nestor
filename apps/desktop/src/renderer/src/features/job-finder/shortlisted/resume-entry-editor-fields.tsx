import type { ResumeDraftEntry } from "@nestor/contracts";
import type { RefObject } from "react";
import type { ResumeDraftSection } from "@nestor/contracts";
import { getResumeEntryFieldTargetId } from "@nestor/contracts";
import { Checkbox } from "@renderer/components/ui/checkbox";
import { Field, FieldLabel } from "@renderer/components/ui/field";
import { Input } from "@renderer/components/ui/input";
import {
  normalizeNullableText,
  updateEntryField,
} from "./resume-section-editor-helpers";

interface ResumeEntryEditorFieldsProps {
  controlIdPrefix: string;
  entry: ResumeDraftEntry;
  section: ResumeDraftSection;
  fieldDisabled: boolean;
  onChange: (nextSection: ResumeDraftSection) => void;
  previousEndDateByEntryIdRef: RefObject<Map<string, string | null>>;
}

export function ResumeEntryEditorFields({
  controlIdPrefix,
  entry,
  section,
  fieldDisabled,
  onChange,
  previousEndDateByEntryIdRef,
}: ResumeEntryEditorFieldsProps) {
  return (
    <>
      <ResumeEntryRoleFields
        controlIdPrefix={controlIdPrefix}
        entry={entry}
        section={section}
        fieldDisabled={fieldDisabled}
        onChange={onChange}
      />

      <div className="grid gap-3 sm:grid-cols-2 sm:items-end">
        <Field className="min-w-0">
          <FieldLabel
            htmlFor={`${controlIdPrefix}_entry_start_date_${entry.id}`}
          >
            Start date
          </FieldLabel>
          <Input
            data-resume-editor-target={getResumeEntryFieldTargetId(
              section.id,
              entry.id,
              "startDate",
            )}
            id={`${controlIdPrefix}_entry_start_date_${entry.id}`}
            disabled={fieldDisabled}
            value={entry.startDate ?? ""}
            onChange={(event) =>
              onChange(
                updateEntryField(
                  section,
                  entry.id,
                  "startDate",
                  normalizeNullableText(event.currentTarget.value),
                ),
              )
            }
          />
        </Field>
        <Field className="min-w-0">
          <FieldLabel htmlFor={`${controlIdPrefix}_entry_end_date_${entry.id}`}>
            End date
          </FieldLabel>
          <Input
            data-resume-editor-target={getResumeEntryFieldTargetId(
              section.id,
              entry.id,
              "endDate",
            )}
            id={`${controlIdPrefix}_entry_end_date_${entry.id}`}
            disabled={fieldDisabled || entry.isCurrent}
            value={entry.endDate ?? ""}
            onChange={(event) => {
              previousEndDateByEntryIdRef.current.delete(entry.id);
              onChange(
                updateEntryField(
                  section,
                  entry.id,
                  "endDate",
                  normalizeNullableText(event.currentTarget.value),
                ),
              );
            }}
          />
        </Field>
        <label className="flex min-h-10 min-w-0 items-center gap-2 whitespace-nowrap text-(length:--text-small) font-semibold tracking-(--tracking-caps) text-foreground-soft sm:col-span-2">
          <Checkbox
            checked={entry.isCurrent}
            data-resume-editor-target={getResumeEntryFieldTargetId(
              section.id,
              entry.id,
              "isCurrent",
            )}
            disabled={fieldDisabled}
            id={`${controlIdPrefix}_entry_current_${entry.id}`}
            onCheckedChange={(checked) => {
              const isCurrent = checked === true;
              if (isCurrent) {
                previousEndDateByEntryIdRef.current.set(
                  entry.id,
                  entry.endDate,
                );
              }
              const restoredEndDate = isCurrent
                ? null
                : (previousEndDateByEntryIdRef.current.get(entry.id) ??
                  entry.endDate);
              if (!isCurrent) {
                previousEndDateByEntryIdRef.current.delete(entry.id);
              }

              onChange(
                updateEntryField(
                  updateEntryField(section, entry.id, "isCurrent", isCurrent),
                  entry.id,
                  "endDate",
                  restoredEndDate,
                ),
              );
            }}
          />
          Current role / present
        </label>
      </div>
    </>
  );
}

interface ResumeEntryRoleFieldsProps {
  controlIdPrefix: string;
  entry: ResumeDraftEntry;
  section: ResumeDraftSection;
  fieldDisabled: boolean;
  onChange: (nextSection: ResumeDraftSection) => void;
}

function ResumeEntryRoleFields({
  controlIdPrefix,
  entry,
  section,
  fieldDisabled,
  onChange,
}: ResumeEntryRoleFieldsProps) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field className="min-w-0">
        <FieldLabel htmlFor={`${controlIdPrefix}_entry_subtitle_${entry.id}`}>
          Organization or subtitle
        </FieldLabel>
        <Input
          data-resume-editor-target={getResumeEntryFieldTargetId(
            section.id,
            entry.id,
            "subtitle",
          )}
          id={`${controlIdPrefix}_entry_subtitle_${entry.id}`}
          disabled={fieldDisabled}
          value={entry.subtitle ?? ""}
          onChange={(event) =>
            onChange(
              updateEntryField(
                section,
                entry.id,
                "subtitle",
                normalizeNullableText(event.currentTarget.value),
              ),
            )
          }
        />
      </Field>
      <Field className="min-w-0">
        <FieldLabel htmlFor={`${controlIdPrefix}_entry_location_${entry.id}`}>
          Location
        </FieldLabel>
        <Input
          data-resume-editor-target={getResumeEntryFieldTargetId(
            section.id,
            entry.id,
            "location",
          )}
          id={`${controlIdPrefix}_entry_location_${entry.id}`}
          disabled={fieldDisabled}
          value={entry.location ?? ""}
          onChange={(event) =>
            onChange(
              updateEntryField(
                section,
                entry.id,
                "location",
                normalizeNullableText(event.currentTarget.value),
              ),
            )
          }
        />
      </Field>
    </div>
  );
}
