import type { LiveSightProblem } from "./events";
import type { LiveInterview } from "./interview";
import { z } from "zod";
import type { LiveAttachmentSchema, LiveFile } from "./attachments";
import type { LiveCallReview } from "./call-review";
import type { LiveCallPicture } from "./pictures";
import type { LiveSources } from "./sources";

/**
 * What Live Assistant records. Main creates every one of these, so they are
 * plain types; only values that cross in from a window or a file have schemas.
 */

/** One call, from start to end. `interrupted` means the app stopped mid-call. */
export type LiveSessionStatus = "active" | "paused" | "ended" | "interrupted";

export interface LiveJobLink {
  readonly id: number;
  readonly company: string;
  readonly title: string;
}

export interface LiveSession {
  /** Identifies the scheduled event so the completed call replaces its open row. */
  readonly roundKey?: string;
  readonly interview?: LiveInterview;
  readonly job?: LiveJobLink;
  readonly id: string;
  readonly status: LiveSessionStatus;
  readonly title: string;
  /** What the person typed at start: role, company, anything to keep in mind. */
  readonly context: string;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly lineCount: number;
  readonly turnCount: number;
}

/** `me` is the person's microphone; `them` is system audio from the call. */
export const LiveSpeakerSchema = z.enum(["me", "them"]);
export type LiveSpeaker = z.infer<typeof LiveSpeakerSchema>;

/** The engine of a line that only says words are missing there. */
export const LIVE_MISSING_SOUND = "Missing sound";

/** Peak packet times since the previous caption on this channel. Independent maxima. */
export const LiveCaptionTimingSchema = z.object({
  backend: z.string().min(1).max(64),
  captureMs: z.number().int().nonnegative(),
  queueMs: z.number().int().nonnegative(),
  decodeMs: z.number().int().nonnegative(),
  /** Cumulative failed worker replacements, excluding normal pause/resume. */
  restarts: z.number().int().nonnegative(),
});
export type LiveCaptionTiming = z.infer<typeof LiveCaptionTimingSchema>;

export interface LiveTranscriptLine {
  readonly timing?: LiveCaptionTiming;
  readonly speakerName?: string;
  /** Identifies the same stretch of call audio across chunks, edits and replies. */
  readonly utteranceId?: string;
  readonly id: string;
  readonly sessionId: string;
  readonly seq: number;
  readonly speaker: LiveSpeaker;
  readonly text: string;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly engine: string;
  /** Age of the last audio packet when the caption arrived. */
  readonly engineMs: number;
}

export type LiveTurnTrigger =
  | "detected_question"
  | "answer_now"
  | "screenshot"
  | "typed"
  | "suggestion";
/** `skipped`: the model judged what they said needed no answer. */
export type LiveTurnStatus =
  | "streaming"
  | "done"
  | "skipped"
  | "cancelled"
  | "failed";

/**
 * How the model says an automatic turn needs no answer: its reply starts with
 * this, followed by a few words on why. Shown compactly, not as an answer.
 */
export const LIVE_NO_ANSWER_MARKER = "NO_ANSWER:";

/** Where to put a key right. Not said beside a button that goes there. */
export const LIVE_KEY_PLACE = " Check it under AI model in settings.";
/** How a failure ends when the company refused the key. */
export const LIVE_KEY_REFUSED = "refused the key." + LIVE_KEY_PLACE;
/** The AI couldn’t be reached at all. */
export const LIVE_UNREACHED =
  "Couldn’t reach your AI provider. Check your internet connection.";
/** Why nothing was asked: no company has a key. */
export const LIVE_NO_AI = "No AI is set up for this yet.";
/** Or one has, but the model chosen is another company's. */
export const LIVE_NO_MODEL = "Choose a model to get answers.";

/** One question and its answer. */
export interface LiveTurn {
  /** Live delivery status only. Audio is never part of a stored turn. */
  readonly voice?:
    | "audio"
    | "both"
    | "microphone"
    | "expired"
    | "unsupported"
    | "edited";
  /** Identifies the same stretch of call audio across chunks, edits and replies. */
  readonly utteranceId?: string;
  readonly id: string;
  readonly sessionId: string;
  readonly seq: number;
  readonly trigger: LiveTurnTrigger;
  /** What was sent to the model. */
  readonly question: string;
  /** What they said, when the turn came from their speech. */
  readonly heard: string | null;
  /** For a sent suggestion: whether the person edited it first. */
  readonly sentAs: "as_is" | "edited" | null;
  readonly attachments: ReadonlyArray<z.infer<typeof LiveAttachmentSchema>>;
  /** Kept with the question, so later answers know them too. */
  readonly files?: readonly LiveFile[];
  /** They asked about the screen and no picture went along: why not. */
  readonly missingPicture?: LiveSightProblem;
  /** They went on after the answer before this one: this one adds to it. */
  readonly update?: boolean;
  readonly answer: string;
  readonly status: LiveTurnStatus;
  /** Still being written, but the model has sent nothing for a while. */
  readonly quiet?: boolean;
  readonly error: string | null;
  readonly model: string;
  readonly reasoningEffort: string;
  readonly createdAt: string;
  readonly firstTokenMs: number | null;
  readonly totalMs: number | null;
}

export interface LiveNote {
  readonly id: string;
  readonly sessionId: string;
  readonly lineId: string | null;
  readonly body: string;
  readonly createdAt: string;
}

/** A whole session for review and export. */
export interface LiveSessionRecord {
  readonly reflection?: { goal: string; result: string };
  /** The follow-up email, as last edited. */
  readonly followUp?: string;
  readonly summary?: { text: string; error: string | null; pending: boolean };
  /** How the person answered, question by question. */
  readonly review?: LiveCallReview & { error: string | null; pending: boolean };
  /** What Nestor was allowed to use. Not kept for older calls. */
  readonly sources?: LiveSources;
  /** Pictures sent during the call, oldest first, also those whose file is gone. */
  readonly pictures?: readonly LiveCallPicture[];
  readonly session: LiveSession;
  readonly lines: readonly LiveTranscriptLine[];
  readonly turns: readonly LiveTurn[];
  readonly notes: readonly LiveNote[];
}
