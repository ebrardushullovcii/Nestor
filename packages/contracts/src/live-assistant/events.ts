import type { LiveSpeakerEdit, LiveChecklists } from "./coaching";
import type { LiveTabCounts, LiveTabResponse } from "./meeting";
import type { LiveAnswerDraft } from "./commands";
import type { LiveInterviewBrief } from "./interview";
import type {
  LiveAssistantSettings,
  LiveHotkeyAction,
  LiveModelTask,
} from "./settings";
import type {
  LiveSession,
  LiveSpeaker,
  LiveTranscriptLine,
  LiveTurn,
} from "./session";

/** One transcription lane (per speaker): what it is doing right now. */
export interface LiveLaneState {
  readonly speaker: LiveSpeaker;
  readonly state: "idle" | "busy" | "error";
  readonly pending: number;
  readonly detail: string | null;
}

export interface LiveHotkeyConflict {
  readonly action: LiveHotkeyAction;
  readonly accelerator: string;
  readonly reason: "duplicate" | "invalid" | "in_use";
}

/** Whether each route can work, and why not. */
export interface LiveAssistantStatus {
  readonly transcription: {
    ready: boolean;
    label: string;
    detail: string | null;
  };
  readonly answer: { ready: boolean; label: string; detail: string | null };
  readonly overrides?: Partial<
    Record<Exclude<LiveModelTask, "chat">, LiveAssistantStatus["answer"]>
  >;
  readonly hotkeyConflicts: readonly LiveHotkeyConflict[];
}

/** Something they finished saying, offered to the person to send, edit or dismiss. Never stored. */
export interface LiveSuggestion {
  readonly closing?: boolean;
  readonly speakerName?: string;
  readonly mixed?: boolean;
  readonly visual?: boolean;
  readonly includeWindow?: boolean;
  readonly update?: boolean;
  readonly continued?: boolean;
  /** Identifies the same stretch of call audio across chunks, edits and replies. */
  readonly utteranceId?: string;
  readonly id: string;
  readonly text: string;
  readonly heardAt: string;
}

/**
 * Live answers carry the whole call, in the order it happened, until it
 * reaches `chars`: half the answer model's window, at most 200k tokens, where
 * long inputs start to lose accuracy. That is hours beyond a long interview on
 * today's 1M-token models. Then the oldest part leaves in one step, keeping
 * the newest `keep`, so requests between steps share a cacheable prefix. With
 * the live summary on, it starts at `summarizeAt` in the background and
 * replaces the part that leaves; while it is still being written, answers
 * keep the whole call up to `hardCap` instead of dropping.
 */
export const LIVE_ANSWER_WINDOW = {
  forModel(contextWindowTokens = 128_000) {
    // About four characters per token in English; the half-window margin
    // covers languages that use more.
    const chars = Math.min(contextWindowTokens / 2, 200_000) * 4;
    return {
      chars,
      keep: Math.round(chars * 0.4),
      summarizeAt: Math.round(chars * 0.7),
      hardCap: Math.round(chars * 1.3),
    };
  },
};
export type LiveAnswerWindow = ReturnType<typeof LIVE_ANSWER_WINDOW.forModel>;
/** Only progress crosses IPC. The rolling summary is held in main for this call. */
export interface LiveCompaction {
  readonly state: "waiting" | "updating" | "ready" | "failed" | "unavailable";
  readonly lines: number;
  readonly turns: number;
}
export interface LiveAnswerContext {
  readonly includeMySpeech?: boolean;
  readonly compaction?: LiveCompaction | undefined;
  readonly sessionId: string;
  readonly posting: boolean;
  readonly resume: boolean;
  readonly prep: boolean;
  readonly summaries: boolean;
  readonly last?: {
    readonly model: string;
    readonly lines: number;
    readonly turns: number;
    /** Characters of call history sent. */
    readonly chars: number;
    /** The answer model's live window in characters (`LIVE_ANSWER_WINDOW.forModel`). */
    readonly limit: number;
    readonly earlierLines: boolean;
    readonly earlierTurns: boolean;
    readonly prep: number;
    readonly summaries: number;
    readonly images: number;
    readonly instructions: boolean;
    readonly usedSummary: boolean;
  };
}

