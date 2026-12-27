import { interviewTimeline } from "@nestor/live-assistant";
import type { LiveSessionRecord } from "@nestor/contracts";
import { useMemo } from "react";
import { cn } from "@renderer/lib/cn";
import { formatTime } from "@renderer/lib/format-date";
import {
  hasInterviewer,
  heardLabel,
  heardLine,
  theySaid,
} from "../chat/asked-by";
import { CopyMessage } from "../chat/copy-message";
import { HeardQuestion } from "../chat/heard-question";
import { TurnCard } from "../chat/turn-card";
import { CallPictures, turnPictures } from "./call-picture";
import { answered, placesIn } from "./call-questions";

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

/** What someone said: plain text, so the questions and answers stand out. */
function Said(props: {
  /** Left out while the same person goes on. */
  label: string | null;
  at: string;
  text: string;
  copy?: boolean;
}) {
  const { label, at, text } = props;
  return (
    <div className="group/message grid gap-0.5 text-(length:--text-small) leading-5">
      {label ? (
        <p className="text-xs text-foreground-soft">
          <span className="font-semibold">{label}</span>{" "}
          <time dateTime={at} className="tabular-nums">
            {"· " + formatTime(at)}
          </time>
        </p>
      ) : null}
      <div className="flex items-start gap-1">
        <p className="max-w-[90ch] min-w-0">{text}</p>
        {props.copy ? <CopyMessage text={text} kind="question" reveal /> : null}
      </div>
    </div>
  );
}

function Theirs(props: {
  entry: Exchange;
  previous: Exchange | undefined;
  session: Session;
}) {
  const { entry, previous, session } = props;
  const first = entry.them[0];
  if (!first) return null;
  const name = speakerName(entry);
  const text = spokenText(entry, name);
  if (!answered(entry))
    return (
      <Said
        copy
        label={
          goesOn(entry, previous)
            ? null
            : theySaid(name, hasInterviewer(session))
        }
        at={first.startedAt}
        text={text}
      />
    );
  return (
    <HeardQuestion
      label={heardLabel({ speakerName: name }, hasInterviewer(session))}
      at={first.startedAt}
      text={text}
      aside={<CopyMessage text={text} kind="question" reveal />}
    />
  );
}

/** The same speaker's next words, with nothing in between. */
function goesOn(entry: Exchange, previous: Exchange | undefined) {
  return (
    !!previous?.them.length &&
    !previous.me.length &&
    !previous.ai.length &&
    speakerName(previous) === speakerName(entry)
  );
}

function ExchangeRow(props: {
  entry: Exchange;
  previous: Exchange | undefined;
  record: LiveSessionRecord;
}) {
  const { entry, previous, record } = props;
  const { session } = record;
  const mine = entry.me[0];
  return (
    <li
      data-place={placesIn(entry)}
      className={cn(
        "grid min-w-0 scroll-mt-14 gap-3 rounded-(--radius-button) outline-none",
        answered(entry)
          ? "py-3 first:pt-0"
          : goesOn(entry, previous) && "-mt-2",
      )}
    >
      <Theirs entry={entry} previous={previous} session={session} />
      {entry.ai.map((turn) => (
        <TurnCard
          key={turn.id}
          review
          turn={turn}
          line={heardLine(turn, entry.them) ?? entry.them[0]}
          asked={!!entry.them.length && turn.sentAs !== "edited"}
          interviewer={hasInterviewer(session)}
          saved={
            <CallPictures pictures={turnPictures(record.pictures, turn.id)} />
          }
        />
      ))}
      {mine ? (
        <Said
          label="You said"
          at={mine.startedAt}
          text={entry.me.map((line) => line.text).join(" ")}
        />
      ) : null}
    </li>
  );
}

/** The whole call in the order it happened. */
export function CallTimeline({ record }: { record: LiveSessionRecord }) {
  const entries = useMemo(() => interviewTimeline(record), [record]);
  return (
    <ol aria-label="Everything" className="grid min-w-0 gap-4">
      {entries.map((entry, index) => (
        <ExchangeRow
          key={entry.id}
          entry={entry}
          previous={entries[index - 1]}
          record={record}
        />
      ))}
    </ol>
  );
}
