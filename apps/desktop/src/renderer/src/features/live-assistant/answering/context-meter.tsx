import type { LiveAnswerContext } from "@nestor/contracts";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";

/** How much of the answer model's live window the last request used. */
type Usage = { chars: number; limit: number };
/** Past 1 while a summary is still being written. */
const windowShare = ({ chars, limit }: Usage) => chars / limit;
/** From 70% a summary is prepared, so the meter turns to a warning. */
export const nearing = (usage: Usage) => windowShare(usage) >= 0.7;

const percent = (usage: Usage) => Math.round(windowShare(usage) * 100) + "%";
const thousands = (chars: number) => Math.round(chars / 1000) + "k";

function ContextRing({ usage }: { usage: Usage }) {
  const r = 5;
  const length = 2 * Math.PI * r;
  const filled = Math.min(windowShare(usage), 1);
  return (
    <svg viewBox="0 0 14 14" className="size-3.5 -rotate-90" aria-hidden>
      <circle
        cx="7"
        cy="7"
        r={r}
        fill="none"
        stroke="currentColor"
        strokeOpacity="0.25"
        strokeWidth="2"
      />
      <circle
        cx="7"
        cy="7"
        r={r}
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeDasharray={length}
        strokeDashoffset={length * (1 - filled)}
      />
    </svg>
  );
}

/** The ring, and the share once it nears the limit (always when `full`). */
export function ContextMeter({ usage, full }: { usage: Usage; full: boolean }) {
  return (
    <>
      <ContextRing usage={usage} />
      {full || nearing(usage) ? (
        <span className="tabular-nums">{percent(usage)}</span>
      ) : null}
    </>
  );
}

export function WindowCount({ usage }: { usage: Usage }) {
  const near = nearing(usage);
  return (
    <div className="grid gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <span>Call history</span>
        <span
          className={
            "tabular-nums " +
            (near ? "text-(--warning-text)" : "text-muted-foreground")
          }
        >
          {thousands(usage.chars)} / {thousands(usage.limit)} characters ·{" "}
          {percent(usage)}
        </span>
      </div>
      <div
        aria-hidden
        className="h-1 overflow-hidden rounded-full bg-(--border)"
      >
        <div
          className={
            "h-full rounded-full " +
            (near ? "bg-(--warning-text)" : "bg-primary")
          }
          style={{ width: Math.min(windowShare(usage), 1) * 100 + "%" }}
        />
      </div>
      {usage.chars > usage.limit ? (
        <p className="text-xs text-muted-foreground">
          Over the limit while the summary is written. Up to{" "}
          {thousands(Math.round(usage.limit * 1.3))} is kept before the oldest
          part is left out.
        </p>
      ) : null}
    </div>
  );
}

/** Summarizes the older part now instead of waiting for the limit. */
export function SummarizeNow({ context }: { context: LiveAnswerContext }) {
  const [note, setNote] = useState("");
  const busy = context.compaction?.state === "updating";
  const chars = context.last?.chars ?? 0;
  const run = () => {
    setNote("");
    window.nestor.liveAssistant
      .compactContext()
      .then(() => setNote("The next answer uses the summary once it’s ready."))
      .catch((reason: unknown) =>
        setNote(
          reason instanceof Error ? reason.message : "Couldn’t summarize.",
        ),
      );
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        size="xs"
        variant="outline"
        disabled={busy || chars < 4_000}
        pending={busy}
        onClick={run}
      >
        Summarize now
      </Button>
      <span role="status" className="text-xs text-muted-foreground">
        {note ||
          (chars < 4_000
            ? "Available once the call has more to summarize."
            : "")}
      </span>
    </div>
  );
}
