// @vitest-environment jsdom
import type { LiveSessionRecord } from "@nestor/contracts";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { InterviewTimeline } from "./call-timeline";

const timestamp = (i: number) => new Date(i * 1000).toISOString();
function record(): LiveSessionRecord {
  return {
    session: {
      id: "call",
      title: "Technical",
      context: "",
      status: "ended",
      startedAt: timestamp(0),
      endedAt: timestamp(100),
      lineCount: 42,
      turnCount: 1,
    },
    lines: Array.from({ length: 42 }, (_, i) => ({
      id: "l" + i,
      sessionId: "call",
      seq: i,
      speaker: i % 2 ? "me" : "them",
      text: "Speech " + i,
      startedAt: timestamp(i),
      endedAt: timestamp(i + 1),
      engine: "test",
      engineMs: 1,
      utteranceId: "u" + i,
    })),
    notes: [],
    turns: [
      {
        id: "ai",
        sessionId: "call",
        seq: 1,
        trigger: "suggestion",
        heard: "Speech 40",
        question: "Edited wording",
        answer: "Example AI reply",
        status: "done",
        sentAs: "edited",
        error: null,
        model: "test",
        reasoningEffort: "low",
        createdAt: timestamp(50),
        attachments: [],
        firstTokenMs: 5,
        totalMs: 22,
        utteranceId: "u40",
      },
    ],
  };
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
test("an independently paged archive gets a complete comparison with edited prompt and spoken reply", async () => {
  const full = record();
  const getSession = vi.fn().mockResolvedValue(full);
  vi.stubGlobal("nestor", { liveAssistant: { getSession } });
  render(
    <InterviewTimeline
      record={{ ...full, lines: full.lines.slice(0, 8), turns: [] }}
    />,
  );
  expect(getSession).toHaveBeenCalledWith("call");
  const more = await screen.findByRole("button", {
    name: "Show more exchanges",
  });
  expect(screen.queryByText("Speech 40")).toBeNull();
  fireEvent.click(more);
  const entry = within(screen.getByText("Speech 40").closest("li")!);
  expect(entry.getByText(/Edited wording/u)).toBeDefined();
  expect(entry.getByText("Example AI reply")).toBeDefined();
  expect(entry.getByText("Speech 41")).toBeDefined();
  expect(
    screen.queryByRole("button", { name: "Show more exchanges" }),
  ).toBeNull();
});
test("a complete call needs no extra request and an empty session reports no speech", () => {
  const full = record();
  render(
    <InterviewTimeline
      record={{
        ...full,
        session: { ...full.session, lineCount: 0, turnCount: 0 },
        lines: [],
        turns: [],
      }}
    />,
  );
  expect(screen.getByText(/No speech/u)).toBeDefined();
});
