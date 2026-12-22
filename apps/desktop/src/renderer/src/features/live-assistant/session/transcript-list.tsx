import { LIVE_MISSING_SOUND, type LiveTranscriptLine } from "@nestor/contracts";
import { formatTime } from "@renderer/lib/format-date";
import { SpeakerEdit } from "./speaker-edit";
import { memo, useEffect, useRef } from "react";
import { cva } from "class-variance-authority";

const SPEAKER_LABEL = { me: "You", them: "Them" } as const;
const speakerVariants = cva("font-semibold", {
  variants: {
    speaker: { me: "text-foreground-soft", them: "text-primary" },
  },
});

/** The call so far, newest at the bottom, following new lines. */
export function TranscriptList(props: {
  lines: readonly LiveTranscriptLine[];
  empty: string;
  speakerName?: string | null | undefined;
  captions?: Partial<Record<keyof typeof SPEAKER_LABEL, string>> | undefined;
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
      <FinishedLines lines={props.lines} />
      {(["me", "them"] as const).map((speaker) =>
        props.captions?.[speaker] ? (
          <li
            key={speaker}
            className="grid gap-1 text-(length:--text-small) leading-5 text-muted-foreground"
          >
            <Speaker
              speaker={speaker}
              name={
                speaker === "them"
                  ? (props.speakerName ?? undefined)
                  : undefined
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
}) {
  return props.lines.map((line) => <FinishedLine key={line.id} line={line} />);
});

const FinishedLine = memo(function FinishedLine({
  line,
}: {
  line: LiveTranscriptLine;
}) {
  if (line.engine === LIVE_MISSING_SOUND)
    return (
      <li className="text-(length:--text-small) leading-5 text-muted-foreground">
        {line.text}
      </li>
    );
  return (
    <li
      className="grid gap-1 text-(length:--text-small) leading-5"
      data-speaker={line.speaker}
    >
      <div className="flex items-center gap-1">
        <Speaker
          name={
            line.speakerName ??
            (line.engine.endsWith("· separated")
              ? "Them · separated, check wording"
              : undefined)
          }
          speaker={line.speaker}
          at={line.startedAt}
        />
        {line.speaker === "them" ? <SpeakerEdit line={line} /> : null}
      </div>
      <span className="text-foreground">{line.text}</span>
    </li>
  );
});

function Speaker({
  name,
  speaker,
  at,
}: {
  speaker: LiveTranscriptLine["speaker"];
  name?: string | undefined;
  at?: string;
}) {
  const time = formatTime(at);
  return (
    <div className="flex items-baseline gap-2 text-xs">
      <span className={speakerVariants({ speaker })}>
        {name ?? SPEAKER_LABEL[speaker]}
      </span>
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
