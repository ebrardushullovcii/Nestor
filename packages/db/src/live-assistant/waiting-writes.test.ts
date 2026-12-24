import { DatabaseSync } from "node:sqlite";
import type {
  LiveSession,
  LiveTranscriptLine,
  LiveTurn,
} from "@nestor/contracts";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";

import { createLiveAssistantStore } from "./live-assistant-store";

const folder = mkdtempSync(path.join(os.tmpdir(), "nestor-live-writes-"));
afterEach(() => {
  vi.useRealTimers();
  rmSync(folder, { recursive: true, force: true });
});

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

const line = (seq: number): LiveTranscriptLine => ({
  id: `l${seq}`,
  sessionId: "s1",
  seq,
  speaker: "them",
  text: `line ${seq}`,
  startedAt: session.startedAt,
  endedAt: session.startedAt,
  utteranceId: "voice-1",
  engine: "test",
  engineMs: 5,
});

const turn = (seq: number): LiveTurn => ({
  id: `t${seq}`,
  sessionId: "s1",
  seq,
  trigger: "suggestion",
  question: `q${seq}`,
  utteranceId: "voice-1",
  heard: `heard ${seq}`,
  sentAs: "edited",
  attachments: [],
  answer: "",
  status: "streaming",
  error: null,
  model: "m",
  reasoningEffort: "low",
  createdAt: session.startedAt,
  firstTokenMs: null,
  totalMs: null,
});

test("keeps what a call writes, in order, while another program holds the file", () => {
  vi.useFakeTimers();
  const filePath = path.join(folder, "live-assistant.sqlite");
  const store = createLiveAssistantStore({ filePath });
  const lasting: boolean[] = [];
  store.watchSaving((lasts) => lasting.push(lasts));
  store.insertSession(session);
  store.appendLine(line(1));

  const other = new DatabaseSync(filePath);
  other.exec("BEGIN IMMEDIATE");
  store.appendLine(line(2));
  store.insertTurn(turn(1));
  vi.advanceTimersByTime(1_200);
  store.appendLine(line(3));
  store.setSessionStatus("s1", "paused", null);
  // Reading goes on meanwhile.
  expect(store.readRecord("s1")?.lines).toHaveLength(1);
  expect(lasting).toEqual([]);
  vi.advanceTimersByTime(5_000);
  expect(lasting).toEqual([true]);
  other.exec("ROLLBACK");
  vi.advanceTimersByTime(300);
  expect(lasting).toEqual([true, false]);
  const record = store.readRecord("s1");
  expect(record?.lines.map(({ seq }) => seq)).toEqual([1, 2, 3]);
  expect(record?.turns).toHaveLength(1);
  expect(record?.session.status).toBe("paused");

  // The app closes before the file is free: one last try.
  other.exec("BEGIN IMMEDIATE");
  store.appendLine(line(4));
  other.exec("ROLLBACK");
  store.close();
  other.close();
  vi.useRealTimers();
  const again = createLiveAssistantStore({ filePath });
  expect(again.readRecord("s1")?.lines).toHaveLength(4);
  again.close();
});
