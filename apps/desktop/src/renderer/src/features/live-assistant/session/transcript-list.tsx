import { LIVE_MISSING_SOUND, type LiveTranscriptLine } from "@nestor/contracts";
import { formatTime } from "@renderer/lib/format-date";
import { SpeakerEdit } from "./speaker-edit";
import { memo, useEffect, useRef } from "react";
import { cva } from "class-variance-authority";

const speakerVariants = cva("font-semibold", {
  variants: {
    speaker: { me: "text-foreground-soft", them: "text-primary" },
  },
});

/** The call so far, newest at the bottom, following new lines. */
export function TranscriptList(props: {
  lines: readonly LiveTranscriptLine[];
  /** What the other side is called while no name is known. */
  other: string;
  empty: string;
  speakerName?: string | null | undefined;
  captions?: Partial<Record<LiveTranscriptLine["speaker"], string>> | undefined;
}) {
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    // History starts at the summary. Only the live transcript follows speech.
    const pane = list.current?.parentElement;
    if (pane && props.captions) pane.scrollTop = pane.scrollHeight;
  }, [props.lines.at(-1)?.id, props.captions]);
  if (props.lines.length === 0 && !props.captions?.me && !props.captions?.them)
    return <p className="text-sm text-muted-foreground">{props.empty}</p>;
  return (
    <ol
      ref={list}
      className="grid gap-4 popup-short:*:block popup-short:[&>li>div]:mr-1.5 popup-short:[&>li>div]:inline popup-short:[&_time]:hidden"
      aria-label="Transcript"
    >
      <FinishedLines lines={props.lines} other={props.other} />
      {(["me", "them"] as const).map((speaker) =>
        props.captions?.[speaker] ? (
          <li
            key={speaker}
            className="grid gap-1 text-(length:--text-small) leading-5 text-muted-foreground"
          >
            <Speaker
              speaker={speaker}
              name={
                speaker === "them" ? (props.speakerName ?? props.other) : "You"
              }
            />
            <em>{props.captions[speaker]}</em>
          </li>
        ) : null,
      )}
    </ol>
  );
}

// The lines array stays stable while the live captions change, and each
// finished line object stays the same, so a new line renders only itself.
const FinishedLines = memo(function FinishedLines(props: {
  lines: readonly LiveTranscriptLine[];
  other: string;
}) {
  return props.lines.map((line) => (
    <FinishedLine key={line.id} line={line} other={props.other} />
  ));
});

const FinishedLine = memo(function FinishedLine({
  line,
  other,
}: {
  line: LiveTranscriptLine;
  other: string;
}) {
  if (line.engine === LIVE_MISSING_SOUND)
    return (
      <li className="text-(length:--text-small) leading-5 text-muted-foreground">
        {line.text}
      </li>
    );
  return (
    <li
      className="grid scroll-mt-14 gap-1 rounded-(--radius-button) text-(length:--text-small) leading-5 outline-none"
      data-place={line.id}
      data-speaker={line.speaker}
    >
      {/* The pencil never makes a row taller than one without it. */}
      <div className="flex min-h-5 items-center gap-1">
        <Speaker
          name={line.speaker === "me" ? "You" : nameOf(line, other)}
          speaker={line.speaker}
          at={line.startedAt}
        />
        {line.speaker === "them" ? (
          <SpeakerEdit line={line} other={other} />
        ) : null}
      </div>
      <span className="text-foreground">{line.text}</span>
    </li>
  );
});

const nameOf = ({ speakerName, engine }: LiveTranscriptLine, other: string) =>
  speakerName ??
  (engine.endsWith("· separated")
    ? other + " · separated, check wording"
    : other);

function Speaker({
  name,
  speaker,
  at,
}: {
  speaker: LiveTranscriptLine["speaker"];
  name: string;
  at?: string;
}) {
  const time = formatTime(at);
  return (
    <div className="flex items-baseline gap-2 text-xs">
      <span className={speakerVariants({ speaker })}>{name}</span>
      {time ? (
        <time
          dateTime={at}
          className="text-xs text-muted-foreground tabular-nums"
        >
          {time}
        </time>
      ) : null}
    </div>
  );
}
