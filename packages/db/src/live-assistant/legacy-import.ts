import type {
  LiveSession,
  LiveTranscriptLine,
  LiveTurn,
} from "@nestor/contracts";
import { existsSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { lineValues, turnValues } from "./rows";
import { inTransaction } from "./schema";

/**
 * One-time copy of sessions kept by the retired workspace store
 * (`live-assistant-workspace.json` and its `.sqlite` sidecar). The old
 * files are only read; a receipt in `meta` stops a second import.
 */

const Segment = z.object({
  id: z.string(),
  source: z.string(),
  text: z.string().min(1),
  startedAt: z.string(),
  endedAt: z.string().nullable().default(null),
  engineKind: z.string().default("legacy"),
});
const Cue = z.object({
  question: z.string(),
  answerOutline: z.array(z.string()).default([]),
  expandedContent: z.string().nullable().default(null),
  createdAt: z.string(),
});
const ChatMessage = z.object({
  id: z.string(),
  role: z.enum(["user", "assistant"]),
  content: z.string().default(""),
  createdAt: z.string(),
  replyToMessageId: z.string().optional(),
});
const Annotation = z.object({
  transcriptSegmentId: z.string().nullable().default(null),
  body: z.string().min(1),
  createdAt: z.string(),
});
const LegacySession = z.object({
  id: z.string(),
  status: z.string(),
  startedAt: z.string(),
  endedAt: z.string().nullable().default(null),
  targetContext: z
    .object({ label: z.string().default("Call") })
    .passthrough()
    .default({}),
  transcriptSegments: z.array(Segment).default([]),
  transcriptAnnotations: z.array(Annotation).default([]),
  cueCards: z.array(Cue).default([]),
  chatConversation: z
    .object({ messages: z.array(ChatMessage).default([]) })
    .passthrough()
    .nullable()
    .default(null),
});
type LegacySession = z.infer<typeof LegacySession>;

const RECEIPT_KEY = "legacy_import";

function readLegacySessions(filePath: string): unknown[] {
  const sidecar = `${filePath}.sqlite`;
  if (existsSync(sidecar)) {
    const old = new DatabaseSync(sidecar, { readOnly: true });
    try {
      return old
        .prepare("SELECT value FROM live_sessions")
        .all()
        .map((row) => JSON.parse(String(row.value)) as unknown);
    } finally {
      old.close();
    }
  }
  if (!existsSync(filePath)) return [];
  const raw = JSON.parse(readFileSync(filePath, "utf8")) as {
    activeSession?: unknown;
    recentSessions?: unknown[];
  };
  return [raw.activeSession, ...(raw.recentSessions ?? [])].filter(Boolean);
}

function toSession(old: LegacySession): LiveSession {
  const ended = old.status === "ended" || old.status === "review_ready";
  return {
    id: old.id,
    status: ended ? "ended" : "interrupted",
    title: old.targetContext.label,
    context: "",
    startedAt: old.startedAt,
    endedAt: old.endedAt ?? old.startedAt,
    lineCount: 0,
    turnCount: 0,
  };
}

function toLines(old: LegacySession): LiveTranscriptLine[] {
  return old.transcriptSegments.map((segment, seq) => ({
    id: `${old.id}-l${seq}`,
    sessionId: old.id,
    seq,
    speaker: segment.source === "microphone" ? "me" : "them",
    text: segment.text,
    startedAt: segment.startedAt,
    endedAt: segment.endedAt ?? segment.startedAt,
    engine: segment.engineKind,
    engineMs: 0,
  }));
}

interface LegacyTurn {
  readonly question: string;
  readonly answer: string;
  readonly createdAt: string;
}

function turn(old: LegacySession, entry: LegacyTurn, seq: number): LiveTurn {
  return {
    id: `${old.id}-t${seq}`,
    sessionId: old.id,
    seq,
    trigger: "typed",
    ...entry,
    heard: null,
    sentAs: null,
    attachments: [],
    status: "done",
    error: null,
    model: "legacy",
    reasoningEffort: "",
    firstTokenMs: null,
    totalMs: null,
  };
}

function toTurns(old: LegacySession): LiveTurn[] {
  const cues = old.cueCards.map(
    (cue): LegacyTurn => ({
      question: cue.question,
      createdAt: cue.createdAt,
      answer:
        cue.expandedContent ??
        cue.answerOutline.map((point) => `- ${point}`).join("\n"),
    }),
  );
  const messages = old.chatConversation?.messages ?? [];
  const chats = messages
    .filter((m) => m.role === "user")
    .map(
      (question): LegacyTurn => ({
        question: question.content,
        createdAt: question.createdAt,
        answer:
          messages.find((m) => m.replyToMessageId === question.id)?.content ??
          "",
      }),
    );
  return [...cues, ...chats]
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map((entry, seq) => turn(old, entry, seq));
}

function insertSession(database: DatabaseSync, old: LegacySession): void {
  const session = toSession(old);
  database
    .prepare(
      "INSERT OR IGNORE INTO sessions (id,status,title,context,started_at,ended_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .run(
      session.id,
      session.status,
      session.title,
      session.context,
      session.startedAt,
      session.endedAt,
    );
  const line = database.prepare(
    "INSERT OR IGNORE INTO transcript_lines VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  for (const entry of toLines(old)) line.run(...lineValues(entry));
  const turnRow = database.prepare(
    "INSERT OR IGNORE INTO turns VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  for (const entry of toTurns(old)) turnRow.run(...turnValues(entry));
  const note = database.prepare(
    "INSERT OR IGNORE INTO notes VALUES (?, ?, ?, ?, ?)",
  );
  old.transcriptAnnotations.forEach((annotation, index) => {
    const lineIndex = old.transcriptSegments.findIndex(
      (s) => s.id === annotation.transcriptSegmentId,
    );
    const lineId = lineIndex < 0 ? null : `${old.id}-l${lineIndex}`;
    note.run(
      `${old.id}-n${index}`,
      old.id,
      lineId,
      annotation.body,
      annotation.createdAt,
    );
  });
}

/** Imports once; returns how many sessions were copied (0 when already done). */
export function importLegacyLiveAssistant(
  database: DatabaseSync,
  legacyFilePath: string,
): number {
  if (database.prepare("SELECT 1 FROM meta WHERE key = ?").get(RECEIPT_KEY))
    return 0;
  const sessions = readLegacySessions(legacyFilePath)
    .map((value) => LegacySession.safeParse(value))
    .flatMap((parsed) => (parsed.success ? [parsed.data] : []));
  inTransaction(database, () => {
    for (const session of sessions) insertSession(database, session);
    const receipt = JSON.stringify({
      at: new Date().toISOString(),
      sessions: sessions.length,
    });
    database
      .prepare("INSERT INTO meta (key, value) VALUES (?, ?)")
      .run(RECEIPT_KEY, receipt);
  });
  return sessions.length;
}
