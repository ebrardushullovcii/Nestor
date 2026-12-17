import { useState, type FormEvent } from "react";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";

/** Adds a note to a past call. */
export function NoteForm(props: { sessionId: string; onAdded: () => void }) {
  const [body, setBody] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!body.trim()) return;
    void window.nestor.liveAssistant
      .addNote({ sessionId: props.sessionId, body })
      .then(() => {
        setBody("");
        props.onAdded();
      });
  };
  return (
    <form className="flex gap-2" onSubmit={submit}>
      <Input
        aria-label="New note"
        placeholder="Add a note"
        value={body}
        onChange={(event) => setBody(event.target.value)}
      />
      <Button
        type="submit"
        size="sm"
        variant="secondary"
        disabled={!body.trim()}
      >
        Add
      </Button>
    </form>
  );
}
