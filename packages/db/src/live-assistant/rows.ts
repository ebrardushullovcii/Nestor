import {
  LiveAttachmentSchema,
  LiveCaptionTimingSchema,
  LiveFileSchema,
  LiveInterviewSchema,
  type LiveNote,
  type LiveSession,
  type LiveSessionStatus,
  type LiveSpeaker,
  type LiveTranscriptLine,
  type LiveSightProblem,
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
    ...(row.round_key ? { roundKey: String(row.round_key) } : {}),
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
    ...(row.speaker_name ? { speakerName: text(row, "speaker_name") } : {}),
    speaker: text(row, "speaker") as LiveSpeaker,
    text: text(row, "text"),
    startedAt: text(row, "started_at"),
    endedAt: text(row, "ended_at"),
    engine: text(row, "engine"),
    engineMs: count(row, "engine_ms"),
    ...(row.timing
      ? {
          timing: LiveCaptionTimingSchema.parse(
            JSON.parse(text(row, "timing")),
          ),
        }
      : {}),
    ...(row.utterance_id ? { utteranceId: text(row, "utterance_id") } : {}),
  };
}

export function toTurn(row: Row): LiveTurn {
  return {
    id: text(row, "id"),
    sessionId: text(row, "session_id"),
    seq: count(row, "seq"),
    trigger: text(row, "trigger") as LiveTurnTrigger,
    question: text(row, "question"),
    ...(row.utterance_id ? { utteranceId: text(row, "utterance_id") } : {}),
    heard: optionalText(row, "heard"),
    sentAs: optionalText(row, "sent_as") as LiveTurn["sentAs"],
    attachments: LiveAttachmentSchema.array().parse(
      JSON.parse(text(row, "attachments")),
    ),
    ...(row.missing_picture
      ? {
          missingPicture: JSON.parse(
            text(row, "missing_picture"),
          ) as LiveSightProblem,
        }
      : {}),
    ...(row.is_update ? { update: true } : {}),
    ...(row.files
      ? { files: LiveFileSchema.array().parse(JSON.parse(text(row, "files"))) }
      : {}),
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
    line.utteranceId ?? null,
    line.speakerName ?? null,
    line.timing ? JSON.stringify(line.timing) : null,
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
    turn.utteranceId ?? null,
    turn.missingPicture ? JSON.stringify(turn.missingPicture) : null,
    turn.update ? 1 : null,
    turn.files?.length ? JSON.stringify(turn.files) : null,
  ] as const;
}

export function readSummary(saved: Row | undefined) {
  return saved
    ? {
        summary: {
          text: String(saved.body),
          error: saved.error === null ? null : String(saved.error),
          pending: false,
        },
      }
    : {};
}
