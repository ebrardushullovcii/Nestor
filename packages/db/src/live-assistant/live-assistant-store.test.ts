import { DatabaseSync } from "node:sqlite";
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

describe("createLiveAssistantStore", () => {
  test("appends lines and turns, reads the tail oldest first and deletes with cascade", () => {
    const store = createLiveAssistantStore({
      filePath: path.join(tempFolder(), "live.sqlite"),
    });
    store.insertSession(session);
    const peaks = { captureMs: 45, queueMs: 829, decodeMs: 412 };
    const timing = { backend: "CPU", restarts: 1, ...peaks };
    store.appendLine({ ...line(0), timing });
    for (let seq = 1; seq < 5; seq += 1) store.appendLine(line(seq));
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
    expect(record?.lines[0]?.timing).toEqual(timing);
    expect(record?.lines[1]?.timing).toBeUndefined();
    expect(record?.lines[0]?.utteranceId).toBe("voice-1");
    expect(record?.session).toMatchObject({ lineCount: 5, turnCount: 1 });
    expect(record?.turns[0]).toMatchObject({
      utteranceId: "voice-1",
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

  test("speech terms follow the edited turn across restarts and call deletion", () => {
    const filePath = path.join(tempFolder(), "live.sqlite");
    const first = createLiveAssistantStore({ filePath });
    first.insertSession(session);
    first.insertTurn(turn(0));
    first.rememberSpeechTerm("t0", "Terraform");
    first.close();
    const reopened = createLiveAssistantStore({ filePath });
    try {
      expect(reopened.recentSpeechTerms()).toEqual(["Terraform"]);
      reopened.deleteSession("s1");
      expect(reopened.recentSpeechTerms()).toEqual([]);
    } finally {
      reopened.close();
    }
  });

  test("keeps settings and marks open sessions interrupted after a restart", () => {
    const filePath = path.join(tempFolder(), "live.sqlite");
    const first = createLiveAssistantStore({ filePath });
    const settings = first.readSettings();
    first.writeSettings({
      ...settings,
      afterCall: "every",
      autoRoles: false,
      autoCompare: true,
      questions: { ...settings.questions, mode: "manual" },
    });
    first.insertSession({ ...session, roundKey: "23:7" });
    first.close();

    const second = createLiveAssistantStore({ filePath });
    expect(second.readSettings()).toMatchObject({
      afterCall: "every",
      autoRoles: false,
      autoCompare: true,
      questions: { mode: "manual" },
    });
    expect(second.getSession("s1")?.roundKey).toBe("23:7");
    second.interruptOpenSessions("2026-12-01T11:00:00.000Z");
    expect(second.getSession("s1")).toMatchObject({
      status: "interrupted",
      endedAt: "2026-12-01T11:00:00.000Z",
    });
    expect(second.completedRounds().has("23:7")).toBe(false);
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
  } finally {
    store.close();
  }
});

test("older installs retain the previous summary provider until choosing Chat", () => {
  const filePath = path.join(tempFolder(), "live.sqlite");
  createLiveAssistantStore({ filePath }).close();
  const db = new DatabaseSync(filePath);
  const old = {
    answer: {
      model: "chat",
      summary: { model: "notes", providerId: "anthropic" },
    },
  };
  db.prepare("INSERT OR REPLACE INTO settings (id, value) VALUES (1, ?)").run(
    JSON.stringify(old),
  );
  db.close();
  const store = createLiveAssistantStore({ filePath });
  const settings = store.readSettings();
  expect(settings.answer.compaction).toMatchObject(old.answer.summary);
  store.writeSettings({
    ...settings,
    answer: { ...settings.answer, compaction: null },
  });
  expect(store.readSettings().answer.compaction).toBeNull();
  expect(store.readSettings().answer.summary).toMatchObject(old.answer.summary);
  store.close();
});
