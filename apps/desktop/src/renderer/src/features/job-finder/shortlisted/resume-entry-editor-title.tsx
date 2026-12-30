import type { ResumeDraftEntry } from "@nestor/contracts";
import type { ResumeEntryEditorCardProps } from "./resume-entry-editor-model";
import { Lock, LockOpen, MoveDown, MoveUp, Trash2 } from "lucide-react";
import type { ResumeDraftSection } from "@nestor/contracts";
import { getResumeEntryFieldTargetId } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Field, FieldLabel } from "@renderer/components/ui/field";
import { Input } from "@renderer/components/ui/input";
import { cn } from "@renderer/lib/cn";
import {
  createResumeDraftPatch,
  normalizeNullableText,
  updateEntryField,
} from "./resume-section-editor-helpers";

interface ResumeEntryEditorTitleProps {
  entry: ResumeDraftEntry;
  controlIdPrefix: string;
  props: ResumeEntryEditorCardProps;
  section: ResumeDraftSection;
  fieldDisabled: boolean;
  onChange: (nextSection: ResumeDraftSection) => void;
  disabled: boolean;
  onPatch: (
    patch: ReturnType<typeof createResumeDraftPatch>,
    revisionReason?: string | null,
  ) => void;
  showSecondaryActions: boolean;
  moveUpDisabled: boolean;
  entryIndex: number;
  moveDownDisabled: boolean;
}

export function ResumeEntryEditorTitle({
  entry,
  controlIdPrefix,
  props,
  section,
  fieldDisabled,
  onChange,
  disabled,
  onPatch,
  showSecondaryActions,
  moveUpDisabled,
  entryIndex,
  moveDownDisabled,
}: ResumeEntryEditorTitleProps) {
  return (
    <div className="grid min-w-0 gap-2">
      {entry.included ? null : (
        <p
          className="text-(length:--text-body) leading-6 text-foreground"
          data-resume-editor-entry-hidden-note
        >
          Hidden — this entry stays in your draft but is left off the resume.
        </p>
      )}
      <Field className="min-w-0">
        <FieldLabel htmlFor={`${controlIdPrefix}_entry_title_${entry.id}`}>
          Title
        </FieldLabel>
        <Input
          autoFocus={props.focusTitle}
          data-resume-editor-target={getResumeEntryFieldTargetId(
            section.id,
            entry.id,
            "title",
          )}
          id={`${controlIdPrefix}_entry_title_${entry.id}`}
          disabled={fieldDisabled}
          value={entry.title ?? ""}
          onChange={(event) =>
            onChange(
              updateEntryField(
                section,
                entry.id,
                "title",
                normalizeNullableText(event.currentTarget.value),
              ),
            )
          }
        />
      </Field>
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          className="h-8"
          disabled={disabled || section.locked}
          onClick={() => {
            onPatch(
              createResumeDraftPatch({
                entryId: entry.id,
                idPrefix: `resume_patch_entry_include_${entry.id}`,
                newIncluded: !entry.included,
                operation: "toggle_include",
                sectionId: section.id,
              }),
              `${entry.included ? "Hidden" : "Shown"} entry`,
            );
          }}
          aria-label={`${entry.included ? "Hide" : "Show"} ${entry.title?.trim() || "this entry"}`}
          aria-pressed={entry.included}
          type="button"
          variant="secondary"
        >
          {entry.included ? "Hide entry" : "Show entry"}
        </Button>
        {/* One primary action per entry line. Lock and the two reorder
              controls made every row four competing buttons wide, so they
              recede until this card is the one being worked on. They stay
              mounted, enabled and in the tab order at all times: hovering the
              card or moving focus into the group paints them, and a card that
              is selected or locked shows them outright, so nothing is ever
              only reachable with a mouse. */}
        <ResumeEntrySecondaryActions
          showSecondaryActions={showSecondaryActions}
          disabled={disabled}
          section={section}
          onPatch={onPatch}
          entry={entry}
          moveUpDisabled={moveUpDisabled}
          entryIndex={entryIndex}
          moveDownDisabled={moveDownDisabled}
          fieldDisabled={fieldDisabled}
          onChange={onChange}
        />
      </div>
    </div>
  );
}

