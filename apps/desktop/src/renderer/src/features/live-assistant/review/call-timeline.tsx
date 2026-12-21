import { interviewTimeline } from "@nestor/live-assistant";
import type { LiveSessionRecord, LiveTurn } from "@nestor/contracts";
import { useEffect, useMemo, useState } from "react";
import { AssistantMarkdown } from "@renderer/components/assistant-markdown";
import { Button } from "@renderer/components/ui/button";
import { CopyMessage } from "../answering/copy-message";
import { LoadingNote } from "../shell/loading-note";

type Exchange = ReturnType<typeof interviewTimeline>[number];
const clock = new Intl.DateTimeFormat(undefined, { timeStyle: "medium" });
function Time({ at }: { at: string }) {
  return (
    <time
      dateTime={at}
      className="text-xs font-normal tabular-nums text-muted-foreground"
    >
      {clock.format(new Date(at))}
    </time>
  );
}

function promptText(turn: LiveTurn) {
  return (
    turn.question ||
    turn.heard ||
    (turn.trigger === "screenshot" ? "Screenshot" : "Attached image")
  );
}

function Response({ turn, paired }: { turn: LiveTurn; paired: boolean }) {
  const skipped = turn.status === "skipped";
  return (
    <div className="grid min-w-0 gap-1.5 rounded-lg bg-(--surface-muted) p-3">
      <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
        {skipped ? "AI skipped" : "AI suggestion"} <Time at={turn.createdAt} />
        {turn.answer && !skipped ? (
          <CopyMessage text={turn.answer} kind="reply" />
        ) : null}
      </div>
      {!paired || turn.sentAs === "edited" ? (
        <p className="text-foreground-soft">
          <span className="font-medium">
            {turn.sentAs === "edited" ? "Edited prompt" : "Prompt"}
          </span>{" "}
          · {promptText(turn)}
        </p>
      ) : null}
      {turn.answer ? <AssistantMarkdown content={turn.answer} /> : null}
      {turn.status === "failed" ? (
        <p className="text-destructive">Answer failed</p>
      ) : null}
      {turn.status === "cancelled" ? <p>Stopped before completion</p> : null}
      {skipped && !turn.answer ? <p>No answer needed</p> : null}
    </div>
  );
}

function ExchangeCard({ entry }: { entry: Exchange }) {
  const first = entry.them[0];
  const reply = entry.me[0];
  return (
    <li className="grid min-w-0 gap-3 border-b border-(--surface-panel-border) py-4 first:pt-1 last:border-0">
      {first ? (
        <div className="grid gap-1">
          <h3 className="flex items-center gap-2 text-xs font-semibold text-primary">
            {first.speakerName &&
            entry.them.every((line) => line.speakerName === first.speakerName)
              ? first.speakerName + " said"
              : "They said"}{" "}
            <Time at={first.startedAt} />
          </h3>
          <p className="font-medium">
            {entry.them
              .map((l) =>
                l.speakerName &&
                entry.them.some(
                  (line) => line.speakerName !== first.speakerName,
                )
                  ? l.speakerName + " · " + l.text
                  : l.text,
              )
              .join(" ")}
          </p>
        </div>
      ) : null}
      {entry.ai.map((turn) => (
        <Response key={turn.id} turn={turn} paired={!!first} />
      ))}
      {reply ? (
        <div className="grid gap-1">
          <h3 className="flex items-center gap-2 text-xs font-semibold">
            You said <Time at={reply.startedAt} />
          </h3>
          <p>{entry.me.map((l) => l.text).join(" ")}</p>
        </div>
      ) : null}
    </li>
  );
}

const pageSize = 20;
/** Independently paged answers and transcript cannot be safely zipped.
 * Only fetch the complete record on explicit timeline access for long calls. */
export function InterviewTimeline({ record }: { record: LiveSessionRecord }) {
  const { id, lineCount, turnCount } = record.session;
  const complete =
    record.lines.length >= lineCount && record.turns.length >= turnCount;
  const [full, setFull] = useState<LiveSessionRecord | null>(null);
  const [failed, setFailed] = useState(false);
  const [limit, setLimit] = useState(pageSize);
  useEffect(() => {
    if (complete || failed) return;
    let active = true;
    void window.nestor.liveAssistant.getSession(id).then(
      (result) => {
        if (!active) return;
        if (result) setFull(result);
        else setFailed(true);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [id, complete, failed]);
  const data = complete ? record : full;
  const entries = useMemo(() => (data ? interviewTimeline(data) : []), [data]);
  if (!data)
    return failed ? (
      <Button variant="outline" onClick={() => setFailed(false)}>
        Retry loading timeline
      </Button>
    ) : (
      <LoadingNote>Loading timeline…</LoadingNote>
    );
  if (!entries.length)
    return (
      <p className="text-sm text-muted-foreground">
        No speech or AI replies were saved for this call.
      </p>
    );
  return (
    <section aria-label="Interview timeline" className="grid gap-3">
      <p className="text-xs text-muted-foreground">
        Each exchange shows what you said after the other person started
        speaking.
      </p>
      <ol className="grid min-w-0 text-sm leading-relaxed">
        {entries.slice(0, limit).map((entry) => (
          <ExchangeCard key={entry.id} entry={entry} />
        ))}
      </ol>
      {entries.length > limit ? (
        <Button
          size="sm"
          variant="outline"
          onClick={() => setLimit((n) => n + pageSize)}
        >
          Show more exchanges
        </Button>
      ) : null}
    </section>
  );
}
