import { interviewTimeline } from "@nestor/live-assistant";
import type { LiveSessionRecord } from "@nestor/contracts";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { hasInterviewer, heardLabel } from "../answering/asked-by";
import { CopyMessage } from "../answering/copy-message";
import { HeardQuestion } from "../answering/heard-question";
import { TurnCard } from "../session/turn-card";
import { clockTime } from "../shell/clock-time";
import { LoadingNote } from "../shell/loading-note";

type Exchange = ReturnType<typeof interviewTimeline>[number];
type Session = LiveSessionRecord["session"];

/** One name only when everyone who spoke here has that name. */
function speakerName({ them }: Exchange) {
  const name = them[0]?.speakerName;
  return them.every((line) => line.speakerName === name) ? name : undefined;
}

function spokenText({ them }: Exchange, name: string | undefined) {
  return them
    .map((line) =>
      !name && line.speakerName
        ? line.speakerName + ": " + line.text
        : line.text,
    )
    .join(" ");
}

function Theirs({ entry, session }: { entry: Exchange; session: Session }) {
  const first = entry.them[0];
  if (!first) return null;
  const name = speakerName(entry);
  const asked = entry.ai.some((turn) => turn.status !== "skipped");
  const text = spokenText(entry, name);
  return (
    <HeardQuestion
      label={
        asked
          ? heardLabel(name, hasInterviewer(session))
          : (name ?? "They") + " said"
      }
      at={first.startedAt}
      text={text}
      aside={<CopyMessage text={text} kind="question" reveal />}
    />
  );
}

function Mine({ entry }: { entry: Exchange }) {
  const first = entry.me[0];
  if (!first) return null;
  return (
    <div className="grid gap-0.5 text-(length:--text-small) leading-5">
      <p className="text-xs text-foreground-soft">
        <span className="font-semibold">You said</span>{" "}
        <time dateTime={first.startedAt} className="tabular-nums">
          {"· " + clockTime(first.startedAt)}
        </time>
      </p>
      <p>{entry.me.map((line) => line.text).join(" ")}</p>
    </div>
  );
}

function ExchangeCard({
  entry,
  session,
}: {
  entry: Exchange;
  session: Session;
}) {
  return (
    <li className="grid min-w-0 gap-3">
      <Theirs entry={entry} session={session} />
      {entry.ai.map((turn) => (
        <TurnCard
          key={turn.id}
          review
          turn={turn}
          asked={!!entry.them.length && turn.sentAs !== "edited"}
          interviewer={hasInterviewer(session)}
        />
      ))}
      <Mine entry={entry} />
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
        Retry loading the conversation
      </Button>
    ) : (
      <LoadingNote>Loading the conversation…</LoadingNote>
    );
  return (
    <section aria-label="Everything" className="grid gap-4">
      <ol className="grid min-w-0 gap-6">
        {entries.slice(0, limit).map((entry) => (
          <ExchangeCard key={entry.id} entry={entry} session={record.session} />
        ))}
      </ol>
      {entries.length > limit ? (
        <Button
          size="sm"
          variant="outline"
          className="justify-self-start"
          onClick={() => setLimit((n) => n + pageSize)}
        >
          Show more
        </Button>
      ) : null}
    </section>
  );
}
