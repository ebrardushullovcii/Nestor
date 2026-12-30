import { useState, type KeyboardEvent } from "react";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";

interface InlineTextEditorProps {
  label: string;
  value: string;
  disabled: boolean;
  multiline?: boolean;
  onSave: (next: string) => void;
  onCancel: () => void;
}

export function InlineTextEditor(props: InlineTextEditorProps) {
  const [text, setText] = useState(props.value);
  const commit = () => {
    const trimmed = text.trim();
    if (trimmed) props.onSave(trimmed);
    props.onCancel();
  };
  const onKeyDown = (
    event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
  ) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      event.stopPropagation();
      commit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      props.onCancel();
    }
  };
  return (
    <div
      className="mt-1.5 grid gap-1.5"
      data-inline-diff-editor
      data-unsaved-text={
        text.trim() !== props.value.trim() ? "edited" : undefined
      }
    >
      {props.multiline ? (
        <textarea
          aria-label={props.label}
          autoFocus
          className="min-h-24 [field-sizing:content] w-full rounded-(--radius-field) border border-(--control-border) bg-card px-3 py-2 text-sm leading-relaxed text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
          disabled={props.disabled}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
          rows={3}
          value={text}
        />
      ) : (
        <Input
          aria-label={props.label}
          autoFocus
          className="h-9 text-sm"
          disabled={props.disabled}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
          value={text}
        />
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          disabled={props.disabled || text.trim().length === 0}
          onClick={commit}
          size="toolbar"
          type="button"
        >
          Save edit
        </Button>
        <Button
          disabled={props.disabled}
          onClick={props.onCancel}
          size="toolbar"
          type="button"
          variant="ghost"
        >
          Cancel
        </Button>
        <span className="ml-auto text-xs text-foreground-muted">
          Ctrl+Enter to save · Esc to cancel
        </span>
      </div>
    </div>
  );
}
