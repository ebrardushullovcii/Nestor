import { LIVE_MISSING_SOUND } from "@nestor/contracts";
import { hasInterviewer, otherSide } from "../conversation/asked-by";
import { captionSpeaker } from "../state/apply-live-event";
import { useLiveValue } from "../state/live-store";
import { pausedNote } from "../session/hearing";
import { AudioSettings, useHearingProblem } from "../session/hearing-notice";

const SHOWN = 3;

/** The last lines, finished or still being said, newest at the bottom. */
function useRecentLines() {
  const lines = useLiveValue((view) => view.lines);
  const captions = useLiveValue((view) => view.captions);
  const speaker = useLiveValue(captionSpeaker);
  const other = otherSide(
    !!useLiveValue((view) => hasInterviewer(view.session)),
  );
  const spoken = (lines?.slice(-SHOWN) ?? []).map((line) => ({
    id: String(line.id),
    who:
      line.engine === LIVE_MISSING_SOUND
        ? ""
        : line.speaker === "me"
          ? "You"
          : (line.speakerName ?? other),
    text: line.text,
  }));
  if (captions?.me) spoken.push({ id: "me", who: "You", text: captions.me });
  if (captions?.them)
    spoken.push({ id: "them", who: speaker ?? other, text: captions.them });
  return spoken.slice(-SHOWN);
}

/** What was just said, or why there is nothing and what to do about it. */
export function RecentTranscript({ off }: { off: boolean }) {
  const lines = useRecentLines();
  const problem = useHearingProblem();
  const paused = useLiveValue((view) =>
    view.session?.status === "paused" ? pausedNote(view) : null,
  );
  return (
    <div className="call-popup grid gap-2 text-(length:--text-small) leading-5 [overflow-wrap:anywhere]">
      {lines.length ? (
        <ol
          aria-label="Latest transcript"
          className="reading-text grid gap-2 text-(length:--text-small) leading-5"
        >
          {lines.map(({ id, who, text }, index) => (
            <li
              key={id}
              // The newest line has the room; the ones before it say what led there.
              className={
                index === lines.length - 1
                  ? "line-clamp-8 popup-short:line-clamp-4"
                  : "line-clamp-2"
              }
            >
              <span className="font-semibold">{who}</span>{" "}
              <span className="text-foreground-soft">{text}</span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="text-(length:--text-small) text-foreground-soft">
          {off
            ? "Nestor isn’t listening: no audio source is on, or the speech model isn’t installed."
            : (paused ?? problem?.message ?? "Nothing said yet.")}
        </p>
      )}
      {off ? (
        <div>
          <AudioSettings>Open audio settings</AudioSettings>
        </div>
      ) : null}
    </div>
  );
}
