import type { ResumeBaseDiff } from "./resume-diff-types";
import type { Dispatch, SetStateAction, ReactNode } from "react";
import { InlineTextEditor } from "./inline-diff-editor";
import type { ResumeDraft } from "@nestor/contracts";
import { Pencil, RotateCcw } from "lucide-react";
import { cn } from "@renderer/lib/cn";
import {
  updateHeadlineInDraft,
  updateSummaryInDraft,
} from "./resume-diff-edits";

interface ResumeDiffHeadlineProps {
  diff: ResumeBaseDiff;
  highlightedFieldId: string | null;
  disabled: boolean;
  setEditingKey: Dispatch<SetStateAction<string | null>>;
  onChange: (draft: ResumeDraft) => void;
  draft: ResumeDraft;
  editingKey: string | null;
  reviewLine: (fieldId: string, text: string) => ReactNode;
}

export function ResumeDiffHeadline({
  diff,
  highlightedFieldId,
  disabled,
  setEditingKey,
  onChange,
  draft,
  editingKey,
  reviewLine,
}: ResumeDiffHeadlineProps) {
  return diff.headline ? (
    <section
      className={cn(
        "grid gap-1.5 rounded-(--radius-field) transition-shadow",
        highlightedFieldId === "headline" && "ring-1 ring-ring p-1.5",
      )}
      data-diff-field="headline"
      data-diff-section="headline"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-foreground-muted">
          Headline
        </span>
        <div className="flex items-center gap-1">
          <button
            aria-label="Edit headline"
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap [overflow-wrap:normal] min-h-6 rounded px-1.5 py-0.5 text-xs text-foreground-soft hover:bg-muted hover:text-foreground disabled:opacity-50"
            disabled={disabled}
            onClick={() =>
              setEditingKey((current) =>
                current === "headline" ? null : "headline",
              )
            }
            type="button"
          >
            <Pencil className="size-3" aria-hidden />
            Edit
          </button>
          {diff.headline.before ? (
            <button
              aria-label="Use base headline"
              className="inline-flex items-center gap-1 min-h-6 rounded px-1.5 py-0.5 text-xs text-foreground-soft hover:bg-muted hover:text-foreground disabled:opacity-50"
              disabled={disabled}
              onClick={() => {
                setEditingKey(null);
                onChange(updateHeadlineInDraft(draft, diff.headline!.before));
              }}
              type="button"
            >
              <RotateCcw className="size-3" aria-hidden />
              Use base
            </button>
          ) : null}
        </div>
      </div>
      {diff.headline.before ? (
        <p className="text-xs text-foreground-muted line-through decoration-foreground-muted/60">
          {diff.headline.before}
        </p>
      ) : null}
      {editingKey === "headline" ? (
        <InlineTextEditor
          disabled={disabled}
          label="Edit headline text"
          onCancel={() => setEditingKey(null)}
          onSave={(next) => onChange(updateHeadlineInDraft(draft, next))}
          value={diff.headline.after}
        />
      ) : (
        <p className="text-foreground">
          {diff.headline.after || "Headline cleared"}
        </p>
      )}
      {reviewLine("headline", diff.headline.after)}
    </section>
  ) : null;
}

interface ResumeDiffSummaryProps {
  diff: ResumeBaseDiff;
  highlightedFieldId: string | null;
  disabled: boolean;
  setEditingKey: Dispatch<SetStateAction<string | null>>;
  onChange: (draft: ResumeDraft) => void;
  draft: ResumeDraft;
  editingKey: string | null;
  reviewLine: (fieldId: string, text: string) => ReactNode;
}

export function ResumeDiffSummary({
  diff,
  highlightedFieldId,
  disabled,
  setEditingKey,
  onChange,
  draft,
  editingKey,
  reviewLine,
}: ResumeDiffSummaryProps) {
  return diff.summary ? (
    <section
      className={cn(
        "grid gap-1.5 border-t border-(--surface-panel-border) pt-2.5 first:border-t-0 first:pt-0",
        highlightedFieldId === `${diff.summary.sectionId}:text` &&
          "rounded-(--radius-field) ring-1 ring-ring p-1.5",
      )}
      data-diff-field={`${diff.summary.sectionId}:text`}
      data-diff-section="summary"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-foreground-muted">
          Summary
        </span>
        <div className="flex items-center gap-1">
          <button
            aria-label="Edit summary"
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap [overflow-wrap:normal] min-h-6 rounded px-1.5 py-0.5 text-xs text-foreground-soft hover:bg-muted hover:text-foreground disabled:opacity-50"
            disabled={disabled}
            onClick={() =>
              setEditingKey((current) =>
                current === "summary" ? null : "summary",
              )
            }
            type="button"
          >
            <Pencil className="size-3" aria-hidden />
            Edit
          </button>
          {diff.summary.before ? (
            <button
              aria-label="Use base summary"
              className="inline-flex items-center gap-1 min-h-6 rounded px-1.5 py-0.5 text-xs text-foreground-soft hover:bg-muted hover:text-foreground disabled:opacity-50"
              disabled={disabled}
              onClick={() => {
                setEditingKey(null);
                onChange(
                  updateSummaryInDraft(
                    draft,
                    diff.summary!.sectionId,
                    diff.summary!.before,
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
      {diff.summary.before ? (
        <p className="rounded-(--radius-field) bg-muted/35 px-2 py-1 text-xs leading-relaxed text-foreground-muted">
          <span className="font-medium">Base:</span> {diff.summary.before}
        </p>
      ) : null}
      {editingKey === "summary" ? (
        <InlineTextEditor
          disabled={disabled}
          label="Edit summary text"
          multiline
          onCancel={() => setEditingKey(null)}
          onSave={(next) =>
            onChange(updateSummaryInDraft(draft, diff.summary!.sectionId, next))
          }
          value={diff.summary.after}
        />
      ) : (
        <p className="leading-relaxed text-foreground">
          {diff.summary.after || "Summary cleared"}
        </p>
      )}
      {reviewLine(`${diff.summary.sectionId}:text`, diff.summary.after)}
    </section>
  ) : null;
}
