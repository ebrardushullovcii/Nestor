import { useState, type FormEvent } from "react";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";

/** Adds a note to a past call. */
export function NoteForm(props: { sessionId: string; onAdded: () => void }) {
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy || !body.trim()) return;
    setBusy(true);
    setFailed(false);
    void window.nestor.liveAssistant
      .addNote({ sessionId: props.sessionId, body })
      .then(() => {
        setBody((current) => (current === body ? "" : current));
        props.onAdded();
      })
      .catch(() => setFailed(true))
      .finally(() => setBusy(false));
  };
  return (
    <form
      className="grid grid-cols-[1fr_auto] items-center gap-2"
      onSubmit={submit}
    >
      <Input
        maxLength={4000}
        aria-label="New note"
        placeholder="Add a note"
        value={body}
        onChange={(event) => setBody(event.target.value)}
      />
      <Button
        type="submit"
        size="field"
        pending={busy}
        variant="secondary"
        disabled={busy || !body.trim()}
      >
        Add note
      </Button>
      {failed ? (
        <p role="alert" className="col-span-full text-sm text-destructive">
          Couldn’t save the note. Try again.
        </p>
      ) : null}
    </form>
  );
}
