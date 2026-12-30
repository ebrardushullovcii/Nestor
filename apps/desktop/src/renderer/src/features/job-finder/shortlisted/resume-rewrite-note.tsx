import type { FormEvent, RefObject } from "react";
import type { ResumeDraft } from "@nestor/contracts";
import { Sparkles } from "lucide-react";
import { Button } from "@renderer/components/ui/button";

interface ResumeRewriteNoteProps {
  note: string;
  submitNote: (event: FormEvent) => void;
  draft: ResumeDraft;
  noteInput: RefObject<HTMLTextAreaElement | null>;
  disabled: boolean;
  regenerating: boolean;
  setNote: (note: string) => void;
}

export function ResumeRewriteNote({
  note,
  submitNote,
  draft,
  noteInput,
  disabled,
  regenerating,
  setNote,
}: ResumeRewriteNoteProps) {
  return (
    <form
      className="grid gap-2 border-t border-(--surface-panel-border) bg-background/60 px-3 pt-2 pb-3"
      data-rewrite-note-form
      data-unsaved-text={note.trim() ? "edited" : undefined}
      onSubmit={submitNote}
    >
      <label className="sr-only" htmlFor={`rewrite-note-${draft.id}`}>
        Describe the changes to your resume
      </label>
      <div className="grid min-w-0 items-center gap-1.5 @min-[24rem]/changes:grid-cols-[minmax(0,1fr)_auto]">
        <textarea
          ref={noteInput}
          rows={1}
          aria-label="Rewrite note"
          className="min-h-8 max-h-28 [field-sizing:content] min-w-0 resize-none rounded-(--radius-field) border border-(--control-border) bg-card px-2 py-1.5 text-xs text-foreground placeholder:text-foreground-soft focus:ring-1 focus:ring-ring"
          disabled={disabled || regenerating}
          id={`rewrite-note-${draft.id}`}
          onChange={(event) => setNote(event.target.value)}
          placeholder={`What should change? e.g. "mostly fine, just don't mention C++"`}
          value={note}
        />
        <Button
          disabled={disabled || regenerating || note.trim().length === 0}
          pending={regenerating}
          size="toolbar"
          type="submit"
          variant="outline"
        >
          <Sparkles aria-hidden />
          Revise draft
        </Button>
      </div>
    </form>
  );
}
