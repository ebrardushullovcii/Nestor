import type { ResumeDraft } from "@nestor/contracts";
import { WriterSources } from "./resume-review-sources";
import type { ActiveProposalItem } from "./resume-review-proposals";
import { useRef, useState, type FormEvent } from "react";

export function useResumeReviewEditing({
  draft,
  disabled,
  regenerating,
  props,
}: {
  draft: ResumeDraft;
  disabled: boolean;
  regenerating: boolean;
  props: {
    onRegenerateWithNote: (
      note: string,
    ) => Promise<boolean | void> | boolean | void;
  };
}) {
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [highlightedFieldId, setHighlightedFieldId] = useState<string | null>(
    null,
  );
  const [note, setNote] = useState("");
  const noteInput = useRef<HTMLTextAreaElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const editorKeyForProposal = (item: ActiveProposalItem): string | null => {
    if (item.kind === "headline") return "headline";
    if (item.kind === "summary") return "summary";
    if (item.kind === "entry_summary" && item.entryId)
      return `entry-summary:${item.entryId}`;
    if (item.kind === "entry_bullet" && item.bulletId)
      return `bullet:${item.bulletId}`;
    return null;
  };
  const jumpToProposal = (item: ActiveProposalItem, openEditor = false) => {
    const nextEditKey = openEditor ? editorKeyForProposal(item) : null;
    if (nextEditKey) setEditingKey(nextEditKey);
    setHighlightedFieldId(item.fieldId);
    const container = scrollContainerRef.current;
    if (!container) return;
    const candidates =
      container.querySelectorAll<HTMLElement>("[data-diff-field]");
    for (const node of candidates) {
      const exact = node.dataset.diffField === item.fieldId;
      const list = node.dataset.diffFields?.split(" ") ?? [];
      if (exact || list.includes(item.fieldId)) {
        node.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
        break;
      }
    }
  };
  const reviewLine = (fieldId: string, text: string) => (
    <WriterSources
      review={draft.writerReview}
      fieldId={fieldId}
      text={text}
      disabled={disabled || regenerating}
      onRevise={(passage) => {
        setNote(
          (current) =>
            `${current.trim() ? current.trim() + "\n" : ""}Revise “${passage}” — `,
        );
        noteInput.current?.focus();
      }}
    />
  );

  const submitNote = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = note.trim();
    if (!trimmed || disabled || regenerating) return;
    void Promise.resolve(props.onRegenerateWithNote(trimmed)).then((ok) => {
      if (ok !== false) setNote("");
    });
  };

  return {
    editingKey,
    setEditingKey,
    highlightedFieldId,
    note,
    setNote,
    noteInput,
    scrollContainerRef,
    editorKeyForProposal,
    jumpToProposal,
    reviewLine,
    submitNote,
  };
}
