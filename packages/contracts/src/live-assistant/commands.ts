import type { LiveCoachingBridge } from "./coaching";
import type { LiveMeetingTabAction } from "./meeting";
import type { LiveHistoryQuery, LiveReviewPage } from "./history";
import type { LiveDiagnosticBridge } from "./diagnostics";
import {
  LiveInterviewSchema,
  type LiveInterviewEntry,
  type LiveRoundTarget,
  type LiveSentApplication,
  type LivePrepare,
} from "./interview";
import { z } from "zod";
import { IsoDateTimeSchema, NonEmptyStringSchema } from "../base";
import type {
  LiveMeetingWindow,
  LiveAssistantEvent,
  LiveAssistantState,
} from "./events";
import type { LiveJobLink, LiveSession, LiveSessionRecord } from "./session";
import { LIVE_IMAGE_MAX_BYTES, LiveSpeakerSchema } from "./session";
import type {
  LiveAssistantSettings,
  LiveWindowChoice,
  LiveAssistantSettingsPatch,
  LiveHotkeyAction,
} from "./settings";

/** A frozen copy of the visible text. No attachments, job records or window identifiers. */
export const LivePinSchema = z
  .object({
    kind: z.enum(["answer", "brief", "company", "roles", "prep"]),
    title: z.string().min(1).max(16000),
    detail: z.string().max(64000).optional(),
    answer: z.string().max(256000).optional(),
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
export const LivePopupCommandSchema = z.union([
  z.strictObject({
    pinId: z.number().int().positive(),
    action: z.enum(["detach", "close"]),
  }),
  z
    .object({
      toolbar: z.enum([
        "click-through",
        "detach",
        "dock",
        "collapse",
        "expand",
        "settings",
        "end",
      ]),
    })
    .strict(),
  z.enum(["focus", "dim", "restore", "read"]),
  z.object({ resize: z.union([resizeEdge, z.enum(["move", "end"])]) }).strict(),
]);
export type LivePopupCommand = z.infer<typeof LivePopupCommandSchema>;
export type LivePopupView = "normal" | "focused" | "dimmed" | "click-through";

export const LiveEndSessionSchema = z.object({
  sessionId: NonEmptyStringSchema,
  closePins: z.boolean(),
});

const BytesSchema = z.custom<Uint8Array>(
  (value) => value instanceof Uint8Array,
  "Expected bytes.",
);

export const LiveLinkJobSchema = z.object({
  sessionId: NonEmptyStringSchema,
  jobId: z.number().int().positive().nullable(),
});
export type LiveLinkJob = z.infer<typeof LiveLinkJobSchema>;

export const LiveJobSearchSchema = z.object({
  text: z.string().trim().max(200),
  cursor: z.string().max(400).optional(),
});
export type LiveJobSearch = z.infer<typeof LiveJobSearchSchema>;

export const LiveStartSessionInputSchema = z.object({
  roundKey: z.string().max(100).optional(),
  interview: LiveInterviewSchema.default("general"),
  jobId: z.number().int().positive().optional(),
  includeResume: z.boolean().default(false),
  includePosting: z.boolean().default(true),
  includePrep: z.boolean().default(false),
  includeSummaries: z.boolean().default(false),
  title: z.string().trim().max(200).default(""),
  context: z.string().trim().max(4_000).default(""),
});
export type LiveStartSessionInput = z.input<typeof LiveStartSessionInputSchema>;

const LiveImageInputSchema = z.object({
  name: z.string().trim().min(1).max(255),
  mimeType: z.enum(["image/png", "image/jpeg", "image/webp"]),
  bytes: BytesSchema.refine(
    (bytes) => bytes.byteLength <= LIVE_IMAGE_MAX_BYTES,
  ),
});
export type LiveImageInput = z.infer<typeof LiveImageInputSchema>;

export const LiveAnswerDraftSchema = z.object({
  sessionId: z.string().min(1),
  text: z.string().max(16_000),
  source: z.string().uuid(),
  sequence: z.number().int().nonnegative(),
});
export type LiveAnswerDraft = z.infer<typeof LiveAnswerDraftSchema>;

export const LiveAskInputSchema = z
  .object({
    question: z.string().trim().max(16_000).default(""),
    images: z.array(LiveImageInputSchema).default([]),
  })
  .refine((input) => input.question.length > 0 || input.images.length > 0, {
    message: "Type a question or attach an image.",
  });
export type LiveAskInput = z.input<typeof LiveAskInputSchema>;

/** Sends a suggestion; a `question` that differs from it records the turn as edited. */
export const LiveSendSuggestionInputSchema = z.object({
  id: NonEmptyStringSchema,

  question: z.string().trim().min(1).max(16_000).optional(),
});
export type LiveSendSuggestionInput = z.input<
  typeof LiveSendSuggestionInputSchema
>;

/** Empty `bytes` means the chunk was silent: nothing to transcribe, but they paused. */
export const LiveAudioChunkInputSchema = z.object({
  sessionId: NonEmptyStringSchema,
  speaker: LiveSpeakerSchema,
  mimeType: NonEmptyStringSchema,
  bytes: BytesSchema.refine((bytes) => bytes.byteLength <= 8 * 1024 * 1024),
  startedAt: IsoDateTimeSchema,
  endedAt: IsoDateTimeSchema,
  /** Set by continuous capture. Older senders rely on the inactivity timer. */
  endOfUtterance: z.boolean().optional(),
});
export type LiveAudioChunkInput = z.infer<typeof LiveAudioChunkInputSchema>;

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
  extends LiveDiagnosticBridge, LiveCoachingBridge {
  attachMeetingWindow(input: LiveWindowChoice): Promise<void>;
  meetingTab(action: LiveMeetingTabAction): Promise<void>;
  listMeetingWindows(): Promise<readonly LiveMeetingWindow[]>;
  selectMeetingWindow(token: string | null): Promise<void>;
  setPopupView(command: LivePopupCommand): Promise<void>;
  onPopupView(listener: (view: LivePopupView) => void): () => void;
  pauseForSwitch(sessionId: string): Promise<void>;
  pin(input: LivePin): Promise<void>;
  readPins(): Promise<LivePinGroup | null>;
  onPinChange(listener: (change: LivePinChange) => void): () => void;
  prepare(input: LivePrepare): Promise<void>;
  openPosting(url: string): Promise<void>;
  linkJob(input: LiveLinkJob): Promise<void>;
  listInterviews(): Promise<LiveInterviewEntry[]>;
  sentApplication(jobId: number): Promise<LiveSentApplication | null>;
  onOpenRound(listener: (target: LiveRoundTarget) => void): () => void;
  searchJobs(
    input: LiveJobSearch,
  ): Promise<{ rows: LiveJobLink[]; nextCursor: string | null }>;
  summarize(sessionId: string): Promise<void>;
  getState(): Promise<LiveAssistantState>;
  onEvent(listener: (event: LiveAssistantEvent) => void): () => void;
  updateSettings(
    patch: LiveAssistantSettingsPatch,
  ): Promise<LiveAssistantSettings>;
  startSession(input: LiveStartSessionInput): Promise<LiveSession>;
  onFinishCapture(listener: (sessionId: string) => Promise<void>): () => void;
  endSession(input: z.infer<typeof LiveEndSessionSchema>): Promise<void>;
  runAction(action: LiveHotkeyAction): Promise<void>;
  updateDraft(input: LiveAnswerDraft): Promise<void>;
  ask(input: LiveAskInput): Promise<void>;
  sendAudio(input: LiveAudioChunkInput): Promise<void>;
  sendSuggestion(input: LiveSendSuggestionInput): Promise<void>;
  dismissSuggestion(id: string): Promise<void>;
  listSessions(query?: LiveHistoryQuery): Promise<readonly LiveSession[]>;
  getSession(
    sessionId: string,
    page?: LiveReviewPage,
  ): Promise<LiveSessionRecord | null>;
  addNote(input: LiveAddNoteInput): Promise<void>;
  deleteSession(sessionId: string): Promise<void>;
  exportSession(input: LiveExportInput): Promise<LiveExportResult>;
}
