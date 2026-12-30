import type { LiveSpeakerEdit, LiveChecklists } from "./coaching";
import type { LiveDeveloperRoute } from "./developer";
import type { LiveHotkeyConflict, LiveKeyboardApps } from "./diagnostics";
import type { LiveTabResponse } from "./meeting";
import type { LiveImageInput } from "./attachments";
import type {
  LiveVoiceState,
  LiveAnswerDraft,
  LiveDraftAttachments,
} from "./commands";
import type { LiveInterviewBrief } from "./interview";
import type { LiveHearing, LiveHearingEvent, LiveSound } from "./sound";
import type { LiveCvKind, LiveSourceFacts, LiveSources } from "./sources";
import type { LiveCurrentQuestion, LiveSuggestion } from "./suggestion";
import type { LiveChatEvent } from "./hotkeys";
import type { LiveAssistantSettings, LiveModelTask } from "./settings";
import type {
  LiveSession,
  LiveSpeaker,
  LiveTranscriptLine,
  LiveTurn,
} from "./session";

/** Whether each route can work, and why not. */
export interface LiveAssistantStatus {
  readonly transcription: {
    ready: boolean;
    label: string;
    detail: string | null;
  };
  readonly answer: {
    audioInput?: boolean;
    ready: boolean;
    label: string;
    detail: string | null;
    /** Its company refused the key when it was last asked. */
    refused?: boolean;
    /** Development only: the tool and model that answer instead of the provider. */
    local?: LiveDeveloperRoute;
  };
  /** The after-call default, independent of the summary override. */
  readonly practice?: LiveAssistantStatus["answer"];
  readonly overrides?: Partial<
    Record<Exclude<LiveModelTask, "chat">, LiveAssistantStatus["answer"]>
  >;
  /** When a company or key that answers last changed. A key failure from before is over. */
  readonly aiChangedAt?: string;
  readonly hotkeyConflicts: readonly LiveHotkeyConflict[];
  readonly keyboardApps?: LiveKeyboardApps;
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
/** `LiveSources`: what the next answer gets. `last`: what the last one had. */
export interface LiveAnswerContext extends LiveSources {
  readonly includeMySpeech?: boolean;
  readonly compaction?: LiveCompaction | undefined;
  readonly sessionId: string;
  readonly facts: LiveSourceFacts;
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
    readonly posting: boolean;
    readonly cv: LiveCvKind | null;
    readonly projects: number;
    readonly examples: number;
    readonly prep: number;
    readonly summaries: number;
    readonly images: number;
    readonly instructions: boolean;
    readonly usedSummary: boolean;
  };
}

/** A one-click way out when there is no picture. */
export type LiveScreenshotFix =
  | "allow-access"
  | "choose-source"
  | "reconnect"
  | "whole-tab";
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
  readonly problem?: LiveSightProblem;
  /** Call audio is set to the meeting tab, which needs a click in the browser. */
  readonly soundHint?: string;
}
interface LiveMeetingOffer {
  /** "Google Meet", never the page title, which can name people. */
  readonly title: string;
  /** Not the meeting this call was connected to. */
  readonly another?: boolean;
}
export type LiveMeetingDetails = Pick<
  Extract<LiveTabResponse, { type: "signals" }>,
  "presenter" | "chat" | "loading" | "shareId"
