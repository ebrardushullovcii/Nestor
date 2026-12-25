import {
  type LiveAnswerWindow,
  type LiveImageInput,
  type LiveTranscriptLine,
  type LiveTurn,
} from "@nestor/contracts";

/** One answered question with the pictures it is sent with again. */
export interface EarlierTurn {
  readonly turn: LiveTurn;
  /** None when they are gone, or the model doesn't take them. */
  readonly images: readonly LiveImageInput[];
}

/** The same with the transcript that came before it. */
export interface HistoryEntry extends EarlierTurn {
  readonly lines: readonly LiveTranscriptLine[];
}

/** Where live context starts: the first line and answer still sent. */
export interface Floor {
  readonly line: number;
  readonly turn: number;
}

interface Scope {
  readonly fromTurn: number;
  /** How far the live summary reaches, and its text. */
  readonly covered: Floor | undefined;
  readonly summary: string;
  /** A summary is being written; keep the whole call up to the hard cap. */
  readonly summarizing: boolean;
  /** Sized from the answer model's context window. */
  readonly limits: LiveAnswerWindow;
}

interface Read {
  readonly lines: readonly LiveTranscriptLine[];
  readonly turns: readonly EarlierTurn[];
}

/** 1,500 tokens for a picture, as OpenCode estimates, at four characters each. */
const PICTURE_CHARS = 6_000;

const beyond = (a: Floor, b: Floor) => a.line > b.line || a.turn > b.turn;
const lineSize = (line: LiveTranscriptLine) => line.text.length + 16;
const fileSize = ({ files = [] }: LiveTurn) =>
  files.reduce((sum, { text }) => sum + text.length, 0);
const turnSize = (turn: LiveTurn) =>
  turn.question.length + turn.answer.length + fileSize(turn) + 64;
const linesSize = (lines: readonly LiveTranscriptLine[]) =>
  lines.reduce((sum, line) => sum + lineSize(line), 0);
const entrySize = ({ turn, images, lines }: HistoryEntry) =>
  turnSize(turn) + images.length * PICTURE_CHARS + linesSize(lines);

/**
 * Groups lines under the answer they preceded. `seen` is the last line each
 * answer's own request saw, so a line keeps its place in every later request
 * and the prompt only grows at the end.
 */
function group(read: Read, seen: (turn: LiveTurn) => number) {
  let index = 0;
  const history = read.turns.map((earlier) => {
    const upTo = seen(earlier.turn);
    const start = index;
    while (index < read.lines.length && read.lines[index]!.seq <= upTo) index++;
    return { lines: read.lines.slice(start, index), ...earlier };
  });
  return { history, rest: read.lines.slice(index) };
}

type Grouped = ReturnType<typeof group>;

/**
 * The floor that leaves at most `keep` characters, dropping oldest first.
 * `writing`: the place of the first answer still being written. It stays, and so
 * does what follows, because a summary would not have its words.
 */
function trimmed(
  grouped: Grouped,
  { floor, keep, writing }: { floor: Floor; keep: number; writing: number },
): Floor {
  let total = size(grouped);
  let next = floor;
  for (const entry of grouped.history) {
    if (total <= keep || entry.turn.seq >= writing) return next;
    total -= entrySize(entry);
    const last = entry.lines.at(-1)?.seq ?? next.line - 1;
    next = { line: last + 1, turn: entry.turn.seq + 1 };
  }
  for (const line of grouped.rest) {
    if (total <= keep) return next;
    total -= lineSize(line);
    next = { ...next, line: line.seq + 1 };
  }
  return next;
}

/**
 * The call history sent with live answers. The start moves only when the
 * history outgrows the window, so consecutive questions reuse the provider's
 * prompt cache, as coding agents do with a whole session.
 */
export function createCallHistory(
  /** The place of the first answer still being written, or Infinity. */
  writing: () => number,
) {
  let sessionId = "";
  let floor: Floor = { line: 0, turn: 0 };
  // The summary sent stays fixed until the floor moves, like the history.
  let summary = "";
  // Asked for by hand: swap the summary in as soon as it is ready.
  let swapSoon = false;
  let last: { grouped: Grouped; floor: Floor; keep: number } | undefined;
  const seen = new Map<string, number>();
  const trim = (grouped: Grouped, floor: Floor, keep: number) =>
    trimmed(grouped, { floor, keep, writing: writing() });
  const seenBy = (lines: Read["lines"]) => (turn: LiveTurn) =>
    seen.get(turn.id) ??
    lines.findLast((line) => line.endedAt <= turn.createdAt)?.seq ??
    -1;
  const since = (read: Read, from: Floor): Read => ({
    lines: read.lines.filter((line) => line.seq >= from.line),
    turns: read.turns.filter(({ turn }) => turn.seq >= from.turn),
  });
  const reset = (id: string) => {
    sessionId = id;
    floor = { line: 0, turn: 0 };
    summary = "";
    swapSoon = false;
    last = undefined;
    seen.clear();
  };

  /** Where the floor moves when the history outgrows the window. */
  function moved(read: Read, scope: Scope, chars: number) {
    const order = seenBy(read.lines);
    const { covered } = scope;
    const fromSummary =
      covered && beyond(covered, floor)
        ? group(since(read, covered), order)
        : undefined;
    const { limits } = scope;
    const due = chars > limits.chars || swapSoon;
    if (fromSummary && due && size(fromSummary) <= limits.chars) {
      swapSoon = false;
      return covered!;
    }
    const limit = scope.summarizing ? limits.hardCap : limits.chars;
    return chars > limit
      ? trim(group(since(read, floor), order), floor, limits.keep)
      : floor;
  }

  return {
    /**
     * `read` is every completed answer from `fromTurn` and every line.
     * Returns what to send and, when the history nears the window, where the
     * next summary should end.
     */
    window(id: string, read: Read, scope: Scope) {
      if (id !== sessionId) reset(id);
      const before = floor;
      if (scope.fromTurn > floor.turn)
        floor = { ...floor, turn: scope.fromTurn };
      const order = seenBy(read.lines);
      floor = moved(read, scope, size(group(since(read, floor), order)));
      const grouped = group(since(read, floor), order);
      const chars = size(grouped);
      if (floor !== before) summary = scope.summary;
      last = { grouped, floor, keep: scope.limits.keep };
      // One summary per step: prepared once the history nears the window and
      // held until the oldest part actually leaves.
      const prepared = scope.covered && beyond(scope.covered, floor);
      const summarizeTo =
        chars > scope.limits.summarizeAt && !prepared
          ? trim(grouped, floor, scope.limits.keep)
          : undefined;
      return { ...grouped, floor, chars, summary, summarizeTo };
    },
    /** Records the last line an answer's request saw. */
    mark(turnId: string, lines: Read["lines"]) {
      seen.set(turnId, lines.at(-1)?.seq ?? -1);
    },
    /**
     * Asked for by hand: where a summary of the older half (at most down to
     * `keep`) should end. The next answer swaps it in once it is ready.
     */
    compactNow(id: string): Floor {
      const none = new Error("There is nothing older to shorten yet.");
      if (id !== sessionId || !last) throw none;
      const keep = Math.min(last.keep, size(last.grouped) / 2);
      const to = trim(last.grouped, last.floor, keep);
      if (!beyond(to, last.floor)) throw none;
      swapSoon = true;
      return to;
    },
  };
}

function size(grouped: Grouped) {
  return (
    grouped.history.reduce((sum, e) => sum + entrySize(e), 0) +
    linesSize(grouped.rest)
  );
}
