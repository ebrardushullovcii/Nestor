import { existsSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
const Segment = z.object({
  id: z.string(),
  source: z.enum([
    "microphone",
    "meeting_audio",
    "meeting_native_transcript",
    "system_audio",
    "typed_question",
  ]),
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
export type LegacySession = z.infer<typeof LegacySession>;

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
  const raw = z
    .object({
      activeSession: z.unknown().optional(),
      recentSessions: z.array(z.unknown()).default([]),
    })
    .parse(JSON.parse(readFileSync(filePath, "utf8")));
  return raw.activeSession == null
    ? raw.recentSessions
    : [raw.activeSession, ...raw.recentSessions];
}

// Never stamp a partial or ambiguous import as complete. Keep the new workspace
// usable even if an old file cannot be opened, and retry it on the next launch.
export function legacySessions(filePath: string) {
  try {
    const sessions = LegacySession.array().parse(readLegacySessions(filePath));
    if (new Set(sessions.map((s) => s.id)).size === sessions.length)
      return sessions;
  } catch {
    // Do not log validation details, which can contain private chat or transcripts.
  }
  console.warn(
    "Live Assistant could not import the old call history. The original file is unchanged. Import will retry on the next launch.",
  );
  return undefined;
}
