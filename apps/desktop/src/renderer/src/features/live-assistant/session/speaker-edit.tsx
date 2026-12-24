import { HintTip } from "@renderer/components/ui/tooltip";
import { useState } from "react";
import type { LiveTranscriptLine } from "@nestor/contracts";
import { Input } from "@renderer/components/ui/input";
import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import { Pencil } from "lucide-react";

/**
 * There once its line is pointed at or it has the focus; its place is always
 * kept. A 24px target that keeps the speaker line at its 20px height.
 */
function EditButton(props: { label: string; onClick: () => void }) {
  return (
    <HintTip content="Correct the speaker">
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label={props.label}
        className="-my-0.5 text-muted-foreground opacity-0 focus-visible:opacity-100 in-[li:hover]:opacity-100"
        onClick={props.onClick}
      >
        <Pencil />
      </Button>
    </HintTip>
  );
}

export function SpeakerEdit(props: {
  line: LiveTranscriptLine;
  /** What stands there without a name. */
  other: string;
}) {
  const { line, other } = props;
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
      <EditButton
        label={"Correct speaker for " + line.text.slice(0, 64)}
        onClick={() => {
          fail(false);
          change(line.speakerName ?? "");
        }}
      />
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
              placeholder={other}
              onChange={(e) => change(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              Only this line changes. Clear the name to show “{other}”.
              Regenerate any earlier summary to update it.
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
