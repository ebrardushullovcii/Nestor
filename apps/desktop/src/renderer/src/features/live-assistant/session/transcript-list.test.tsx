// @vitest-environment jsdom
import type { LiveTranscriptLine } from "@nestor/contracts";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { TranscriptList } from "./transcript-list";

afterEach(cleanup);

const line: LiveTranscriptLine = {
  id: "line-1",
  sessionId: "call",
  seq: 1,
  speaker: "them",
  text: "Where would you start?",
  startedAt: "2026-12-15T09:12:00Z",
  endedAt: "2026-12-15T09:12:03Z",
  engine: "test",
  engineMs: 120,
};

test("live captions keep the speaker label and only finished lines show a time", () => {
  const { rerender } = render(
    <TranscriptList
      empty="Waiting"
      lines={[line]}
      captions={{ me: "I would" }}
    />,
  );
  const [first, second] = screen.getAllByRole("listitem");
  if (!first || !second) throw new Error("Missing speaker row");
  expect(within(first).getByText("Them")).toBeDefined();
  expect(first.querySelector("time")?.dateTime).toBe(line.startedAt);
  expect(within(second).getByText("You")).toBeDefined();
  expect(second.querySelector("time")).toBeNull();
  rerender(
    <TranscriptList
      empty="Waiting"
      lines={[
        line,
        {
          ...line,
          id: "line-2",
          seq: 2,
          speaker: "me",
          text: "I would start here.",
        },
      ]}
      captions={{}}
    />,
  );
  expect(screen.queryByText("I would")).toBeNull();
  expect(screen.getByRole("list").querySelectorAll("time")).toHaveLength(2);
});
