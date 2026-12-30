import type { ResumeDraftEntry } from "@nestor/contracts";
import type { ResumeEntryEditorCardProps } from "./resume-entry-editor-model";
import { ResumeEntryEditorTitle } from "./resume-entry-editor-title";
import { ResumeEntryEditorFields } from "./resume-entry-editor-fields";
import { useEffect, useRef } from "react";
import { getResumeEntryFieldTargetId } from "@nestor/contracts";
import { Field, FieldLabel } from "@renderer/components/ui/field";
import { Textarea } from "@renderer/components/ui/textarea";
import { cn } from "@renderer/lib/cn";
import {
  normalizeNullableText,
  updateEntrySummary,
} from "./resume-section-editor-helpers";
import { ResumeBulletListEditor } from "./resume-section-editor-bullet-list";

export function ResumeEntryEditorCard(props: ResumeEntryEditorCardProps) {
  const {
    controlIdPrefix,
    disabled,
    entry,
    entryIndex,
    isSelected,
    section,
    showGeneratedMarkers,
    workHistoryReviewSuggestions,
    onChange,
    onPatch,
    onSelectEntry,
    registerEntryRef,
  } = props;
  const fieldDisabled = disabled || section.locked || entry.locked;
  const rowLocked = disabled || section.locked;
  const moveUpDisabled = rowLocked || entryIndex <= 0;
  const moveDownDisabled =
    rowLocked || entryIndex >= section.entries.length - 1;
  // A selected card is the one being edited, and a locked card has to keep its
  // own way back out, so both keep the secondary actions painted.
  const showSecondaryActions = isSelected || entry.locked;
  const previousEndDateByEntryIdRef = useRef(new Map<string, string | null>());
  const reviewHeading =
    section.kind === "experience"
      ? "Work-history review"
      : `${section.label} review`;
  const workHistoryHeadingId = `work_history_review_heading_${entry.id}`;
  const handleEntryFocusCapture = () => {
    onSelectEntry(section.id, entry.id);
  };

  useEffect(() => {
    const entryIds = new Set(
      section.entries.map((sectionEntry) => sectionEntry.id),
    );
    for (const entryId of previousEndDateByEntryIdRef.current.keys()) {
      if (!entryIds.has(entryId)) {
        previousEndDateByEntryIdRef.current.delete(entryId);
      }
    }
  }, [section.entries]);

  return (
    <article
      className={cn(
        "group surface-card grid gap-2.5 rounded-(--radius-field) border border-(--surface-panel-border) p-2.5 transition-colors",
        isSelected && "border-primary/35 bg-primary/5",
        // A hidden entry used to look exactly like a kept one, so Hide entry
        // and Show entry both appeared to do nothing: the only thing that
        // moved was the button's own label.
        !entry.included && "border-dashed opacity-60",
      )}
      data-resume-editor-entry={entry.id}
      data-resume-editor-entry-hidden={entry.included ? "false" : "true"}
      onFocusCapture={handleEntryFocusCapture}
      onMouseDownCapture={() => onSelectEntry(section.id, entry.id)}
      ref={(node) => {
        registerEntryRef(entry.id, node);
      }}
      tabIndex={-1}
    >
      <ResumeEntryEditorTitle
        entry={entry}
        controlIdPrefix={controlIdPrefix}
        props={props}
        section={section}
        fieldDisabled={fieldDisabled}
        onChange={onChange}
        disabled={disabled}
        onPatch={onPatch}
        showSecondaryActions={showSecondaryActions}
        moveUpDisabled={moveUpDisabled}
        entryIndex={entryIndex}
        moveDownDisabled={moveDownDisabled}
      />

      {
        <ResumeHistoryReviewSuggestions
          workHistoryReviewSuggestions={workHistoryReviewSuggestions}
          workHistoryHeadingId={workHistoryHeadingId}
          reviewHeading={reviewHeading}
          entry={entry}
        />
      }

      {
        <ResumeEntryEditorFields
          controlIdPrefix={controlIdPrefix}
          entry={entry}
          section={section}
          fieldDisabled={fieldDisabled}
          onChange={onChange}
          previousEndDateByEntryIdRef={previousEndDateByEntryIdRef}
        />
      }

      <Field className="min-w-0">
        <FieldLabel htmlFor={`${controlIdPrefix}_entry_summary_${entry.id}`}>
          Entry summary
        </FieldLabel>
        <Textarea
          className="min-h-[3.9rem] [field-sizing:content]"
          data-resume-editor-target={getResumeEntryFieldTargetId(
            section.id,
            entry.id,
            "summary",
          )}
          id={`${controlIdPrefix}_entry_summary_${entry.id}`}
          disabled={fieldDisabled}
          rows={2}
          value={entry.summary ?? ""}
          onChange={(event) =>
            onChange(
              updateEntrySummary(
                section,
                entry.id,
                normalizeNullableText(event.currentTarget.value),
              ),
            )
          }
        />
      </Field>

      <div className="grid gap-2">
        <p className="text-(length:--text-tiny) tracking-(--tracking-caps) text-muted-foreground">
          Entry bullets
        </p>
        {/* The per-row controls stay icons so a long entry does not become a
            wall of repeated words; naming them once here means the row is
            readable without hovering each glyph. */}
        {entry.bullets.length > 0 ? (
          <p
            className="text-(length:--text-body) leading-6 text-foreground-soft"
            data-resume-entry-bullet-actions-legend
          >
            Each row: show or hide, lock, move up, move down, delete.
          </p>
        ) : null}
        <ResumeBulletListEditor
          bulletRows={entry.bullets}
          controlIdPrefix={controlIdPrefix}
          disabled={fieldDisabled}
          entryId={entry.id}
          section={section}
          showGeneratedMarkers={showGeneratedMarkers}
          onChange={onChange}
          onPatch={onPatch}
        />
      </div>
    </article>
  );
}

function ResumeHistoryReviewSuggestions({
  workHistoryReviewSuggestions,
  workHistoryHeadingId,
  reviewHeading,
  entry,
}: {
  workHistoryReviewSuggestions: readonly {
    id: string;
    kind: "weak_fit" | "gap_coverage" | "compact_recommended" | "date_quality";
    message: string;
    profileRecordId: string;
    sectionId: string | null;
    entryId: string | null;
    action:
      | "review"
      | "consider_showing"
      | "consider_hiding"
      | "keep_compact"
      | "fix_dates";
    severity: "error" | "warning" | "info";
    messageContentHash: string;
  }[];
  workHistoryHeadingId: string;
  reviewHeading: string;
  entry: ResumeDraftEntry;
}) {
  return workHistoryReviewSuggestions.length > 0 ? (
    <div
      aria-labelledby={workHistoryHeadingId}
      className="grid gap-1 border-l-2 border-(--warning-border) py-1 pl-3 text-(length:--text-body) leading-6 text-foreground"
      role="region"
    >
      <h3 className="text-foreground" id={workHistoryHeadingId}>
        {reviewHeading}
      </h3>
      <p className="text-foreground-soft">
        {[
          entry.title,
          entry.subtitle,
          [entry.startDate, entry.isCurrent ? "Present" : entry.endDate]
            .filter(Boolean)
            .join("–") || entry.dateRange,
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {workHistoryReviewSuggestions.map((suggestion) => (
        <p key={suggestion.id}>
          {suggestion.kind === "date_quality" ? "Date quality: " : null}
          {suggestion.message}
        </p>
      ))}
    </div>
  ) : null;
}
