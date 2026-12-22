import type { LiveSession, LiveTranscriptLine } from "@nestor/contracts";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createLiveAssistantStore } from "./live-assistant-store";

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(path.join(os.tmpdir(), "nestor-live-overview-"));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const session: LiveSession = {
  id: "s1",
  status: "active",
  title: "Call",
  context: "",
  startedAt: "2026-12-01T10:00:00.000Z",
  endedAt: null,
  lineCount: 0,
  turnCount: 0,
};
const line: LiveTranscriptLine = {
  id: "l1",
  sessionId: "s1",
  seq: 0,
  speaker: "them",
  text: "Tell me about yourself.",
  startedAt: session.startedAt,
  endedAt: session.startedAt,
  utteranceId: "voice-1",
  engine: "test",
  engineMs: 5,
};

test("prep for a call without a job moves to the call it was written for", () => {
  const store = createLiveAssistantStore({
    filePath: path.join(folder, "live.sqlite"),
  });
  const turn = { question: "Who will be there?", answer: "Two engineers." };
  const { prepChat } = store;
  store.insertSession(session);
  prepChat.append(prepChat.ofCall(), turn);
  prepChat.keep(session.id);
  expect(prepChat.list(prepChat.ofCall())).toEqual([]);
  expect(prepChat.list(prepChat.ofCall(session.id))).toEqual([turn]);
  store.setSessionStatus(session.id, "ended", session.startedAt);
  store.deleteSession(session.id);
  expect(prepChat.list(prepChat.ofCall(session.id))).toEqual([]);
  store.close();
});

test("the overview names one need per finished call and forgets a deleted one", () => {
  const store = createLiveAssistantStore({
    filePath: path.join(folder, "live.sqlite"),
  });
  const end = "2026-12-01T10:30:00.000Z";
  const now = Date.parse("2026-12-03T10:00:00.000Z");
  const read = () => store.overview("2026-12-01T00:00:00.000Z", now);
  const needs = () => read().attention.map(({ call, need }) => [call.id, need]);
  store.insertSession({ ...session, interview: "technical" });
  store.appendLine(line);
  expect(needs()).toEqual([]);
  store.setSessionStatus("s1", "ended", end);
  expect(needs()).toEqual([["s1", "summary"]]);
  store.saveSummary("s1", "They liked it.", null);
  expect(needs()).toEqual([["s1", "follow-up"]]);
  store.interviews.saveFollowUp({ sessionId: "s1", text: "Thank you." });
  expect(needs()).toEqual([]);
  expect(store.readRecord("s1")?.followUp).toBe("Thank you.");
  expect(read().month).toEqual({ interviews: 1, minutes: 30, answers: 0 });
  store.deleteSession("s1");
  expect(read().month.interviews).toBe(0);
  store.close();
});
