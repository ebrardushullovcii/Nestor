import type { LiveSessionRecord } from "@nestor/contracts";
import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { hasInterviewer } from "../chat/asked-by";
import type { CallWorkspace } from "../workspace/use-call-workspace";
import { FollowUp } from "./follow-up";
import { JobRounds, NextRound } from "./job-rounds";
import { scrollPane } from "./question-in-view";
import { SIDE_TITLE } from "./section-titles";

const MARGIN = 16;

/** Stays beside a long page: at its top, or with its end in view when it is taller than the window. */
function useBeside() {
  const side = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = side.current;
    const pane = scrollPane(element);
    if (!element || !pane) return;
    const place = () => {
      const room = pane.clientHeight - element.offsetHeight - MARGIN;
      element.style.top = `${Math.min(MARGIN, room)}px`;
    };
    const sizes = new ResizeObserver(place);
    sizes.observe(element);
    sizes.observe(pane);
    return () => sizes.disconnect();
  }, []);
  return side;
}

/** Beside what there is to read: what to do now. */
export function ReviewSide(props: {
  record: LiveSessionRecord;
  nav: CallWorkspace["nav"];
  ready: boolean;
  reload: () => void;
}) {
  const { record, nav } = props;
  const { session } = record;
  const { job } = session;
  const side = useBeside();
  return (
    <div
      ref={side}
      className="grid content-start gap-5 @min-[54rem]/review:sticky [&>*+*]:border-t [&>*+*]:border-(--border-subtle) [&>*+*]:pt-3"
    >
      {job ? <NextRound job={job} nav={nav} /> : null}
      {hasInterviewer(session) && session.lineCount ? (
        <FollowUp record={record} ready={props.ready} />
      ) : null}
      <ReviewNotes record={record} reload={props.reload} />
      {job ? <JobRounds job={job} current={session.id} nav={nav} /> : null}
    </div>
  );
}

const TEXT =
  "whitespace-pre-wrap text-(length:--text-small) leading-5 text-foreground";

/** The person's own words: from before the call, during it and afterwards. */
function ReviewNotes(props: { record: LiveSessionRecord; reload: () => void }) {
  const { session, notes, reflection } = props.record;
  return (
    <section aria-label="Notes" className="grid gap-1.5">
      <h2 className={SIDE_TITLE}>Notes</h2>
      <NoteForm sessionId={session.id} onAdded={props.reload} />
      {notes.length || reflection ? (
        <ul className="mt-1 grid gap-3">
          {notes.map((note) => (
            <li key={note.id} className={TEXT}>
              {note.body}
            </li>
          ))}
          {reflection ? <Earlier {...reflection} /> : null}
        </ul>
      ) : null}
      {session.context ? (
        <Disclosure summary="From before the call" className="-ml-2">
          <p className={TEXT + " max-h-60 overflow-y-auto px-2"}>
            {session.context}
          </p>
        </Disclosure>
      ) : null}
    </section>
  );
}

/** Written when a call had its own two questions for this. */
function Earlier(props: { goal: string; result: string }) {
  return (
    <li className={TEXT}>
      <p className="text-xs leading-4 text-foreground-soft">Earlier note</p>
      {props.result ? <p>What went better: {props.result}</p> : null}
      {props.goal ? <p>Next time: {props.goal}</p> : null}
    </li>
  );
}

/** Adds a note to a past call. */
function NoteForm(props: { sessionId: string; onAdded: () => void }) {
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
        variant="soft"
        disabled={busy || !body.trim()}
      >
        Add
      </Button>
      {failed ? (
        <p role="alert" className="col-span-full text-sm text-destructive">
          Couldn’t save the note. Try again.
        </p>
      ) : null}
    </form>
  );
}
