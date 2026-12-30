import type { ResumeBaseDiff } from "./resume-diff-types";
import type { Dispatch, SetStateAction, ReactNode } from "react";
import { ResumeEntryDiffSummary } from "./resume-entry-diff-summary";
import { ResumeEntryDiffBullet } from "./resume-entry-diff-bullet";
import type { ResumeDraft } from "@nestor/contracts";
import { setEntryIncludedInDraft } from "./resume-diff-edits";

interface ResumeEntryDiffProps {
  diff: ResumeBaseDiff;
  disabled: boolean;
  onChange: (draft: ResumeDraft) => void;
  draft: ResumeDraft;
  highlightedFieldId: string | null;
  setEditingKey: Dispatch<SetStateAction<string | null>>;
  editingKey: string | null;
  reviewLine: (fieldId: string, text: string) => ReactNode;
}

export function ResumeEntryDiff({
  diff,
  disabled,
  onChange,
  draft,
  highlightedFieldId,
  setEditingKey,
  editingKey,
  reviewLine,
}: ResumeEntryDiffProps) {
  return diff.entries.length > 0 ? (
    <section
      className="grid gap-2.5 border-t border-(--surface-panel-border) pt-2.5 first:border-t-0 first:pt-0"
      data-diff-section="experience"
    >
      <span className="text-xs font-medium text-foreground-muted">
        Experience &amp; Projects
      </span>
      {diff.entries.map((group) => (
        <div
          className="grid gap-2 rounded-(--radius-field) border border-(--surface-panel-border)/80 bg-background/50 p-2"
          key={`${group.sectionId}:${group.entryId}`}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="truncate font-medium text-foreground">
                {group.title}
              </p>
              {group.subtitle ? (
                <p className="truncate text-xs text-foreground-muted">
                  {group.subtitle}
                </p>
              ) : null}
            </div>
            {group.hidden ? (
              <button
                aria-label={`Restore ${group.title}`}
                className="shrink-0 rounded px-1.5 py-0.5 text-xs text-foreground-soft hover:bg-muted hover:text-foreground disabled:opacity-50"
                disabled={disabled}
                onClick={() =>
                  onChange(
                    setEntryIncludedInDraft(
                      draft,
                      group.sectionId,
                      group.entryId,
                      true,
                    ),
                  )
                }
                type="button"
              >
                {group.sectionLabel === "Projects"
                  ? "Restore project"
                  : "Restore role"}
              </button>
            ) : null}
          </div>

          {group.hidden ? (
            <p className="text-xs text-foreground-soft">
              {group.hiddenReason ?? "Hidden from this tailored resume."}
            </p>
          ) : null}

          {
            <ResumeEntryDiffSummary
              group={group}
              highlightedFieldId={highlightedFieldId}
              disabled={disabled}
              setEditingKey={setEditingKey}
              onChange={onChange}
              draft={draft}
              editingKey={editingKey}
              reviewLine={reviewLine}
            />
          }

          {group.bulletChanges.map((item) => {
            const key = `bullet:${item.bulletId}`;
            return (
              <ResumeEntryDiffBullet
                highlightedFieldId={highlightedFieldId}
                item={item}
                disabled={disabled}
                onChange={onChange}
                draft={draft}
                setEditingKey={setEditingKey}
                key={item.bulletId}
                editorKey={key}
                editingKey={editingKey}
                reviewLine={reviewLine}
              />
            );
          })}
        </div>
      ))}
    </section>
  ) : null;
}
