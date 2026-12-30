import type { EntryBulletDiff } from "./resume-diff-types";
import type { Dispatch, SetStateAction, ReactNode } from "react";
import type { ResumeDraft } from "@nestor/contracts";
import { Pencil, RotateCcw, X } from "lucide-react";
import { cn } from "@renderer/lib/cn";
import {
  setBulletIncludedInDraft,
  updateBulletTextInDraft,
} from "./resume-diff-edits";
import { InlineTextEditor } from "./inline-diff-editor";

interface ResumeEntryDiffBulletProps {
  highlightedFieldId: string | null;
  item: EntryBulletDiff;
  disabled: boolean;
  onChange: (draft: ResumeDraft) => void;
  draft: ResumeDraft;
  setEditingKey: Dispatch<SetStateAction<string | null>>;
  editorKey: string;
  editingKey: string | null;
  reviewLine: (fieldId: string, text: string) => ReactNode;
}

export function ResumeEntryDiffBullet({
  highlightedFieldId,
  item,
  disabled,
  onChange,
  draft,
  setEditingKey,
  editorKey,
  editingKey,
  reviewLine,
}: ResumeEntryDiffBulletProps) {
  return (
    <div
      className={cn(
        "grid gap-1 border-t border-(--surface-panel-border)/60 pt-1.5",
        highlightedFieldId === item.bulletId &&
          "rounded-(--radius-field) ring-1 ring-ring p-1.5",
      )}
      data-diff-bullet={item.bulletId}
      data-diff-field={item.bulletId}
      key={item.bulletId}
    >
      <div className="flex items-center justify-between gap-1">
        <span className="text-xs font-medium text-foreground-muted">
          {item.kind === "added"
            ? "Added"
            : item.kind === "hidden"
              ? "Hidden"
              : "Edited"}
        </span>
        <div className="flex items-center gap-1">
          {item.kind === "hidden" ? (
            <button
              aria-label="Restore bullet"
              className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-xs text-foreground-soft hover:bg-muted hover:text-foreground disabled:opacity-50"
              disabled={disabled}
              onClick={() =>
                onChange(setBulletIncludedInDraft(draft, item, true))
              }
              type="button"
            >
              <RotateCcw className="size-3" aria-hidden />
              Restore
            </button>
          ) : (
            <>
              <button
                aria-label="Edit bullet"
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap [overflow-wrap:normal] rounded px-1 py-0.5 text-xs text-foreground-soft hover:bg-muted hover:text-foreground disabled:opacity-50"
                disabled={disabled}
                onClick={() =>
                  setEditingKey((current) =>
                    current === editorKey ? null : editorKey,
                  )
                }
                type="button"
              >
                <Pencil className="size-3" aria-hidden />
                Edit
              </button>
              {item.before ? (
                <button
                  aria-label="Use base bullet"
                  className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-xs text-foreground-soft hover:bg-muted hover:text-foreground disabled:opacity-50"
                  disabled={disabled}
                  onClick={() => {
                    setEditingKey(null);
                    onChange(updateBulletTextInDraft(draft, item, item.before));
                  }}
                  type="button"
                >
                  <RotateCcw className="size-3" aria-hidden />
                  Use base
                </button>
              ) : (
                <button
                  aria-label="Hide bullet"
                  className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-xs text-foreground-soft hover:bg-muted hover:text-foreground disabled:opacity-50"
                  disabled={disabled}
                  onClick={() => {
                    setEditingKey(null);
                    onChange(setBulletIncludedInDraft(draft, item, false));
                  }}
                  type="button"
                >
                  <X className="size-3" aria-hidden />
                  Hide
                </button>
              )}
            </>
          )}
        </div>
      </div>
      {item.before ? (
        <p className="whitespace-pre-line text-xs leading-relaxed text-foreground-muted">
          {item.before}
        </p>
      ) : null}
      {item.kind !== "hidden" ? (
        editingKey === editorKey ? (
          <InlineTextEditor
            disabled={disabled}
            label="Edit bullet text"
            multiline
            onCancel={() => setEditingKey(null)}
            onSave={(next) =>
              onChange(updateBulletTextInDraft(draft, item, next))
            }
            value={item.after}
          />
        ) : (
          <p className="leading-relaxed text-foreground">{item.after}</p>
        )
      ) : null}
      {item.kind !== "hidden" && reviewLine(item.bulletId, item.after)}
    </div>
  );
}