>;
export interface LiveMeetingState extends LiveMeetingDetails {
  readonly mixed?: boolean;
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

/** A question that is going out, until its answer is on screen. */
export interface LiveComingAnswer {
  /** The answer as it will begin, under the id it will have. */
  readonly turn: LiveTurn;
  /** Why an automatic answer has not been shown yet. */
  readonly waitingFor?: "speech" | "pause" | "picture" | "ai" | undefined;
  /** The card it was on, whose place it takes. */
  readonly card?: string;
  /** It may turn out to need no answer. */
  readonly unsure?: boolean;
  /** It came by itself, and then they pressed for it. */
  readonly pressed?: boolean;
}

/** Quitting was asked for once. Asked again within a few seconds, Nestor quits. */
export interface LiveQuitAsked {
  /** Job Finder has edits that quitting would lose. */
  readonly unsaved: boolean;
}

export interface LiveMacIcons {
  readonly showInMenuBar: boolean;
  readonly showInDock: boolean;
  readonly shortcutUnavailable: boolean;
}

/** What a window reads once before it applies events. */
export interface LiveAssistantState extends LiveHearing {
  readonly meetingOptions?: LiveMeetingOptions;
  readonly meeting?: LiveMeetingState | null;
  readonly answerContext?: LiveAnswerContext | null;
  readonly layerHidden?: boolean;
  /** End was pressed somewhere; the last words are being written down. */
  readonly ending?: boolean;
  readonly quitAsked?: LiveQuitAsked | null;
  /** The popup, or its strip on its own, is on screen. */
  readonly popupShown?: boolean;
  readonly macIcons?: LiveMacIcons;
  /** There are pinned notes on screen. */
  readonly pinned?: boolean;
  readonly toolbar?: {
    detached: boolean;
    collapsed: boolean;
    /** The settings window beside the popup is open. */
    settings?: boolean;
    /** The detached strip's menu is open, on this side of the strip. */
    menu?: "left" | "right";
    /** The detached strip is pointed at and shows its buttons’ names, on this side. */
    names?: "left" | "right";
    /** Shown inside the popup: settings without room beside it, ending the call, or the job notes. */
    panel?: "settings" | "end" | "notes";
  };
  readonly sound?: LiveSound;
  readonly currentQuestion?: LiveCurrentQuestion | null;
  /** Oldest first. */
  readonly coming?: readonly LiveComingAnswer[];
  readonly checklists?: LiveChecklists;
  readonly voice?: LiveVoiceState | null;
  readonly draft?: LiveAnswerDraft | null;
  readonly draftAttachments?: LiveDraftAttachments | null;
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

export type { LiveChatEvent, LiveChatKey, LiveChatState } from "./hotkeys";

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
      readonly type: "problem";
      readonly message: string | null;
      readonly fix?: LiveScreenshotFix;
      /** For a picture that failed: its question, so a fix can send it again. */
      readonly question?: string;
      /** There was nothing to answer. Over once they said something. */
      readonly untilHeard?: boolean;
      /** Nestor or its popup was hidden. Over once it shows again. */
      readonly untilShown?: boolean;
    }
  /** A screenshot for the chat box of the window that receives it. Not sent yet. */
  | { readonly type: "draft-image"; readonly image: LiveImageInput }
  | LiveChatEvent
  | { readonly type: "mac-icons"; readonly icons: LiveMacIcons }
  | { readonly type: "layer"; readonly hidden: boolean }
  | {
      readonly type: "popup";
      readonly shown: boolean;
      readonly pinned: boolean;
    }
  | { readonly type: "ending"; readonly ending: boolean }
  | { readonly type: "quit-asked"; readonly asked: LiveQuitAsked | null }
  | LiveHearingEvent
  | {
      readonly type: "toolbar";
      readonly layout: NonNullable<LiveAssistantState["toolbar"]>;
    }
  | {
      readonly type: "current-question";
      readonly question: LiveCurrentQuestion | null;
    }
  | {
      readonly type: "voice";
      readonly sessionId: string;
      readonly voice: LiveVoiceState;
    }
  | { readonly type: "draft"; readonly draft: LiveAnswerDraft }
  | {
      readonly type: "draft-attachments";
      readonly attachments: LiveDraftAttachments;
    }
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
  | { readonly type: "sound"; readonly sound: LiveSound }
  | {
      readonly type: "suggestions";
      readonly suggestions: readonly LiveSuggestion[];
      /** Told together: a question moves from one of these to the next. */
      readonly question: LiveCurrentQuestion | null;
      readonly coming: readonly LiveComingAnswer[];
    }
  | { readonly type: "history" };
