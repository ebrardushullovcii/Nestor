import {
  LIVE_MISSING_SOUND,
  type LiveSessionRecord,
  type LiveTranscriptLine,
  type LiveTurn,
} from "@nestor/contracts";

/** One line of the call as the AI reads it. */
export interface CallRow {
  readonly speaker: LiveTranscriptLine["speaker"];
  readonly text: string;
}

/** The two sides are written down apart from each other, so their times decide the order. */
export const inOrder = (lines: LiveSessionRecord["lines"]) =>
  [...lines].sort(
    (a, b) =>
      Date.parse(a.startedAt) - Date.parse(b.startedAt) || a.seq - b.seq,
  );

export const isInterview = ({ job, interview }: LiveSessionRecord["session"]) =>
  !!job || (!!interview && interview !== "general");

/** Where sound is missing, the line itself says so. */
export function spokenRow(
  { engine, speaker, speakerName, text }: LiveTranscriptLine,
  interview: boolean,
): CallRow {
  if (engine === LIVE_MISSING_SOUND) return { speaker, text };
  const other =
    speakerName ?? (interview ? "Interviewer" : "Other participant");
  return { speaker, text: `${speaker === "me" ? "You" : other}: ${text}` };
}

/** Which sides were heard, so that nobody is blamed for a silent microphone. */
export function sidesRecorded(lines: LiveSessionRecord["lines"]) {
  const heard = new Set(
    lines
      .filter((line) => line.engine !== LIVE_MISSING_SOUND)
      .map((line) => line.speaker),
  );
  if (heard.size === 2) return "both sides";
  if (heard.has("me")) return "only the person";
  return heard.has("them") ? "only the others" : "nothing";
}

const typedOnly = (turn: LiveTurn) =>
  turn.trigger === "typed" && !turn.attachments.length && !turn.files?.length;

function failedAttempt(turn: LiveTurn | undefined, question: string) {
  return (
    turn?.status === "failed" &&
    !turn.answer &&
    typedOnly(turn) &&
    turn.question === question
  );
}

/** Keep the original attempts on disk and in exports. In Review a failed
 * text-only attempt immediately retried with the same words is one question. */
export function reviewTurns(turns: LiveSessionRecord["turns"]) {
  const result: LiveTurn[] = [];
  for (const turn of turns) {
    if (turn.status === "done" && turn.question && typedOnly(turn)) {
      while (failedAttempt(result.at(-1), turn.question)) result.pop();
    }
    result.push(turn);
  }
  return result;
}

/** Typed to Nestor during the call, never said to anyone. */
export const typedPrivately = ({ turns }: LiveSessionRecord) =>
  reviewTurns(turns)
    .filter((turn) => !turn.heard && turn.question)
    .map((t) => t.question);

/** Where they last began to speak again, so that a question stays with its reply. */
function lastQuestion(rows: readonly CallRow[]) {
  const at = rows.findLastIndex(
    ({ speaker }, i) => speaker === "them" && rows[i - 1]?.speaker === "me",
  );
  return at > rows.length / 2 ? at : rows.length;
}

const sizeOf = (rows: readonly CallRow[]) =>
  rows.reduce((size, { text }) => size + text.length, 0);

export function splitCall<Row extends CallRow>(
  rows: readonly Row[],
  limit: number,
): Row[][] {
  const parts: Row[][] = [];
  let part: Row[] = [];
  let size = 0;
  for (const row of rows) {
    if (part.length && size + row.text.length > limit) {
      const cut = lastQuestion(part);
      parts.push(part.slice(0, cut));
      part = part.slice(cut);
      size = sizeOf(part);
    }
    part.push(row);
    size += row.text.length;
  }
  return [...parts, part];
}

/** Shortens the longest texts until all fit together. The AI is told where. */
export function fitTexts(texts: Record<string, string>, limit: number) {
  const fitted = { ...texts };
  let room = limit;
  const shortest = Object.entries(texts).sort(
    ([, a], [, b]) => a.length - b.length,
  );
  shortest.forEach(([name, text], i) => {
    const share = Math.floor(room / (shortest.length - i));
    if (text.length > share)
      fitted[name] = text.slice(0, share) + "\n(The rest was cut off.)";
    room -= Math.min(text.length, share);
  });
  return fitted;
}
