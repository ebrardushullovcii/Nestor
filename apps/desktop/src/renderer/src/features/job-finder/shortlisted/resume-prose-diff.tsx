import type { ResumeBaseDiff } from "./resume-diff-types";
import type { Dispatch, SetStateAction, ReactNode } from "react";
import { ResumeDiffHeadline, ResumeDiffSummary } from "./resume-diff-text";
import { ResumeEntryDiff } from "./resume-entry-diff";
import type { ResumeDraft } from "@nestor/contracts";

interface ResumeProseDiffProps {
  diff: ResumeBaseDiff;
  highlightedFieldId: string | null;
  disabled: boolean;
  setEditingKey: Dispatch<SetStateAction<string | null>>;
  onChange: (draft: ResumeDraft) => void;
  draft: ResumeDraft;
  editingKey: string | null;
  reviewLine: (fieldId: string, text: string) => ReactNode;
}

export function ResumeProseDiff({
  diff,
  highlightedFieldId,
  disabled,
  setEditingKey,
  onChange,
  draft,
  editingKey,
  reviewLine,
}: ResumeProseDiffProps) {
  return (
    <>
      {
        <ResumeDiffHeadline
          diff={diff}
          highlightedFieldId={highlightedFieldId}
          disabled={disabled}
          setEditingKey={setEditingKey}
          onChange={onChange}
          draft={draft}
          editingKey={editingKey}
          reviewLine={reviewLine}
        />
      }

      {
        <ResumeDiffSummary
          diff={diff}
          highlightedFieldId={highlightedFieldId}
          disabled={disabled}
          setEditingKey={setEditingKey}
          onChange={onChange}
          draft={draft}
          editingKey={editingKey}
          reviewLine={reviewLine}
        />
      }

      {
        <ResumeEntryDiff
          diff={diff}
          disabled={disabled}
          onChange={onChange}
          draft={draft}
          highlightedFieldId={highlightedFieldId}
          setEditingKey={setEditingKey}
          editingKey={editingKey}
          reviewLine={reviewLine}
        />
      }
    </>
  );
}
