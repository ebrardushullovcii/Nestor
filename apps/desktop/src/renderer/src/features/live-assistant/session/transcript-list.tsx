import type { LiveTranscriptLine } from "@nestor/contracts";
import { useEffect, useRef } from "react";

const SPEAKER_LABEL = { me: "You", them: "Them" } as const;

/** The call so far, newest at the bottom, following new lines. */
export function TranscriptList(props: {
  lines: readonly LiveTranscriptLine[];
  empty: string;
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
    <ol ref={list} className="grid gap-2" aria-label="Transcript">
      {props.lines.map((line) => (
        <li
          key={line.id}
          className="grid grid-cols-[3rem_1fr] gap-2 text-sm"
          data-speaker={line.speaker}
        >
          <span className="font-medium text-muted-foreground">
            {SPEAKER_LABEL[line.speaker]}
          </span>
          <span className="text-foreground">{line.text}</span>
        </li>
      ))}
      {(["me", "them"] as const).map((speaker) =>
        props.captions?.[speaker] ? (
          <li
            key={speaker}
            className="grid grid-cols-[3rem_1fr] gap-2 text-sm text-muted-foreground"
          >
            <span>{SPEAKER_LABEL[speaker]}</span>
            <em>{props.captions[speaker]}</em>
          </li>
        ) : null,
      )}
    </ol>
  );
}
