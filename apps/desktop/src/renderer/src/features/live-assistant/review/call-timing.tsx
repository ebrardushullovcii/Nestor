import { LIVE_MISSING_SOUND, type LiveSessionRecord } from "@nestor/contracts";

const duration = (ms: number) =>
  ms < 1000 ? Math.round(ms) + " ms" : (ms / 1000).toFixed(2) + " s";

function timings(values: number[]) {
  const sorted = values.sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2
      ? sorted[middle]!
      : (sorted[middle - 1]! + sorted[middle]!) / 2;
  return sorted.length === 1
    ? duration(median)
    : duration(median) + " median · " + duration(sorted.at(-1)!) + " slowest";
}

/** Captioning and answering can overlap. Neither measures the whole wait. */
export function CallTiming({ record }: { record: LiveSessionRecord }) {
  const captions = record.lines.flatMap((line) =>
    line.speaker === "them" && line.engine !== LIVE_MISSING_SOUND
      ? [line.engineMs]
      : [],
  );
  const answers = record.turns.flatMap((turn) =>
    turn.status === "done" && turn.firstTokenMs !== null
      ? [turn.firstTokenMs]
      : [],
  );
  if (!captions.length && !answers.length) return null;
  return (
    <details className="text-xs leading-5 text-foreground-soft">
      <summary className="cursor-pointer w-fit font-medium">
        Call timing
      </summary>
      {captions.length ? (
        <p>Captions from their last audio chunk · {timings(captions)}</p>
      ) : null}
      {answers.length ? (
        <p>AI request to first text · {timings(answers)}</p>
      ) : null}
      <p>
        These times exclude pauses while Nestor waits for a question to finish.
      </p>
    </details>
  );
}
