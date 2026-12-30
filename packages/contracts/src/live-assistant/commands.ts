import { LiveQuestionInputSchema, type LiveQuestionInput } from "./settings";
import type { LiveDeveloperBridge } from "./developer";
import type { LivePictureBridge } from "./pictures";
import type { LivePreparationBridge } from "./plans";
import type { LiveCoachingBridge } from "./coaching";
import type { LiveMeetingTabAction, LiveMeetingWindow } from "./meeting";
import type { LiveHistoryQuery, LiveOverview } from "./history";
import type { LiveDiagnosticBridge } from "./diagnostics";
import type { LiveSoundBridge } from "./sound";
import {
  type LiveInterviewBridge,
  LIVE_CONTEXT_LIMIT,
  LiveInterviewSchema,
  LiveSettingsSectionSchema,
  type LivePrepare,
} from "./interview";
import { z } from "zod";
import { NonEmptyStringSchema } from "../base";
import type { LiveAssistantEvent, LiveAssistantState } from "./events";
import type { LiveJobLink, LiveSession, LiveSessionRecord } from "./session";
import {
  LiveFileSchema,
  LiveImageInputSchema,
  type LiveFile,
  type LiveFileInput,
  type LiveImageInput,
} from "./attachments";
import type {
  LiveAssistantSettings,
  LiveAssistantSettingsPatch,
  LiveHotkeyAction,
} from "./settings";

/** A frozen copy of the visible text. No attachments, job records or window identifiers. */
export const LivePinSchema = z
  .object({
    kind: z.enum(["answer", "brief", "company", "roles", "prep"]),
    title: z.string().min(1).max(16000),
    /** Who asked, above a pinned answer's question. */
    asked: z.string().max(200).optional(),
    detail: z.string().max(64000).optional(),
    answer: z.string().max(256000).optional(),
    /** The answer was still being written, or was cut off. */
    unfinished: z.boolean().optional(),
  })
  .strict();
export type LivePin = z.infer<typeof LivePinSchema>;

export type LivePinnedNote = { id: number; pin: LivePin };
export type LivePinGroup = {
  grouped: boolean;
  notes: readonly LivePinnedNote[];
};
export type LivePinChange = LivePinnedNote | { id: number; pin: null };

const resizeEdge = z.enum(["n", "s", "e", "w", "nw", "ne", "sw", "se"]);
export type LiveResizeEdge = z.infer<typeof resizeEdge>;
/** One desktop preference per press. The popup never receives profile settings. */
export const LiveMacIconPatchSchema = z.union([
  z.strictObject({ showInMenuBar: z.boolean() }),
  z.strictObject({ showInDock: z.boolean() }),
]);
type LiveMacIconPatch = z.infer<typeof LiveMacIconPatchSchema>;
export const LivePopupCommandSchema = z.union([
  z.strictObject({ workspace: z.literal(true) }),
  z.strictObject({
    pinId: z.number().int().positive(),
    action: z.enum(["detach", "close"]),
  }),
  z.strictObject({
    toolbar: z.enum([
      "detach",
      "dock",
      "collapse",
      "expand",
      "settings",
      "menu",
      "names",
      "end",
      "notes",
    ]),
  }),
  z.strictObject({ settings: LiveSettingsSectionSchema }),
  z.strictObject({ cv: z.literal(true) }),
  /** Something is open in it that has to be readable, such as the opacity slider. */
  z.strictObject({ solid: z.boolean() }),
  /** How big the shortcut bar's rows are, so its window is as big. Only the bar may ask. */
  z.strictObject({
    fit: z.strictObject({
      width: z.number().int().min(40).max(480),
      height: z.number().int().min(24).max(1200),
    }),
  }),
  /** The pointer went down on a part that moves the window, moves it, or was let go. Main reads where it is. */
  z.strictObject({ drag: z.enum(["start", "move", "end"]) }),
  /** `typing`: the chat box has the cursor, for keys from the meeting. */
  z.enum(["read", "typing"]),
  z.object({ resize: z.union([resizeEdge, z.enum(["move", "end"])]) }).strict(),
]);
export type LivePopupCommand = z.infer<typeof LivePopupCommandSchema>;
export type LivePopupView = "normal" | "stealth";
/** How a popup window is to look now. A pinned note learns nothing else of the settings. */
export interface LivePopupLook {
  readonly view: LivePopupView;
  /** Percent. */
  readonly textSize: number;
  /** A screen share shows the pointer, so over a hidden window it stays an arrow. */
  readonly plainCursor: boolean;
}

export const LiveEndSessionSchema = z.object({
  sessionId: NonEmptyStringSchema,
  closePins: z.boolean(),
});

