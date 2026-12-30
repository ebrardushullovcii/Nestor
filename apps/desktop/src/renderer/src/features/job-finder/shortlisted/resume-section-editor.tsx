import type { RefObject } from "react";

import {
  useId,
  useState,
  type FocusEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import type {
  ResumeDraftPatch,
  ResumeDraftSection,
  WorkHistoryReviewSuggestion,
} from "@nestor/contracts";
import {
  getResumeSectionTextTargetId,
  ResumeDraftEntrySchema,
} from "@nestor/contracts";
import { Field, FieldLabel } from "@renderer/components/ui/field";
import { Textarea } from "@renderer/components/ui/textarea";
import { cn } from "@renderer/lib/cn";
import { Plus } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { ResumeBulletListEditor } from "./resume-section-editor-bullet-list";
import { ResumeEntryEditorCard } from "./resume-section-editor-entry-card";
import {
  ResumeSectionHeaderActions,
  type SectionMoves,
} from "./resume-section-editor-header";
import {
  normalizeNullableText,
  updateSectionText,
} from "./resume-section-editor-helpers";
import { useResumeEditorSelectionFocus } from "./use-resume-editor-selection-focus";

interface ResumeSectionEditorProps {
  section: ResumeDraftSection;
  move?: SectionMoves;
  disabled: boolean;
  isExpanded: boolean;
  isSelected: boolean;
  selectionScrollKey?: number;
  selectedEntryId: string | null;
  selectedTargetId: string | null;
  showGeneratedMarkers: boolean;
  onChange: (nextSection: ResumeDraftSection) => void;
  onDelete?: (() => void) | undefined;
  onSelectEntry: (sectionId: string, entryId: string) => void;
  onSelectSection: (sectionId: string) => void;
  onToggleExpanded: (sectionId: string) => void;
  onPatch: (patch: ResumeDraftPatch, revisionReason?: string | null) => void;
  skillSuggestions?: ReactNode;
  workHistoryReviewSuggestions: readonly WorkHistoryReviewSuggestion[];
}

export function ResumeSectionEditor(props: ResumeSectionEditorProps) {
  const textId = useId();
  const controlIdPrefix = useId();
  const bodyId = useId();
  const hasEntries = props.section.entries.length > 0;
  const [addedEntryId, setAddedEntryId] = useState<string | null>(null);
  const entryType = (
    {
      experience: "experience",
      projects: "project",
      education: "education",
      certifications: "certification",
      summary: null,
      header: null,
      skills: null,
      keywords: null,
    } as const
  )[props.section.kind];
  const addEntry = () => {
    const entry = ResumeDraftEntrySchema.parse({
      id: crypto.randomUUID(),
      entryType,
      origin: "user_edited",
      updatedAt: new Date().toISOString(),
      sortOrder: props.section.entries.length,
    });
    setAddedEntryId(entry.id);
    props.onChange({
      ...props.section,
      entries: [...props.section.entries, entry],
    });
  };
  const { entryRefs, sectionRef } = useResumeEditorSelectionFocus(
    props.selectionScrollKey === undefined
      ? {
          isSelected: props.isSelected,
          selectedEntryId: props.selectedEntryId,
          selectedTargetId: props.selectedTargetId,
        }
      : {
          isSelected: props.isSelected,
          selectionScrollKey: props.selectionScrollKey,
          selectedEntryId: props.selectedEntryId,
          selectedTargetId: props.selectedTargetId,
        },
  );
  const handleSectionFocusCapture = (event: FocusEvent<HTMLElement>) => {
    const target = event.target as HTMLElement | null;
    if (target?.closest("button")) {
      return;
    }
    if (target?.dataset.resumeEditorTarget === props.selectedTargetId) {
      return;
    }

    props.onSelectSection(props.section.id);
  };
  // Selecting a section scrolls it into place. Keep action buttons still
  // between pointer down and up, and let the disclosure own its expansion.
  const handleSectionMouseDownCapture = (event: MouseEvent<HTMLElement>) => {
    if ((event.target as HTMLElement | null)?.closest("button")) {
      return;
    }

    props.onSelectSection(props.section.id);
  };

  return (
    <article
      className={cn(
        "grid min-w-0 gap-2.5 px-1 py-3 transition-colors",
        // The part being edited keeps a quiet tint, not a box.
        props.isSelected && "rounded-(--radius-field) bg-primary/5",
      )}
      data-resume-editor-section={props.section.id}
      data-resume-editor-section-expanded={props.isExpanded ? "true" : "false"}
      onFocusCapture={handleSectionFocusCapture}
      onMouseDownCapture={handleSectionMouseDownCapture}
      ref={sectionRef}
      tabIndex={-1}
    >
      <ResumeSectionHeaderActions
        bodyId={bodyId}
        move={props.move}
        disabled={props.disabled}
        isExpanded={props.isExpanded}
        section={props.section}
        onDelete={props.onDelete}
        onPatch={props.onPatch}
        onToggleExpanded={() => {
          setAddedEntryId(null);
          props.onToggleExpanded(props.section.id);
        }}
      />

      {props.isExpanded ? (
        <div className="grid min-w-0 gap-2.5" id={bodyId}>
          {
            <ResumeSectionFields
              hasEntries={hasEntries}
              props={props}
              textId={textId}
              addedEntryId={addedEntryId}
              controlIdPrefix={controlIdPrefix}
              entryRefs={entryRefs}
            />
          }

          {entryType ? (
            <Button
              className="justify-self-start"
              disabled={props.disabled || props.section.locked}
              onClick={addEntry}
              size="xs"
              type="button"
              variant="outline"
            >
              <Plus aria-hidden />
              Add entry
            </Button>
          ) : null}

          <div className="grid min-w-0 gap-2.5">
            <ResumeBulletListEditor
              bulletRows={props.section.bullets}
              controlIdPrefix={controlIdPrefix}
              density={
                props.section.kind === "skills" ||
                props.section.kind === "keywords"
                  ? "compact"
                  : "comfortable"
              }
              disabled={props.disabled}
              section={props.section}
              showGeneratedMarkers={props.showGeneratedMarkers}
              onChange={props.onChange}
              onPatch={props.onPatch}
            />
          </div>

          {props.skillSuggestions}
        </div>
      ) : null}
    </article>
  );
}

interface ResumeSectionFieldsProps {
  hasEntries: boolean;
  props: Parameters<typeof ResumeSectionEditor>[0];
  textId: string;
  addedEntryId: string | null;
  controlIdPrefix: string;
  entryRefs: RefObject<Record<string, HTMLElement | null>>;
}

function ResumeSectionFields({
  hasEntries,
  props,
  textId,
  addedEntryId,
  controlIdPrefix,
  entryRefs,
}: ResumeSectionFieldsProps) {
  return (
    <>
      {!hasEntries || props.section.text || props.section.kind === "summary" ? (
        <Field>
          <FieldLabel htmlFor={textId}>Section text</FieldLabel>
          <Textarea
            className="[field-sizing:content]"
            data-resume-editor-target={getResumeSectionTextTargetId(
              props.section.id,
            )}
            id={textId}
            disabled={props.disabled || props.section.locked}
            rows={props.section.kind === "summary" ? 3 : 4}
            value={props.section.text ?? ""}
            onChange={(event) =>
              props.onChange(
                updateSectionText(
                  props.section,
                  normalizeNullableText(event.currentTarget.value),
                ),
              )
            }
          />
        </Field>
      ) : null}

      {hasEntries ? (
        <div className="grid gap-2.5">
          {props.section.entries.map((entry, entryIndex) => (
            <ResumeEntryEditorCard
              key={entry.id}
              focusTitle={entry.id === addedEntryId}
              controlIdPrefix={controlIdPrefix}
              disabled={props.disabled}
              entry={entry}
              entryIndex={entryIndex}
              isSelected={props.selectedEntryId === entry.id}
              section={props.section}
              showGeneratedMarkers={props.showGeneratedMarkers}
              workHistoryReviewSuggestions={props.workHistoryReviewSuggestions.filter(
                (suggestion) =>
                  suggestion.entryId === entry.id ||
                  (suggestion.entryId === null &&
                    suggestion.profileRecordId === entry.profileRecordId),
              )}
              onChange={props.onChange}
              onPatch={props.onPatch}
              onSelectEntry={props.onSelectEntry}
              registerEntryRef={(entryId, node) => {
                entryRefs.current[entryId] = node;
              }}
            />
          ))}
        </div>
      ) : null}
    </>
  );
}
