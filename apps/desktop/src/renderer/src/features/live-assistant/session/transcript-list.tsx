import { LIVE_MISSING_SOUND, type LiveTranscriptLine } from "@nestor/contracts";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { cva } from "class-variance-authority";
import { Pencil } from "lucide-react";
import { formatTime } from "@renderer/lib/format-date";
import { HintTip } from "@renderer/components/ui/tooltip";
import { Input } from "@renderer/components/ui/input";
import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";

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
  // The two sides are written down on their own, so one can come after what was said later.
  const lines = useMemo(
    () =>
      [...props.lines].sort(
        (a, b) => a.startedAt.localeCompare(b.startedAt) || a.seq - b.seq,
      ),
    [props.lines],
  );
  return lines.map((line) => (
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

/**
 * There once its line is pointed at or it has the focus; its place is always
 * kept. A 24px target that keeps the speaker line at its 20px height.
 */
function EditButton(props: { label: string; onClick: () => void }) {
  return (
    <HintTip content="Correct the speaker">
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label={props.label}
        className="-my-0.5 text-muted-foreground opacity-0 focus-visible:opacity-100 in-[li:hover]:opacity-100"
        onClick={props.onClick}
      >
        <Pencil />
      </Button>
    </HintTip>
  );
}

function SpeakerEdit(props: {
  line: LiveTranscriptLine;
  /** What stands there without a name. */
  other: string;
}) {
  const { line, other } = props;
  const [name, change] = useState<string>();
  const [error, fail] = useState(false);
  const [busy, pending] = useState(false);
  async function save() {
    if (name === undefined) return;
    pending(true);
    try {
      await window.nestor.liveAssistant.editSpeaker({
        sessionId: line.sessionId,
        lineId: line.id,
        name,
      });
      change(undefined);
    } catch {
      fail(true);
    } finally {
      pending(false);
    }
  }
  return (
    <>
      <EditButton
        label={"Correct speaker for " + line.text.slice(0, 64)}
        onClick={() => {
          fail(false);
          change(line.speakerName ?? "");
        }}
      />
      {name !== undefined ? (
        <Dialog
          open
          title="Correct speaker"
          size="sm"
          onClose={() => change(undefined)}
          initialFocus="first-focusable"
        >
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <p className="line-clamp-3 text-sm text-foreground-soft">
              {line.text}
            </p>
            <Input
              aria-label="Speaker name"
              maxLength={70}
              value={name}
              placeholder={other}
              onChange={(e) => change(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              Only this line changes. Clear the name to show “{other}”.
              Regenerate any earlier summary to update it.
            </p>
            {error ? (
              <p role="alert">Couldn’t save the speaker. Try a shorter name.</p>
            ) : null}
            <Button
              type="submit"
              size="sm"
              className="justify-self-end"
              pending={busy}
              disabled={name.trim() === (line.speakerName ?? "")}
            >
              Save speaker
            </Button>
          </form>
        </Dialog>
      ) : null}
    </>
  );
}
