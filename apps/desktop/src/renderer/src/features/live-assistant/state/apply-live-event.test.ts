import type {
  LiveAssistantState,
  LiveSession,
  LiveTranscriptLine,
  LiveTurn,
} from "@nestor/contracts";
import { LiveAssistantSettingsSchema } from "@nestor/contracts";
import { describe, expect, test } from "vitest";
import { applyLiveEvent, initialViewState } from "./apply-live-event";

const session: LiveSession = {
  id: "s1",
  status: "active",
  title: "Call",
  context: "",
  startedAt: "2026-12-14T10:00:00.000Z",
  endedAt: null,
  lineCount: 0,
  turnCount: 0,
};
const line: LiveTranscriptLine = {
  id: "l1",
  sessionId: "s1",
  seq: 0,
  speaker: "them",
  text: "Why this role?",
  startedAt: session.startedAt,
  endedAt: session.startedAt,
  engine: "hex",
  engineMs: 270,
};
const turn: LiveTurn = {
  id: "t1",
  sessionId: "s1",
  seq: 0,
  trigger: "detected_question",
  question: "Why this role?",
  heard: "Why this role?",
  sentAs: null,
  attachments: [],
  answer: "",
  status: "streaming",
  error: null,
  model: "m",
  reasoningEffort: "low",
  createdAt: session.startedAt,
  firstTokenMs: null,
  totalMs: null,
};
const base: LiveAssistantState = {
  settings: LiveAssistantSettingsSchema.parse({}),
  status: {
    transcription: { ready: true, label: "hex", detail: null },
    answer: { ready: true, label: "m", detail: null },
    hotkeyConflicts: [],
  },
  session,
  lines: [],
  turns: [],
  suggestions: [],
};

describe("applyLiveEvent", () => {
  test("live context survives pause, clears on end and ignores stale reports", () => {
    const context = {
      sessionId: session.id,
      posting: true,
      resume: false,
      prep: false,
      summaries: false,
    };
    const report = { type: "answer-context", context } as const;
    let view = applyLiveEvent(initialViewState(base), report);
    view = applyLiveEvent(view, {
      type: "session",
      session: { ...session, status: "paused" },
    });
    expect(view.answerContext).toEqual(context);
    view = applyLiveEvent(view, { type: "session", session: null });
    expect(view.answerContext).toBeNull();
    view = applyLiveEvent(view, {
      type: "session",
      session: { ...session, id: "next" },
    });
    expect(applyLiveEvent(view, report)).toBe(view);
  });
  test("a streamed turn builds from deltas and is replaced when it finishes", () => {
    let view = initialViewState(base);
    view = applyLiveEvent(view, { type: "line", line });
    view = applyLiveEvent(view, { type: "turn", turn });
    view = applyLiveEvent(view, {
      type: "turn-delta",
      turnId: "t1",
      text: "I build ",
    });
    view = applyLiveEvent(view, {
      type: "turn-delta",
      turnId: "t1",
      text: "tools.",
    });
    expect(view.turns[0]?.answer).toBe("I build tools.");
    view = applyLiveEvent(view, {
      type: "turn",
      turn: { ...turn, answer: "I build tools.", status: "done" },
    });
    expect(view.turns).toHaveLength(1);
    expect(view.turns[0]?.status).toBe("done");
    expect(view.lines).toEqual([line]);
  });

  test("a new call clears the last call's lines, suggestions and lanes; another call's events are ignored", () => {
    let view = applyLiveEvent(initialViewState(base), { type: "line", line });
    const suggestion = { id: "g1", text: "Why?", heardAt: session.startedAt };
    view = applyLiveEvent(view, {
      type: "suggestions",
      suggestions: [suggestion],
    });
    expect(view.suggestions).toEqual([suggestion]);
    view = applyLiveEvent(view, {
      type: "lane",
      lane: { speaker: "them", state: "busy", pending: 0, detail: null },
    });
    view = applyLiveEvent(view, {
      type: "session",
      session: { ...session, id: "s2" },
    });
    expect(view.lines).toEqual([]);
    expect(view.suggestions).toEqual([]);
    expect(view.lanes).toEqual({});
    expect(applyLiveEvent(view, { type: "line", line }).lines).toEqual([]);
  });

  test("pausing keeps the call's transcript", () => {
    const view = applyLiveEvent(
      applyLiveEvent(initialViewState(base), { type: "line", line }),
      {
        type: "session",
        session: { ...session, status: "paused" },
      },
    );
    expect(view.lines).toHaveLength(1);
    expect(view.session?.status).toBe("paused");
  });
});

test("only silence preserves a speaker during a live draft", () => {
  let view = initialViewState(base);
  const meeting = (speaker: string | null, mixed = false) => {
    view = applyLiveEvent(view, {
      type: "meeting",
      meeting: { title: "Meet", detail: null, sharing: false, speaker, mixed },
    });
  };
  const caption = (text: string) => {
    view = applyLiveEvent(view, { type: "caption", speaker: "them", text });
  };
  meeting("Sam");
  caption("Could you");
  meeting(null);
  caption("Could you explain");
  expect(view.captionSpeaker).toBe("Sam");
  meeting("Alex");
  expect(view.captionSpeaker).toBeNull();
  caption("");
  caption("What if");
  expect(view.captionSpeaker).toBe("Alex");
  meeting(null, true);
  expect(view.captionSpeaker).toBeNull();
  caption("");
  expect(view.captionSpeaker).toBeUndefined();
});
