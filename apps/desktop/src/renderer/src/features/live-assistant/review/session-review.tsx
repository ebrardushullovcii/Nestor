import type { LiveJobLink, LiveSessionRecord } from "@nestor/contracts";
import { CalendarPlus } from "lucide-react";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { hasInterviewer } from "../conversation/asked-by";
import { failureText } from "../shell/attempt";
import { CALL_TAB, CALL_TABS } from "../shell/call-styles";
import { LoadingNote } from "../shell/loading-note";
import { Conversation } from "./conversation";
import { FollowUp } from "./follow-up";
import { MeetingSummary } from "./meeting-summary";
import { NextTime } from "./next-time";
import { NoteForm } from "./note-form";
import { ReviewHeader } from "./review-header";
import { useReview } from "./use-history";

const TABS = ["Summary", "Conversation", "Notes"] as const;
/** One right edge for everything to read; what to press for the whole call ends under the page's own switch. */
const WIDTH = "max-w-[80ch]";
type Run = (action: () => Promise<unknown>) => void;

interface ReviewProps {
  sessionId: string;
  historyVersion: number;
  onDelete: () => void;
  onLink: (session: LiveSessionRecord["session"]) => void;
  addRound: (job: LiveJobLink) => void;
}

/** One past call: its summary and next steps, the conversation, and notes. */
export function SessionReview(props: ReviewProps) {
  const { record, error, setError, reload } = useReview(
    props.sessionId,
    props.historyVersion,
  );
  const run: Run = (action) => {
    setError(null);
    action().catch((reason: unknown) => setError(failureText(reason)));
  };
  if (!record) return <LoadingCall error={error} reload={reload} />;
  return (
    <article
      className="grid min-w-0 content-start gap-4 p-4 pr-2 [overflow-wrap:anywhere]"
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
      <ReviewTabs
        record={record}
        reload={reload}
        run={run}
        addRound={props.addRound}
      />
    </article>
  );
}

function ReviewTabs(props: {
  record: LiveSessionRecord;
  reload: () => void;
  run: Run;
  addRound: ReviewProps["addRound"];
}) {
  const { record, reload, run, addRound } = props;
  const [tab, select] = useState<(typeof TABS)[number]>("Summary");
  return (
    <>
      <div className={WIDTH}>
        <SegmentedControl
          label="Review sections"
          value={tab}
          onValueChange={select}
          variant="tabs"
          className={`${CALL_TABS} px-0`}
          segmentClassName={CALL_TAB}
          options={TABS.map((value) => ({ value, label: value }))}
        />
      </div>
      {/* Kept mounted, so an unsaved draft survives a look at the conversation. */}
      <div hidden={tab !== "Summary"} className={WIDTH}>
        <div className="grid gap-6">
          {record.session.lineCount ||
          record.session.turnCount ||
          record.summary?.text ? (
            <MeetingSummary record={record} run={run} />
          ) : (
            <p className="text-sm text-foreground-soft">
              No conversation was recorded. You can still add notes.
            </p>
          )}
          <NextSteps record={record} addRound={addRound} />
        </div>
      </div>
      {tab === "Conversation" ? (
        <div className={WIDTH}>
          <Conversation record={record} />
        </div>
      ) : null}
      <div hidden={tab !== "Notes"} className={WIDTH}>
        <section aria-label="Notes" className="grid gap-3">
          <NoteForm sessionId={record.session.id} onAdded={reload} />
          {record.notes.length ? (
            <ul className="grid gap-2 text-sm leading-6">
              {record.notes.map((note) => (
                <li
                  key={note.id}
                  className="whitespace-pre-wrap border-t border-(--border-subtle) pt-2"
                >
                  {note.body}
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      </div>
    </>
  );
}

/** What usually follows an interview. Nothing to do after a general call. */
function NextSteps(props: {
  record: LiveSessionRecord;
  addRound: ReviewProps["addRound"];
}) {
  const { record, addRound } = props;
  const { session } = record;
  if (!session.endedAt || !hasInterviewer(session)) return null;
  const { job } = session;
  return (
    <section aria-label="After the call" className="grid gap-4">
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-2 border-t border-(--border-subtle) pt-4">
        <h2 className="text-(length:--text-title) font-semibold text-(--text-headline)">
          After the call
        </h2>
        {job ? (
          <Button size="sm" variant="outline" onClick={() => addRound(job)}>
            <CalendarPlus />
            Prepare the next round
          </Button>
        ) : null}
      </div>
      {session.lineCount ? <FollowUp record={record} /> : null}
      <NextTime record={record} />
    </section>
  );
}

function LoadingCall(props: { error: string | null; reload: () => void }) {
  if (!props.error)
    return (
      <LoadingNote className="p-4 text-sm text-muted-foreground">
        Loading call…
      </LoadingNote>
    );
  return (
    <div role="alert" className="flex items-center gap-2 p-4 text-sm">
      {props.error}
      <Button size="sm" variant="outline" onClick={props.reload}>
        Retry
      </Button>
    </div>
  );
}
