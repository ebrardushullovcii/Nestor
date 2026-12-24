import { LIVE_CONTEXT_LIMIT } from "@nestor/contracts";
import { FileText } from "lucide-react";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { Field, FieldLabel } from "@renderer/components/ui/field";
import { Textarea } from "@renderer/components/ui/textarea";
import { cn } from "@renderer/lib/cn";

const LINK = /^https?:\/\/\S+$/i;

/** One box for anything about the call. Prep and live answers both read it. */
export function CallNotes(props: {
  value: string;
  change: (value: string) => void;
  /** Without a job this is all the AI has to go on, so it gets the room. */
  main: boolean;
}) {
  const { value, change, main } = props;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const link = value.trim();
  async function read() {
    setBusy(true);
    setError("");
    try {
      change(await window.nestor.liveAssistant.readLink(link));
    } catch {
      setError("Couldn’t read that page. Paste its text instead.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Field>
      <FieldLabel htmlFor="call-context">About this call</FieldLabel>
      <Textarea
        id="call-context"
        maxLength={LIVE_CONTEXT_LIMIT}
        className={cn("max-h-96", main ? "min-h-48" : "min-h-24")}
        value={value}
        disabled={busy}
        onChange={(event) => {
          setError("");
          change(event.target.value);
        }}
        placeholder={
          main
            ? "Paste a job description, a link, or notes about the meeting"
            : "Who are you meeting, and what will you talk about?"
        }
      />
      {LINK.test(link) ? (
        <div className="flex flex-wrap items-center gap-2 text-xs text-foreground-soft">
          <Button
            type="button"
            size="sm"
            variant="outline"
            pending={busy}
            disabled={busy}
            onClick={() => void read()}
          >
            <FileText />
            Read this page
          </Button>
          The AI can’t open links, so Nestor puts the page’s text here.
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </Field>
  );
}
