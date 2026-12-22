import type { LiveSpeakerEdit, LiveChecklists } from "./coaching";
import type { LiveTabResponse } from "./meeting";
import type { LiveAnswerDraft, LiveImageInput } from "./commands";
import type { LiveInterviewBrief } from "./interview";
import type {
  LiveAssistantSettings,
  LiveHotkeyAction,
  LiveLocalModel,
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
  /** `system`: macOS keeps this shortcut for itself. */
  readonly reason: "duplicate" | "invalid" | "in_use" | "system";
  /** A shortcut nothing here is known to use. */
  readonly alternative?: string;
}

/** Whether each route can work, and why not. */
export interface LiveAssistantStatus {
  readonly transcription: {
    ready: boolean;
    label: string;
    detail: string | null;
  };
  readonly answer: {
    ready: boolean;
    label: string;
    detail: string | null;
    /** Development only: the local proxy's model answers instead of the saved one. */
    local?: LiveLocalModel;
  };
  readonly overrides?: Partial<
    Record<Exclude<LiveModelTask, "chat">, LiveAssistantStatus["answer"]>
  >;
  readonly hotkeyConflicts: readonly LiveHotkeyConflict[];
}

/** The meeting picture that goes with a question about the screen. */
export type LiveSuggestionPicture =
  | { readonly state: "taking" }
  /** `id` reads the pictures through `readTurnImages`. */
  | { readonly state: "ready"; readonly id: string }
  /** The question still sends, as text. */
  | ({ readonly state: "missing" } & LiveSightProblem);

/** Something they finished saying, offered to the person to send, edit or dismiss. Never stored. */
export interface LiveSuggestion {
  /** The recognizer was unsure; it may not have been English. */
  readonly unclear?: boolean;
  readonly closing?: boolean;
  readonly speakerName?: string;
  readonly mixed?: boolean;
  /** Set when the question is about the screen and pictures are on. */
  readonly picture?: LiveSuggestionPicture;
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

/** A one-click way out when there is no picture. */
export type LiveScreenshotFix = "choose-source" | "reconnect" | "whole-tab";
/** Why Nestor can't take a picture of the meeting, and the button that helps. */
export interface LiveSightProblem {
  readonly message: string;
  readonly fix?: LiveScreenshotFix;
}

export interface LiveMeetingOptions {
  /** A meeting found during this call: "Use this meeting?" */
  readonly offer: LiveMeetingOffer | null;
  /** Looking for the meeting and taking a test picture. */
  readonly connecting: boolean;
  /** Why connecting didn't work, in words. */
  readonly problem?: string;
  /** Call audio is set to the meeting tab, which needs a click in the browser. */
  readonly soundHint?: string;
}
interface LiveMeetingOffer {
  /** "Google Meet", never the page title, which can name people. */
  readonly title: string;
}
export interface LiveMeetingWindow {
  readonly token: string;
  readonly title: string;
  readonly app?: string;
  /** Set when the title names a meeting. */
  readonly meeting?: "Meet" | "Teams" | "Zoom";
  /** Stays above other windows, like a meeting's picture-in-picture. */
  readonly floating?: boolean;
}
export type LiveMeetingDetails = Pick<
  Extract<LiveTabResponse, { type: "signals" }>,
  "presenter" | "people" | "chat" | "resolution" | "loading" | "shareId"
>;
export interface LiveMeetingState extends LiveMeetingDetails {
  readonly mixed?: boolean;
  readonly viewCount?: number | undefined;
  readonly kind?: "window" | "tab";
  readonly title: string;
  readonly sharing: boolean;
  readonly speaker: string | null;
  /** Can't be seen right now. The status, cards, chat box and sends all use this. */
  readonly blocked?: LiveSightProblem;
  /** No picture has worked yet, so it isn't called connected. */
  readonly checking?: boolean;
  /** What happened on the way, such as using the window instead of the tab. */
  readonly note?: string;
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
    /** The settings window beside the popup is open. */
    settings?: boolean;
    /** The detached strip's menu is open, on this side of the strip. */
    menu?: "left" | "right";
    /** Shown inside the popup: settings without room beside it, ending the call, or the job notes. */
    panel?: "settings" | "end" | "notes";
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
  | {
      readonly type: "screenshot-error";
      readonly message: string | null;
      readonly fix?: LiveScreenshotFix;
      /** The question the picture was for, so a fix can send it again. */
      readonly question?: string;
    }
  /** A screenshot for the chat box of the window that receives it. Not sent yet. */
  | { readonly type: "draft-image"; readonly image: LiveImageInput }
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
