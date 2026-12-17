import type { LiveTranscriptLine, LiveTurn } from "@nestor/contracts";
import { expect, test } from "vitest";
import { interviewTimeline } from "./call-timeline";

const at = (seq: number) => new Date(seq * 1000).toISOString();
function line(
  seq: number,
  speaker: "me" | "them",
  text: string,
  id?: string,
): LiveTranscriptLine {
  return {
    id: "line" + seq,
    sessionId: "s",
    seq,
    speaker,
    text,
    ...(id ? { utteranceId: id } : {}),
    startedAt: at(seq),
    endedAt: at(seq + 1),
    engine: "test",
    engineMs: 10,
  };
}
function turn(seq: number, heard: string | null, id?: string): LiveTurn {
  return {
    id: "turn" + seq,
    sessionId: "s",
    seq,
    trigger: heard ? "suggestion" : "typed",
    question: "private prompt",
    heard,
    sentAs: heard ? "edited" : null,
    ...(id ? { utteranceId: id } : {}),
    attachments: [],
    answer: "draft " + seq,
    status: "done",
    model: "m",
    reasoningEffort: "low",
    createdAt: at(seq),
    firstTokenMs: null,
    totalMs: null,
    error: null,
  };
}
test("capture order and original speech survive overlapping chunks, revisions and late sends", () => {
  const first = line(2, "them", "Tell me", "q");
  const reply = line(3, "me", "Sure.");
  const rest = line(4, "them", "about caching.", "q");
  const next = line(6, "them", "Next?", "r");
  const edited = turn(12, "Tell me…", "q");
  const ai = turn(7, "Next?", "r");
  const groups = interviewTimeline({
    lines: [
      rest,
      reply,
      first,
      next,
      line(8, "me", "My answer."),
      line(1, "me", "Hello."),
    ],
    turns: [ai, edited],
  });
  expect(groups).toHaveLength(3);
  expect(groups[0]?.me[0]?.text).toBe("Hello.");
  expect(groups[1]).toMatchObject({
    them: [first, rest],
    me: [reply],
    ai: [edited],
  });
  expect(groups[2]).toMatchObject({
    them: [next],
    ai: [ai],
    me: [{ text: "My answer." }],
  });
});
test("only unique verbatim old speech is linked, and missing sources never borrow other lines", () => {
  const lines = [
    line(1, "them", "Why?"),
    line(2, "them", "Why?"),
    line(3, "them", "What?"),
  ];
  const turns = [
    turn(4, "Why?"),
    turn(5, "What?"),
    turn(6, null),
    turn(7, "What?", "lost"),
  ];
  const groups = interviewTimeline({ lines, turns });
  expect(groups.map((g) => g.ai.map((t) => t.seq))).toEqual([
    [],
    [],
    [5],
    [4],
    [6],
    [7],
  ]);
  expect(groups.slice(3).every((g) => !g.them.length)).toBe(true);
  expect(interviewTimeline({ lines: [], turns: [] })).toEqual([]);
});