export const LiveLinkJobSchema = z.object({
  sessionId: NonEmptyStringSchema,
  jobId: z.number().int().positive().nullable(),
  /** The scheduled interview it was, when known (`LiveInterviewKey`). */
  roundKey: z.string().max(100).optional(),
});
export type LiveLinkJob = z.infer<typeof LiveLinkJobSchema>;

export const LiveJobSearchSchema = z.object({
  text: z.string().trim().max(200),
  cursor: z.string().max(400).optional(),
});
export type LiveJobSearch = z.infer<typeof LiveJobSearchSchema>;

export const LiveStartSessionInputSchema = z.object({
  questionInput: LiveQuestionInputSchema.optional(),
  roundKey: z.string().max(100).optional(),
  interview: LiveInterviewSchema.default("general"),
  jobId: z.number().int().positive().optional(),
  includeResume: z.boolean().default(false),
  includePosting: z.boolean().default(true),
  includeProjects: z.boolean().default(false),
  includePrep: z.boolean().default(false),
  includeSummaries: z.boolean().default(false),
  includeExamples: z.boolean().default(false),
  title: z.string().trim().max(200).default(""),
  context: z.string().trim().max(LIVE_CONTEXT_LIMIT).default(""),
});
export type LiveStartSessionInput = z.input<typeof LiveStartSessionInputSchema>;

export const LIVE_QUESTION_LIMIT = 16_000;

export const LiveAnswerDraftSchema = z.object({
  sessionId: z.string().min(1),
  text: z.string().max(LIVE_QUESTION_LIMIT),
  source: z.string().uuid(),
  sequence: z.number().int().nonnegative(),
});
export type LiveAnswerDraft = z.infer<typeof LiveAnswerDraftSchema>;

/** What is attached in the chat box, the same in every window. */
export const LiveDraftAttachmentsSchema = z.object({
  sessionId: z.string().min(1),
  source: z.string().uuid(),
  attached: z.array(
    z.union([
      z.object({ input: LiveImageInputSchema }),
      z.object({ read: LiveFileSchema }),
    ]),
  ),
});
export type LiveDraftAttachments = z.infer<typeof LiveDraftAttachmentsSchema>;

/** The question to send with a whole-tab screenshot; empty uses recent speech. */
export const LiveScreenshotQuestionSchema = z
  .string()
  .trim()
  .max(LIVE_QUESTION_LIMIT);

/** Commands only. No audio bytes ever travel back to a window. */
export const LiveVoiceCommandSchema = z.discriminatedUnion("action", [
  z.strictObject({
    sessionId: NonEmptyStringSchema,
    action: z.literal("input"),
    input: LiveQuestionInputSchema,
  }),
  z.strictObject({
    sessionId: NonEmptyStringSchema,
    action: z.literal("next"),
    enabled: z.boolean(),
  }),
  z.strictObject({
    sessionId: NonEmptyStringSchema,
    action: z.literal("latest"),
  }),
  z.strictObject({
    sessionId: NonEmptyStringSchema,
    action: z.literal("record"),
  }),
  z.strictObject({
    sessionId: NonEmptyStringSchema,
    action: z.literal("stop"),
    id: NonEmptyStringSchema,
  }),
  z.strictObject({
    sessionId: NonEmptyStringSchema,
    action: z.literal("remove"),
    id: NonEmptyStringSchema,
  }),
]);
export type LiveVoiceCommand = z.infer<typeof LiveVoiceCommandSchema>;
export interface LiveVoiceState {
  readonly input: LiveQuestionInput;
  readonly next?: boolean;
  readonly draft?: {
    readonly id: string;
    readonly source: "me" | "them";
    readonly label: string;
    readonly recordingSince?: number;
    readonly seconds?: number;
  };
  readonly problem?: string;
}

export const LiveAskInputSchema = z
  .object({
    question: z.string().trim().max(LIVE_QUESTION_LIMIT).default(""),
    voiceId: NonEmptyStringSchema.optional(),
    images: z.array(LiveImageInputSchema).default([]),
    files: z.array(LiveFileSchema).default([]),
  })
  .refine(
    ({ question, images, files, voiceId }) =>
      !!voiceId || question.length > 0 || images.length > 0 || files.length > 0,
    { message: "Type a question or attach something." },
  );
export type LiveAskInput = z.input<typeof LiveAskInputSchema>;

/** Changes the meeting picture on a suggestion. */
export const LiveSuggestionPictureInputSchema = z.strictObject({
  id: NonEmptyStringSchema,
  action: z.enum(["remove", "retry", "whole-tab"]),
});
export type LiveSuggestionPictureInput = z.infer<
  typeof LiveSuggestionPictureInputSchema
>;

/** Sends a suggestion; a `question` that differs from it records the turn as edited. */
export const LiveSendSuggestionInputSchema = z.object({
  id: NonEmptyStringSchema,
  question: z.string().trim().min(1).max(16_000).optional(),
  /** A manually attached picture explicitly sent with this card. */
  image: LiveImageInputSchema.optional(),
  /** The words on the card that `question` was edited from. */
  heard: z.string().max(16_000).optional(),
});
export type LiveSendSuggestionInput = z.input<
  typeof LiveSendSuggestionInputSchema
