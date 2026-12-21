import { RoundProgress } from "./round-progress";
import { InterviewTimeline } from "./call-timeline";
import { ReviewHeader } from "./review-header";
import type { LiveSessionRecord } from "@nestor/contracts";
import { useReview } from "./use-history";
import { memo, useState } from "react";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { MeetingSummary } from "./meeting-summary";
import { useLiveValue } from "../state/live-store";

import { Button } from "@renderer/components/ui/button";
import { TranscriptList } from "../session/transcript-list";
import { TurnCard } from "../session/turn-card";
import { NoteForm } from "./note-form";
import { CALL_TAB, CALL_TABS } from "../shell/call-styles";
import { LoadingNote } from "../shell/loading-note";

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
        <Answer review key={turn.id} turn={turn} />
      ))}
    </section>
  );
}

/** One past call: its answers, notes and transcript, with export and delete. */
export function SessionReview(props: {
  sessionId: string;
  historyVersion: number;
  justEnded: boolean;
  onDelete: () => void;
  onLink: (session: LiveSessionRecord["session"]) => void;
}) {
  const auto = useLiveValue((view) => view.settings.autoSummary);
  const [tab, select] = useState<
    "Timeline" | "Transcript" | "Answers" | "Notes" | "Summary"
  >(props.justEnded ? (auto ? "Summary" : "Timeline") : "Transcript");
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
  if (!record) return <LoadingCall error={error} reload={reload} />;
  return (
    <article
      className="grid min-w-0 content-start gap-3 p-4 [overflow-wrap:anywhere]"
      aria-label={record.session.title}
    >
      <ReviewHeader
        session={record.session}
        run={run}
        onLink={props.onLink}
        onDelete={props.onDelete}
      />
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <SegmentedControl
        label="Review sections"
        value={tab}
        onValueChange={select}
        variant="tabs"
        className={`${CALL_TABS} -mx-4 w-[calc(100%+2rem)]`}
        segmentClassName={CALL_TAB}
        options={(
          ["Timeline", "Transcript", "Answers", "Notes", "Summary"] as const
        ).map((value) => ({ value, label: value }))}
      />
      {tab === "Timeline" ? <InterviewTimeline record={record} /> : null}
      <div hidden={tab !== "Summary"}>
        <RoundProgress key={record.session.id} record={record} />
      </div>
      {tab === "Summary" ? <MeetingSummary record={record} run={run} /> : null}
      <ReviewContent
        tab={tab}
        record={record}
        busy={busy}
        more={more}
        reload={reload}
      />
    </article>
  );
}

function ReviewContent({
  tab,
  record,
  busy,
  more,
  reload,
}: { tab: string; record: LiveSessionRecord } & Pick<
  ReturnType<typeof useReview>,
  "busy" | "more" | "reload"
>) {
  return (
    <>
      <div hidden={tab !== "Answers"}>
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
      </div>
      <div hidden={tab !== "Notes"}>
        <section aria-label="Notes" className="grid gap-2">
          <h3 className="sr-only">Notes</h3>
          <ul className="grid gap-1 text-sm">
            {record.notes.map((note) => (
              <li key={note.id}>{note.body}</li>
            ))}
          </ul>
          <NoteForm sessionId={record.session.id} onAdded={reload} />
        </section>
      </div>
      <div hidden={tab !== "Transcript"}>
        <section aria-label="Transcript" className="grid gap-2">
          <h3 className="sr-only">Transcript</h3>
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
      </div>
    </>
  );
}

function LoadingCall({
  error,
  reload,
}: {
  error: string | null;
  reload: () => void;
}) {
  if (!error)
    return (
      <LoadingNote className="text-sm text-muted-foreground">
        Loading call…
      </LoadingNote>
    );
  return (
    <p role="status" className="text-sm text-muted-foreground">
      <Button variant="outline" onClick={reload}>
        Retry loading call
      </Button>
    </p>
  );
}
