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
  readonly id: string;
  readonly text: string;
  readonly heardAt: string;
}

/** What a window reads once before it applies events. */
export interface LiveAssistantState {
  readonly layerHidden?: boolean;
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
  | { readonly type: "window-visibility"; readonly hidden: boolean }
  | { readonly type: "screenshot-error"; readonly message: string | null }
  | { readonly type: "layer"; readonly hidden: boolean }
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
