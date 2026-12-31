import type { EntryDiffGroup } from "./resume-diff-types";
import type { Dispatch, SetStateAction, ReactNode } from "react";
import type { ResumeDraft } from "@nestor/contracts";
import { Pencil, RotateCcw } from "lucide-react";
import { cn } from "@renderer/lib/cn";
import { updateEntrySummaryInDraft } from "./resume-diff-edits";
import { InlineTextEditor } from "./inline-diff-editor";

interface ResumeEntryDiffSummaryProps {
  group: EntryDiffGroup;
  highlightedFieldId: string | null;
  disabled: boolean;
  setEditingKey: Dispatch<SetStateAction<string | null>>;
  onChange: (draft: ResumeDraft) => void;
  draft: ResumeDraft;
  editingKey: string | null;
  reviewLine: (fieldId: string, text: string) => ReactNode;
}

export function ResumeEntryDiffSummary({
  group,
  highlightedFieldId,
  disabled,
  setEditingKey,
  onChange,
  draft,
  editingKey,
  reviewLine,
}: ResumeEntryDiffSummaryProps) {
  return group.summaryChange ? (
    <div
      className={cn(
        "grid gap-1 border-t border-(--surface-panel-border)/60 pt-1.5",
        highlightedFieldId === `${group.entryId}:summary` &&
          "rounded-(--radius-field) ring-1 ring-ring p-1.5",
      )}
      data-diff-field={`${group.entryId}:summary`}
    >
      <div className="flex items-center justify-between gap-1">
        <span className="text-xs text-foreground-muted">
          {group.sectionLabel === "Projects"
            ? "Project summary"
            : "Role summary"}
        </span>
        <div className="flex items-center gap-1">
          <button
            aria-label={`Edit role summary for ${group.title}`}
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap [overflow-wrap:normal] rounded px-1 py-0.5 text-xs text-foreground-soft hover:bg-muted hover:text-foreground disabled:opacity-50"
            disabled={disabled}
            onClick={() => {
              const key = `entry-summary:${group.entryId}`;
              setEditingKey((current) => (current === key ? null : key));
            }}
            type="button"
          >
            <Pencil className="size-3" aria-hidden />
            Edit
          </button>
          {group.summaryChange.before ? (
            <button
              aria-label={`Use base role summary for ${group.title}`}
              className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-xs text-foreground-soft hover:bg-muted hover:text-foreground disabled:opacity-50"
              disabled={disabled}
              onClick={() => {
                setEditingKey(null);
                onChange(
                  updateEntrySummaryInDraft(
                    draft,
                    group.sectionId,
                    group.entryId,
                    group.summaryChange!.before,
                  ),
                );
              }}
              type="button"
            >
              <RotateCcw className="size-3" aria-hidden />
              Use base
            </button>
          ) : null}
        </div>
      </div>
      {group.summaryChange.before ? (
        <p className="text-xs text-foreground-muted line-through decoration-foreground-muted/60">
          {group.summaryChange.before}
        </p>
      ) : null}
      {editingKey === `entry-summary:${group.entryId}` ? (
        <InlineTextEditor
          disabled={disabled}
          label={`Edit role summary text for ${group.title}`}
          multiline
          onCancel={() => setEditingKey(null)}
          onSave={(next) =>
            onChange(
              updateEntrySummaryInDraft(
                draft,
                group.sectionId,
                group.entryId,
                next,
              ),
            )
          }
          value={group.summaryChange.after}
        />
      ) : (
        <p className="leading-relaxed text-foreground">
          {group.summaryChange.after || "Summary cleared"}
        </p>
      )}
      {reviewLine(`${group.entryId}:summary`, group.summaryChange.after)}
    </div>
  ) : null;
}