export interface LiveMeetingOptions {
  readonly suggestions: readonly LiveMeetingWindow[];
  readonly tabs?: LiveTabCounts;
  readonly pairingUntil: number | null;
}
export interface LiveMeetingWindow {
  readonly token: string;
  readonly title: string;
}
export type LiveMeetingDetails = Pick<
  Extract<LiveTabResponse, { type: "signals" }>,
  "presenter" | "people" | "chat" | "resolution" | "loading" | "shareId"
>;
export interface LiveMeetingState extends LiveMeetingDetails {
  readonly mixed?: boolean;
  readonly viewCount?: number | undefined;
  readonly kind?: "window" | "tab";
  readonly disconnected?: boolean;
  readonly title: string;
  readonly sharing: boolean;
  readonly speaker: string | null;
  readonly detail: string | null;
}

/** What a window reads once before it applies events. */
export interface LiveAssistantState {
  readonly meetingOptions?: LiveMeetingOptions;
  readonly meeting?: LiveMeetingState | null;
  readonly answerContext?: LiveAnswerContext | null;
  readonly layerHidden?: boolean;
  readonly toolbar?: {
    detached: boolean;
    collapsed: boolean;
    panel?: "settings" | "end";
  };
  readonly questionPreview?: string;
  readonly pendingQuestion?: string;
  readonly checklists?: LiveChecklists;
  readonly draft?: LiveAnswerDraft | null;
  readonly browsing?: LiveInterviewBrief | null;
  readonly brief?: LiveInterviewBrief | null;
  readonly settings: LiveAssistantSettings;
  readonly status: LiveAssistantStatus;
  readonly session: LiveSession | null;
  /** The active session's most recent lines and turns, oldest first. */
  readonly lines: readonly LiveTranscriptLine[];
  readonly turns: readonly LiveTurn[];
  /** Pending suggestions, newest first. */
  readonly suggestions: readonly LiveSuggestion[];
}

/** How many lines and turns a window keeps for the active session. */
export const LIVE_STATE_LIMITS = { lines: 200, turns: 50 } as const;

/** Every change main sends to subscribed windows, in emit order. */
export type LiveAssistantEvent =
  | {
      readonly type: "checklists";
      readonly sessionId: string;
      readonly checklists: LiveChecklists;
    }
  | {
      readonly type: "speaker-edit";
      readonly edit: LiveSpeakerEdit;
    }
  | { readonly type: "meeting-options"; readonly options: LiveMeetingOptions }
  | { readonly type: "meeting"; readonly meeting: LiveMeetingState | null }
  | { readonly type: "answer-context"; readonly context: LiveAnswerContext }
  | { readonly type: "window-visibility"; readonly hidden: boolean }
  | { readonly type: "screenshot-error"; readonly message: string | null }
  | { readonly type: "layer"; readonly hidden: boolean }
  | {
      readonly type: "toolbar";
      readonly layout: NonNullable<LiveAssistantState["toolbar"]>;
    }
  | { readonly type: "pending-question"; readonly text: string }
  | { readonly type: "question-preview"; readonly text: string }
  | { readonly type: "draft"; readonly draft: LiveAnswerDraft }
  | {
      readonly type: "prep-text";
      readonly surface: "brief" | "browsing";
      readonly answer: string;
    }
  | { readonly type: "browsing"; readonly brief: LiveInterviewBrief | null }
  | { readonly type: "brief"; readonly brief: LiveInterviewBrief | null }
  | { readonly type: "settings"; readonly settings: LiveAssistantSettings }
  | { readonly type: "status"; readonly status: LiveAssistantStatus }
  | { readonly type: "session"; readonly session: LiveSession | null }
  | {
      readonly type: "caption";
      readonly speaker: LiveSpeaker;
      readonly text: string;
    }
  | { readonly type: "line"; readonly line: LiveTranscriptLine }
  | { readonly type: "turn"; readonly turn: LiveTurn }
  | {
      readonly type: "turn-delta";
      readonly turnId: string;
      readonly text: string;
    }
  | { readonly type: "lane"; readonly lane: LiveLaneState }
  | {
      readonly type: "suggestions";
      readonly suggestions: readonly LiveSuggestion[];
    }
  | { readonly type: "history" };