>;

export const LiveAddNoteInputSchema = z.object({
  sessionId: NonEmptyStringSchema,
  lineId: NonEmptyStringSchema.nullable().default(null),
  body: z.string().trim().min(1).max(4_000),
});
export type LiveAddNoteInput = z.input<typeof LiveAddNoteInputSchema>;

export const LiveExportInputSchema = z.object({
  sessionId: NonEmptyStringSchema,
  format: z.enum(["markdown", "json"]).default("markdown"),
});
export type LiveExportInput = z.input<typeof LiveExportInputSchema>;

export interface LiveExportResult {
  readonly fileName: string;
  readonly mimeType: string;
  readonly content: string;
}

/** `window.nestor.liveAssistant`: the only way a window reaches Live Assistant. */
export interface DesktopLiveAssistantBridge
  extends
    LiveDiagnosticBridge,
    LiveCoachingBridge,
    LiveSoundBridge,
    LivePictureBridge,
    LivePreparationBridge,
    LiveInterviewBridge,
    LiveDeveloperBridge {
  suggestionPicture(input: LiveSuggestionPictureInput): Promise<void>;
  /** Takes a screenshot and puts it in the chat box. Nothing is sent. */
  addScreenshot(): Promise<void>;
  /** One screenshot of the whole meeting tab, despite "Send only the shared screen". */
  screenshotWholeTab(question: string): Promise<void>;
  /** Answers what the connected meeting shows now, without a spoken question. */
  answerMeetingScreen(): Promise<void>;
  /** Images of a turn or suggestion of the current call. Empty once the call ends. */
  readTurnImages(turnId: string): Promise<readonly LiveImageInput[]>;
  /** The words of a PDF, a Word file or any text file. */
  readFile(input: LiveFileInput): Promise<LiveFile>;
  meetingTab(action: LiveMeetingTabAction): Promise<void>;
  listMeetingWindows(): Promise<readonly LiveMeetingWindow[]>;
  selectMeetingWindow(token: string | null): Promise<void>;
  setMacIcon(input: LiveMacIconPatch): Promise<void>;
  setPopupView(command: LivePopupCommand): Promise<void>;
  onPopupView(listener: (look: LivePopupLook) => void): () => void;
  pauseForSwitch(sessionId: string): Promise<void>;
  pin(input: LivePin): Promise<void>;
  readPins(): Promise<LivePinGroup | null>;
  onPinChange(listener: (change: LivePinChange) => void): () => void;
  prepare(input: LivePrepare): Promise<void>;
  /** The readable text of a page the person pasted a link to. */
  readLink(url: string): Promise<string>;
  overview(): Promise<LiveOverview>;
  linkJob(input: LiveLinkJob): Promise<void>;
  searchJobs(
    input: LiveJobSearch,
  ): Promise<{ rows: LiveJobLink[]; nextCursor: string | null }>;
  summarize(sessionId: string): Promise<void>;
  /** Reviews the person's answers in a finished interview. */
  reviewAnswers(sessionId: string): Promise<void>;
  getState(): Promise<LiveAssistantState>;
  onEvent(listener: (event: LiveAssistantEvent) => void): () => void;
  updateSettings(
    patch: LiveAssistantSettingsPatch,
  ): Promise<LiveAssistantSettings>;
  startSession(input: LiveStartSessionInput): Promise<LiveSession>;
  onFinishCapture(listener: (sessionId: string) => Promise<void>): () => void;
  endSession(input: z.infer<typeof LiveEndSessionSchema>): Promise<void>;
  runAction(action: LiveHotkeyAction): Promise<void>;
  voice(input: LiveVoiceCommand): Promise<void>;
  updateDraft(input: LiveAnswerDraft): Promise<void>;
  shareAttachments(input: LiveDraftAttachments): Promise<void>;
  ask(input: LiveAskInput): Promise<void>;
  sendSuggestion(input: LiveSendSuggestionInput): Promise<void>;
  dismissSuggestion(id: string): Promise<void>;
  /** Puts what they ask now on a card, to edit or dismiss it. Its id, or null when there is none. */
  holdQuestion(): Promise<string | null>;
  /** All that are written or on their way. */
  stopAnswers(): Promise<void>;
  listSessions(query?: LiveHistoryQuery): Promise<readonly LiveSession[]>;
  getSession(sessionId: string): Promise<LiveSessionRecord | null>;
  addNote(input: LiveAddNoteInput): Promise<void>;
  deleteSession(sessionId: string): Promise<void>;
  exportSession(input: LiveExportInput): Promise<LiveExportResult>;
}
