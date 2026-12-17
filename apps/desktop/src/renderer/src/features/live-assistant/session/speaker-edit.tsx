import { useState } from "react";
import type { LiveTranscriptLine } from "@nestor/contracts";
import { Input } from "@renderer/components/ui/input";
import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import { Pencil } from "lucide-react";

export function SpeakerEdit({ line }: { line: LiveTranscriptLine }) {
  const [name, change] = useState<string>();
  const [error, fail] = useState(false);
  const [busy, pending] = useState(false);
  async function save() {
    if (name === undefined) return;
    pending(true);
    try {
      await window.nestor.liveAssistant.editSpeaker({
        sessionId: line.sessionId,
        lineId: line.id,
        name,
      });
      change(undefined);
    } catch {
      fail(true);
    } finally {
      pending(false);
    }
  }
  return (
    <>
      <button
        type="button"
        title="Correct speaker"
        aria-label={"Correct speaker for " + line.text.slice(0, 64)}
        className="rounded p-1 text-muted-foreground hover:bg-accent focus-ring"
        onClick={() => {
          fail(false);
          change(line.speakerName ?? "");
        }}
      >
        <Pencil className="size-3" />
      </button>
      {name !== undefined ? (
        <Dialog
          open
          title="Correct speaker"
          size="sm"
          onClose={() => change(undefined)}
          initialFocus="first-focusable"
        >
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <p className="line-clamp-3 text-sm text-foreground-soft">
              {line.text}
            </p>
            <Input
              aria-label="Speaker name"
              maxLength={70}
              value={name}
              placeholder="Them"
              onChange={(e) => change(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              Only this line changes. Clear the name to show Them. Regenerate
              any earlier summary to update it.
            </p>
            {error ? (
              <p role="alert">Couldn’t save the speaker. Try a shorter name.</p>
            ) : null}
            <Button
              type="submit"
              className="justify-self-end"
              pending={busy}
              disabled={name.trim() === (line.speakerName ?? "")}
            >
              Save speaker
            </Button>
          </form>
        </Dialog>
      ) : null}
    </>
  );
}
