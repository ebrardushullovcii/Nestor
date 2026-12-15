import {
  LiveAttachmentSchema,
  LiveInterviewSchema,
  type LiveNote,
  type LiveSession,
  type LiveSessionStatus,
  type LiveSpeaker,
  type LiveTranscriptLine,
  type LiveTurn,
  type LiveTurnStatus,
  type LiveTurnTrigger,
} from "@nestor/contracts";
import type { SQLOutputValue } from "node:sqlite";

/** One row as node:sqlite returns it. */
export type Row = Record<string, SQLOutputValue>;

const text = (row: Row, key: string): string => String(row[key]);
const count = (row: Row, key: string): number => Number(row[key]);
const optionalText = (row: Row, key: string): string | null =>
  row[key] === null ? null : String(row[key]);
const optionalCount = (row: Row, key: string): number | null =>
  row[key] === null ? null : Number(row[key]);

export function toSession(row: Row): LiveSession {
  return {
    id: text(row, "id"),
    ...(row.interview
      ? { interview: LiveInterviewSchema.parse(row.interview) }
      : {}),
    ...(row.job
      ? { job: JSON.parse(String(row.job)) as NonNullable<LiveSession["job"]> }
      : {}),
    status: text(row, "status") as LiveSessionStatus,
    title: text(row, "title"),
    context: text(row, "context"),
    startedAt: text(row, "started_at"),
    endedAt: optionalText(row, "ended_at"),
    lineCount: count(row, "line_count"),
    turnCount: count(row, "turn_count"),
  };
}

export function toLine(row: Row): LiveTranscriptLine {
  return {
    id: text(row, "id"),
    sessionId: text(row, "session_id"),
    seq: count(row, "seq"),
    speaker: text(row, "speaker") as LiveSpeaker,
    text: text(row, "text"),
    startedAt: text(row, "started_at"),
    endedAt: text(row, "ended_at"),
    engine: text(row, "engine"),
    engineMs: count(row, "engine_ms"),
  };
}

export function toTurn(row: Row): LiveTurn {
  return {
    id: text(row, "id"),
    sessionId: text(row, "session_id"),
    seq: count(row, "seq"),
    trigger: text(row, "trigger") as LiveTurnTrigger,
    question: text(row, "question"),
    heard: optionalText(row, "heard"),
    sentAs: optionalText(row, "sent_as") as LiveTurn["sentAs"],
    attachments: LiveAttachmentSchema.array().parse(
      JSON.parse(text(row, "attachments")),
    ),
    answer: text(row, "answer"),
    status: text(row, "status") as LiveTurnStatus,
    error: optionalText(row, "error"),
    model: text(row, "model"),
    reasoningEffort: text(row, "reasoning_effort"),
    createdAt: text(row, "created_at"),
    firstTokenMs: optionalCount(row, "first_token_ms"),
    totalMs: optionalCount(row, "total_ms"),
  };
}

export function toNote(row: Row): LiveNote {
  return {
    id: text(row, "id"),
    sessionId: text(row, "session_id"),
    lineId: optionalText(row, "line_id"),
    body: text(row, "body"),
    createdAt: text(row, "created_at"),
  };
}

export function lineValues(line: LiveTranscriptLine) {
  return [
    line.id,
    line.sessionId,
    line.seq,
    line.speaker,
    line.text,
    line.startedAt,
    line.endedAt,
    line.engine,
    line.engineMs,
  ] as const;
}

export function turnValues(turn: LiveTurn) {
  return [
    turn.id,
    turn.sessionId,
    turn.seq,
    turn.trigger,
    turn.question,
    JSON.stringify(turn.attachments),
    turn.answer,
    turn.status,
    turn.error,
    turn.model,
    turn.reasoningEffort,
    turn.createdAt,
    turn.firstTokenMs,
    turn.totalMs,
    turn.heard,
    turn.sentAs,
  ] as const;
}
