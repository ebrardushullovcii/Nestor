import type { LiveTurn } from "@nestor/contracts";
import type { LegacySession } from "./legacy-sessions";
interface LegacyTurn {
  question: string;
  readonly answer: string;
  readonly createdAt: string;
}

export function legacyTurn(
  old: LegacySession,
  entry: LegacyTurn,
  seq: number,
): LiveTurn {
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

export function toTurns(old: LegacySession): LiveTurn[] {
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
  // The old chat wrote both a segment and a message at the same instant.
  // Match one-to-one so repeated prompts and standalone typed questions survive.
  const unmatched = new Set(chats);
  const standalone: LegacyTurn[] = [];
  for (const segment of old.transcriptSegments) {
    if (segment.source !== "typed_question") continue;
    const chat = chats.find(
      (t) =>
        unmatched.has(t) &&
        t.createdAt === segment.startedAt &&
        (!t.question.trim() || t.question.trim() === segment.text.trim()),
    );
    if (chat) {
      unmatched.delete(chat);
      if (!chat.question.trim()) chat.question = segment.text;
    } else
      standalone.push({
        question: segment.text,
        createdAt: segment.startedAt,
        answer: "",
      });
  }
  return [...cues, ...chats, ...standalone]
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map((entry, seq) => legacyTurn(old, entry, seq));
}
