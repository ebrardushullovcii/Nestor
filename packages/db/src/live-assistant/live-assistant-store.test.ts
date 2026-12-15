import type {
  LiveSession,
  LiveTranscriptLine,
  LiveTurn,
} from "@nestor/contracts";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import { createLiveAssistantStore } from "./live-assistant-store";

const folders: string[] = [];

function tempFolder(): string {
  const folder = mkdtempSync(path.join(os.tmpdir(), "nestor-live-store-"));
  folders.push(folder);
  return folder;
}

afterEach(() => {
  for (const folder of folders.splice(0))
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
  engine: "test",
  engineMs: 5,
});

const turn = (seq: number): LiveTurn => ({
  id: `t${seq}`,
  sessionId: "s1",
  seq,
  trigger: "suggestion",
  question: `q${seq}`,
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

describe("createLiveAssistantStore", () => {
  test("appends lines and turns, reads the tail oldest first and deletes with cascade", () => {
    const store = createLiveAssistantStore({
      filePath: path.join(tempFolder(), "live.sqlite"),
    });
    store.insertSession(session);
    for (let seq = 0; seq < 5; seq += 1) store.appendLine(line(seq));
    store.insertTurn(turn(0));
    store.finishTurn({
      ...turn(0),
      answer: "done",
      status: "done",
      firstTokenMs: 10,
      totalMs: 20,
    });
    store.appendNote({
      id: "n1",
      sessionId: "s1",
      lineId: "l1",
      body: "note",
      createdAt: session.startedAt,
    });

    expect(
      store.readTail("s1", { lines: 2, turns: 5 }).lines.map((l) => l.seq),
    ).toEqual([3, 4]);
    const record = store.readRecord("s1");
    expect(record?.session).toMatchObject({ lineCount: 5, turnCount: 1 });
    expect(record?.turns[0]).toMatchObject({
      heard: "heard 0",
      sentAs: "edited",
      answer: "done",
      status: "done",
      totalMs: 20,
    });
    expect(record?.notes).toHaveLength(1);

    store.deleteSession("s1");
    expect(store.readRecord("s1")).toBeNull();
    expect(store.readTail("s1", { lines: 10, turns: 10 })).toEqual({
      lines: [],
      turns: [],
    });
    store.close();
  });

  test("keeps settings and marks open sessions interrupted after a restart", () => {
    const filePath = path.join(tempFolder(), "live.sqlite");
    const first = createLiveAssistantStore({ filePath });
    const settings = first.readSettings();
    first.writeSettings({
      ...settings,
      questions: { ...settings.questions, mode: "manual" },
    });
    first.insertSession(session);
    first.close();

    const second = createLiveAssistantStore({ filePath });
    expect(second.readSettings().questions.mode).toBe("manual");
    expect(second.interruptOpenSessions("2026-12-01T11:00:00.000Z")).toBe(1);
    expect(second.getSession("s1")).toMatchObject({
      status: "interrupted",
      endedAt: "2026-12-01T11:00:00.000Z",
    });
    second.close();
  });

  test("imports the retired workspace file once and leaves it unchanged", () => {
    const folder = tempFolder();
    const legacyFilePath = path.join(folder, "live-assistant-workspace.json");
    const legacy = JSON.stringify({
      activeSession: null,
      recentSessions: [
        {
          id: "old",
          status: "ended",
          startedAt: "2026-11-01T10:00:00.000Z",
          endedAt: "2026-11-01T10:30:00.000Z",
          targetContext: { label: "Old call" },
          transcriptSegments: [
            {
              id: "seg",
              source: "system_audio",
              text: "Why this role?",
              startedAt: "2026-11-01T10:01:00.000Z",
            },
          ],
          transcriptAnnotations: [
            {
              transcriptSegmentId: "seg",
              body: "good one",
              createdAt: "2026-11-01T10:02:00.000Z",
            },
          ],
          cueCards: [
            {
              question: "Why this role?",
              answerOutline: ["Growth"],
              createdAt: "2026-11-01T10:01:05.000Z",
            },
          ],
        },
      ],
    });
    writeFileSync(legacyFilePath, legacy);
    const filePath = path.join(folder, "live.sqlite");

    createLiveAssistantStore({ filePath, legacyFilePath }).close();
    const store = createLiveAssistantStore({ filePath, legacyFilePath });
    const record = store.readRecord("old");
    expect(record?.session).toMatchObject({
      title: "Old call",
      status: "ended",
      lineCount: 1,
      turnCount: 1,
    });
    expect(record?.lines[0]).toMatchObject({
      speaker: "them",
      text: "Why this role?",
    });
    expect(record?.turns[0]).toMatchObject({
      question: "Why this role?",
      answer: "- Growth",
    });
    expect(record?.notes[0]).toMatchObject({
      lineId: "old-l0",
      body: "good one",
    });
    store.deleteSession("old");
    store.close();
    const reopened = createLiveAssistantStore({ filePath, legacyFilePath });
    expect(reopened.listSessions()).toEqual([]);
    reopened.close();
    expect(readFileSync(legacyFilePath, "utf8")).toBe(legacy);
  });
});

test("prep chat survives reopening and clearing one job leaves other jobs alone", () => {
  const filePath = path.join(tempFolder(), "prep.sqlite");
  const first = { id: 1, title: "Engineer", company: "Acme" };
  const second = { ...first, id: 2 };
  const turn = { question: "What skills?", answer: "Design systems." };
  const initial = createLiveAssistantStore({ filePath });
  initial.prepChat.append(first, turn);
  initial.prepChat.append(second, { ...turn, answer: "Testing." });
  initial.close();
  const reopened = createLiveAssistantStore({ filePath });
  try {
    expect(reopened.prepChat.list(first)).toEqual([turn]);
    expect(reopened.prepChat.list({ ...first, company: "Other" })).toEqual([]);
    reopened.prepChat.clear(first);
    expect(reopened.prepChat.list(first)).toEqual([]);
    expect(reopened.prepChat.list(second)).toEqual([
      { ...turn, answer: "Testing." },
    ]);
    expect(reopened.listSessions()).toEqual([]);
  } finally {
    reopened.close();
  }
});

test("history filters before paging and reads bounded portions without truncating exports", () => {
  const store = createLiveAssistantStore({
    filePath: path.join(tempFolder(), "pages.sqlite"),
  });
  const job = { id: 42, company: "Zürich", title: "Engineer" };
  try {
    for (let i = 0; i < 32; i++)
      store.insertSession({ ...session, id: "s" + i, job, interview: "intro" });
    store.insertSession({ ...session, id: "zzz", title: "Unrelated" });
    const page = store.listSessions({ filter: "ZÜRICH", job, offset: 0 });
    expect(page).toHaveLength(26);
    const rest = store.listSessions({
      filter: "introduction",
      job,
      offset: 25,
    });
    expect(rest).toHaveLength(7);
    expect(new Set([...page.slice(0, 25), ...rest].map((s) => s.id)).size).toBe(
      32,
    );
    for (let i = 0; i < 125; i++) store.appendLine(line(i));
    for (let i = 0; i < 32; i++) store.insertTurn(turn(i));
    const first = store.readRecord("s1", { lines: 0, turns: 0 });
    expect(first?.lines).toHaveLength(100);
    expect(first?.turns).toHaveLength(20);
    const second = store.readRecord("s1", { lines: 100, turns: 20 });
    expect(second?.turns[0]?.seq).toBe(20);
    expect(second?.lines[0]?.seq).toBe(100);
    expect(store.readRecord("s1")?.lines).toHaveLength(125);
  } finally {
    store.close();
  }
});