interface ResumeEntrySecondaryActionsProps {
  showSecondaryActions: boolean;
  disabled: boolean;
  section: ResumeDraftSection;
  onPatch: (
    patch: ReturnType<typeof createResumeDraftPatch>,
    revisionReason?: string | null,
  ) => void;
  entry: ResumeDraftEntry;
  moveUpDisabled: boolean;
  entryIndex: number;
  moveDownDisabled: boolean;
  fieldDisabled: boolean;
  onChange: (nextSection: ResumeDraftSection) => void;
}

function ResumeEntrySecondaryActions({
  showSecondaryActions,
  disabled,
  section,
  onPatch,
  entry,
  moveUpDisabled,
  entryIndex,
  moveDownDisabled,
  fieldDisabled,
  onChange,
}: ResumeEntrySecondaryActionsProps) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-1.5",
        !showSecondaryActions &&
          "opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 motion-reduce:transition-none",
      )}
      data-resume-editor-entry-secondary-actions
    >
      <Button
        className="h-8"
        disabled={disabled || section.locked}
        onClick={() =>
          onPatch(
            createResumeDraftPatch({
              entryId: entry.id,
              idPrefix: `resume_patch_entry_lock_${entry.id}`,
              newLocked: !entry.locked,
              operation: "set_lock",
              sectionId: section.id,
            }),
            `${entry.locked ? "Unlocked" : "Locked"} entry`,
          )
        }
        aria-pressed={entry.locked}
        type="button"
        variant="secondary"
      >
        {entry.locked ? (
          <LockOpen className="size-4" />
        ) : (
          <Lock className="size-4" />
        )}
        {entry.locked ? "Unlock" : "Lock"}
      </Button>
      <Button
        aria-label={`Move ${entry.title ?? "entry"} up`}
        className="h-8"
        disabled={moveUpDisabled}
        onClick={() => {
          const anchor =
            entryIndex > 0 ? section.entries[entryIndex - 1] : null;
          if (!anchor) {
            return;
          }

          onPatch(
            createResumeDraftPatch({
              anchorEntryId: anchor.id,
              entryId: entry.id,
              idPrefix: `resume_patch_entry_up_${entry.id}`,
              operation: "move_entry",
              position: "before",
              sectionId: section.id,
            }),
            "Moved entry up",
          );
        }}
        type="button"
        variant="secondary"
      >
        <MoveUp className="size-4" />
      </Button>
      <Button
        aria-label={`Move ${entry.title ?? "entry"} down`}
        className="h-8"
        disabled={moveDownDisabled}
        onClick={() => {
          const anchor = section.entries[entryIndex + 1] ?? null;
          if (!anchor) {
            return;
          }

          onPatch(
            createResumeDraftPatch({
              anchorEntryId: anchor.id,
              entryId: entry.id,
              idPrefix: `resume_patch_entry_down_${entry.id}`,
              operation: "move_entry",
              position: "after",
              sectionId: section.id,
            }),
            "Moved entry down",
          );
        }}
        type="button"
        variant="secondary"
      >
        <MoveDown className="size-4" />
      </Button>
      <Button
        aria-label={`Delete entry ${entry.title ?? entryIndex + 1}`}
        disabled={
          fieldDisabled || entry.bullets.some((bullet) => bullet.locked)
        }
        onClick={() =>
          onChange({
            ...section,
            entries: section.entries
              .filter((item) => item.id !== entry.id)
              .map((item, sortOrder) => ({ ...item, sortOrder })),
          })
        }
        size="icon-sm"
        title={
          entry.bullets.some((bullet) => bullet.locked)
            ? "Unlock the bullets before deleting this entry"
            : "Delete entry and its bullets"
        }
        type="button"
        variant="ghost"
      >
        <Trash2 aria-hidden />
      </Button>
    </div>
  );
}
