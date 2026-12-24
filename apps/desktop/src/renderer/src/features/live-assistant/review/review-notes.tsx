import type { LiveSessionRecord } from "@nestor/contracts";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { NoteForm } from "./note-form";
import { SIDE_TITLE } from "./next-round";

const TEXT =
  "whitespace-pre-wrap text-(length:--text-small) leading-5 text-foreground";

/** The person's own words: from before the call, during it and afterwards. */
export function ReviewNotes(props: {
  record: LiveSessionRecord;
  reload: () => void;
}) {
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
