import type { LiveHistoryQuery, LiveReviewPage } from "./history";
import type { LiveDiagnosticBridge } from "./diagnostics";
import {
  LiveInterviewSchema,
  type LiveInterviewEntry,
  type LivePrepare,
} from "./interview";
import { z } from "zod";
import { IsoDateTimeSchema, NonEmptyStringSchema } from "../base";
import type { LiveAssistantEvent, LiveAssistantState } from "./events";
import type { LiveJobLink, LiveSession, LiveSessionRecord } from "./session";
import { LiveSpeakerSchema } from "./session";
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
  z
    .object({
      pinId: z.number().int().positive(),
      action: z.enum(["detach", "close"]),
    })
    .strict(),
  z.enum(["focus", "dim", "restore", "read"]),
  z.object({ resize: z.union([resizeEdge, z.enum(["move", "end"])]) }).strict(),
]);
export type LivePopupCommand = z.infer<typeof LivePopupCommandSchema>;
export type LivePopupView = "normal" | "focused" | "dimmed";

export const LiveEndSessionSchema = z.object({
  sessionId: NonEmptyStringSchema,
  closePins: z.boolean(),
});

export const LIVE_ASSISTANT_CHANNELS = {
  testModel: "live-assistant:test-model",
  testAudio: "live-assistant:test-audio",
  cancelAudioTest: "live-assistant:cancel-audio-test",
  listAudioApplications: "live-assistant:list-audio-applications",
  captureApplication: "live-assistant:capture-application",
  stopApplication: "live-assistant:stop-application",
  popupView: "live-assistant:popup-view",
  pauseForSwitch: "live-assistant:pause-for-switch",
  pin: "live-assistant:pin",
  readPins: "live-assistant:read-pins",
  prepare: "live-assistant:prepare",
  openPosting: "live-assistant:open-posting",
  enableStreaming: "live-assistant:enable-streaming",
  listInterviews: "live-assistant:list-interviews",
  searchJobs: "live-assistant:search-jobs",
  linkJob: "live-assistant:link-job",
  summarize: "live-assistant:summarize",
  getState: "live-assistant:get-state",
  subscribe: "live-assistant:subscribe",
  event: "live-assistant:event",
  updateSettings: "live-assistant:update-settings",
  startSession: "live-assistant:start-session",
  endSession: "live-assistant:end-session",
  finishCapture: "live-assistant:finish-capture",
  runAction: "live-assistant:run-action",
  ask: "live-assistant:ask",
  sendAudio: "live-assistant:send-audio",
  sendSuggestion: "live-assistant:send-suggestion",
  dismissSuggestion: "live-assistant:dismiss-suggestion",
  listSessions: "live-assistant:list-sessions",
  getSession: "live-assistant:get-session",
  addNote: "live-assistant:add-note",
  deleteSession: "live-assistant:delete-session",
  exportSession: "live-assistant:export-session",
} as const;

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
  interview: LiveInterviewSchema.default("general"),
  jobId: z.number().int().positive().optional(),
  includeResume: z.boolean().default(false),
  title: z.string().trim().max(200).default(""),
  context: z.string().trim().max(4_000).default(""),
});
export type LiveStartSessionInput = z.input<typeof LiveStartSessionInputSchema>;

const LiveImageInputSchema = z.object({
  name: z.string().trim().min(1).max(255),
  mimeType: z.enum(["image/png", "image/jpeg", "image/webp"]),
  bytes: BytesSchema.refine((bytes) => bytes.byteLength <= 12 * 1024 * 1024),
});
export type LiveImageInput = z.infer<typeof LiveImageInputSchema>;

export const LiveAskInputSchema = z
  .object({
    question: z.string().trim().max(16_000).default(""),
    images: z.array(LiveImageInputSchema).max(4).default([]),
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
export interface DesktopLiveAssistantBridge extends LiveDiagnosticBridge {
  setPopupView(command: LivePopupCommand): Promise<void>;
  onPopupView(listener: (view: LivePopupView) => void): () => void;
  pauseForSwitch(sessionId: string): Promise<void>;
  pin(input: LivePin): Promise<void>;
  readPins(): Promise<LivePinGroup | null>;
  onPinChange(listener: (change: LivePinChange) => void): () => void;
  prepare(input: LivePrepare): Promise<void>;
  openPosting(url: string): Promise<void>;
  enableStreaming(): Promise<void>;
  linkJob(input: LiveLinkJob): Promise<void>;
  listInterviews(): Promise<LiveInterviewEntry[]>;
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
