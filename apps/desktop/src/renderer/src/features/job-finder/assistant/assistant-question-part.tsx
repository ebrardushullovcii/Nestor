import type { AssistantMessagePart } from "@nestor/contracts";
import { useState } from "react";
import type { AssistantPartActions } from "./assistant-part-actions";

export function QuestionPart(props: {
  part: Extract<AssistantMessagePart, { type: "question" }>;
  actions: AssistantPartActions;
}) {
  const { part } = props;
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const answer = async (value: string) => {
    if (saving || !value.trim()) return;
    setSaving(true);
    setError(false);
    try {
      await props.actions.onAnswer(part.questionId, value.trim());
    } catch {
      setError(true);
    } finally {
      setSaving(false);
    }
  };
  return (
    <div
      className="grid gap-2 rounded-(--radius-field) border border-(--control-border) px-3 py-2"
      data-assistant-question={part.questionId}
    >
      <span className="text-(length:--text-small) font-medium text-foreground">
        {part.prompt}
      </span>
      {part.status === "open" && part.options.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {part.options.map((option) => (
            <button
              className="rounded-(--radius-button) border border-(--control-border) px-2.5 py-1 text-xs text-foreground outline-none hover:bg-secondary focus-ring"
              key={option}
              disabled={saving}
              onClick={() => void answer(option)}
              type="button"
            >
              {option}
            </button>
          ))}
        </div>
      ) : null}
      {part.status === "open" && !part.options.length ? (
        <form
          className="grid min-w-0 gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void answer(draft);
          }}
        >
          <textarea
            aria-label={part.prompt}
            className="min-w-0 resize-y rounded-(--radius-field) border border-(--control-border) bg-background px-2 py-1.5 text-sm outline-none focus-ring"
            disabled={saving}
            maxLength={2000}
            onChange={(event) => setDraft(event.currentTarget.value)}
            placeholder="Your answer"
            rows={2}
            value={draft}
          />
          <button
            className="justify-self-end rounded-(--radius-button) bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground outline-none focus-ring disabled:opacity-50"
            disabled={!draft.trim() || saving}
            type="submit"
          >
            {saving ? "Sending…" : "Send answer"}
          </button>
        </form>
      ) : null}
      {error ? (
        <span role="alert">Couldn’t send this answer. Try again.</span>
      ) : null}
      {part.status === "answered" && part.answer ? (
        <span className="text-xs text-muted-foreground">
          Answered: {part.answer}
        </span>
      ) : null}
    </div>
  );
}
