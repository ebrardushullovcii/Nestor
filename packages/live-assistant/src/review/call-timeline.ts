import type {
  LiveSessionRecord,
  LiveTranscriptLine,
  LiveTurn,
} from "@nestor/contracts";

interface Exchange {
  id: string;
  at: string;
  them: LiveTranscriptLine[];
  ai: LiveTurn[];
  me: LiveTranscriptLine[];
}

function exchange(id: string, at: string): Exchange {
  return { id, at, them: [], ai: [], me: [] };
}

/** Audio lanes finish independently. Use capture times, keeping a multi-clip
 * utterance together even when the microphone overlaps it. */
function speech(lines: LiveSessionRecord["lines"]) {
  const groups: Exchange[] = [];
  const byId = new Map<string, Exchange>();
  let current: Exchange | undefined;
  const sorted = [...lines].sort(
    (a, b) =>
      Date.parse(a.startedAt) - Date.parse(b.startedAt) || a.seq - b.seq,
  );
  for (const line of sorted) {
    if (line.speaker === "them") {
      const previous = line.utteranceId && byId.get(line.utteranceId);
      if (previous) {
        previous.them.push(line);
        continue;
      }
      current = exchange("speech-" + line.id, line.startedAt);
      if (line.utteranceId) byId.set(line.utteranceId, current);
      groups.push(current);
    } else if (!current) {
      current = exchange("speech-" + line.id, line.startedAt);
      groups.push(current);
    }
    current[line.speaker].push(line);
  }
  return { groups, byId };
}

// Old sessions have no stable speech reference. Never guess between repeated
// questions or assign a typed prompt to a speaker based on its timestamp.
function legacyIndex(groups: Exchange[]) {
  const unique = new Map<string, Exchange | null>();
  for (const group of groups) {
    const line = group.them[0];
    if (!line || line.utteranceId) continue;
    const text = line.text.trim();
    unique.set(text, unique.has(text) ? null : group);
  }
  return unique;
}

/**
 * What they asked Nestor themselves, or no line is known for. What they said
 * after it goes under it, so that the times only ever go on.
 */
function between(groups: Exchange[], turn: LiveTurn) {
  const entry = exchange("turn-" + turn.id, turn.createdAt);
  entry.ai.push(turn);
  const at = Date.parse(turn.createdAt);
  const index = groups.findLastIndex((group) => Date.parse(group.at) <= at);
  const before = groups[index];
  if (before) {
    const later = before.me.findIndex(
      (line) => Date.parse(line.startedAt) > at,
    );
    if (later >= 0) entry.me = before.me.splice(later);
  }
  groups.splice(index + 1, 0, entry);
}

export function interviewTimeline(
  record: Pick<LiveSessionRecord, "lines" | "turns">,
) {
  const { groups, byId } = speech(record.lines);
  const legacy = legacyIndex(groups);
  for (const turn of record.turns) {
    const match = turn.utteranceId
      ? byId.get(turn.utteranceId)
      : legacy.get(turn.heard?.trim() ?? "");
    if (match) match.ai.push(turn);
    else between(groups, turn);
  }
  return groups;
}
