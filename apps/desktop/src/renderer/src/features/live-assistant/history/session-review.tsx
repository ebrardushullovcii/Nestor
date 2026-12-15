import type { LiveSessionRecord } from "@nestor/contracts";
import { ReviewActions } from "./review-actions";
import { useReview } from "./use-history";
import { memo } from "react";
import { AssistantMarkdown } from "@renderer/components/assistant-markdown";
import { LIVE_INTERVIEWS } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { TranscriptList } from "../session/transcript-list";
import { TurnCard } from "../session/turn-card";
import { JobPicker } from "../session/job-picker";
import { NoteForm } from "./note-form";

function summaryAction(summary: LiveSessionRecord["summary"]) {
  if (summary?.pending) return "Summarizing…";
  if (summary?.error) return "Retry summary";
  return summary?.text ? "Regenerate" : "Generate summary";
}

function MeetingSummary({
  record,
  run,
}: {
  record: LiveSessionRecord;
  run: (action: () => Promise<unknown>) => void;
}) {
  const { summary, session } = record;
  if (
    !session.endedAt ||
    (!record.lines.length &&
      !record.notes.length &&
      !record.turns.some((turn) => turn.question))
  )
    return null;
  return (
    <section
      aria-label="Meeting summary"
      className="grid gap-2 border-y border-(--surface-panel-border) py-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Meeting summary</h3>
        <Button
          size="sm"
          variant="secondary"
          disabled={summary?.pending}
          onClick={() =>
            run(() => window.nestor.liveAssistant.summarize(session.id))
          }
        >
          {summaryAction(summary)}
        </Button>
      </div>
      {summary?.error ? (
        <p className="text-sm text-destructive" role="alert">
          {summary.error}
        </p>
      ) : null}
      {summary?.text ? <AssistantMarkdown content={summary.text} /> : null}
      <p className="text-xs text-muted-foreground">
        Summaries use your AI provider and include the full transcript,
        questions, notes and call context.
      </p>
    </section>
  );
}

const Answer = memo(TurnCard);
const Transcript = memo(TranscriptList);
function ReviewAnswers({ record }: { record: LiveSessionRecord }) {
  return (
    <section aria-label="Answers" className="grid gap-3">
      {record.turns.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No questions were answered.
        </p>
      ) : null}
      {record.turns.map((turn) => (
        <Answer key={turn.id} turn={turn} />
      ))}
    </section>
  );
}

/** One past call: its answers, notes and transcript, with export and delete. */
export function SessionReview(props: {
  sessionId: string;
  historyVersion: number;
}) {
  const { record, error, setError, reload, more, busy } = useReview(
    props.sessionId,
    props.historyVersion,
  );
  const run = (action: () => Promise<unknown>) => {
    setError(null);
    action().catch((reason: unknown) =>
      setError(reason instanceof Error ? reason.message : String(reason)),
    );
  };
  if (!record)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {error ? (
          <Button variant="outline" onClick={reload}>
            Retry loading call
          </Button>
        ) : (
          "Loading call…"
        )}
      </p>
    );
  return (
    <article
      className="grid min-w-0 content-start gap-4 rounded-(--radius-panel) border border-(--surface-panel-border) bg-(--surface-panel) p-5 [overflow-wrap:anywhere]"
      aria-label={record.session.title}
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold text-foreground">
          {record.session.title}
        </h2>
        <ReviewActions sessionId={props.sessionId} run={run} />
      </header>
      <CallType session={record.session} />
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {record.session.context ? (
        <p className="text-sm text-muted-foreground">
          {record.session.context}
        </p>
      ) : null}
      {record.session.endedAt ? (
        <JobPicker
          job={record.session.job ?? null}
          select={(job) =>
            run(() =>
              window.nestor.liveAssistant.linkJob({
                sessionId: props.sessionId,
                jobId: job?.id ?? null,
              }),
            )
          }
        />
      ) : null}
      <MeetingSummary record={record} run={run} />
      <ReviewContent record={record} busy={busy} more={more} reload={reload} />
    </article>
  );
}

function CallType({ session }: { session: LiveSessionRecord["session"] }) {
  return session.interview ? (
    <p className="text-sm text-muted-foreground">
      {LIVE_INTERVIEWS[session.interview]}
    </p>
  ) : null;
}

function ReviewContent({
  record,
  busy,
  more,
  reload,
}: { record: LiveSessionRecord } & Pick<
  ReturnType<typeof useReview>,
  "busy" | "more" | "reload"
>) {
  return (
    <>
      <ReviewAnswers record={record} />
      {record.turns.length < record.session.turnCount ? (
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => more("turns")}
        >
          Load more answers
        </Button>
      ) : null}
      <section aria-label="Notes" className="grid gap-2">
        <h3 className="text-sm font-semibold text-foreground">Notes</h3>
        <ul className="grid gap-1 text-sm">
          {record.notes.map((note) => (
            <li key={note.id}>{note.body}</li>
          ))}
        </ul>
        <NoteForm sessionId={record.session.id} onAdded={reload} />
      </section>
      <section aria-label="Transcript" className="grid gap-2">
        <h3 className="text-sm font-semibold text-foreground">Transcript</h3>
        <Transcript lines={record.lines} empty="Nothing was transcribed." />
        {record.lines.length < record.session.lineCount ? (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => more("lines")}
          >
            Load more transcript
          </Button>
        ) : null}
      </section>
    </>
  );
}
